// DesktopAutomationProvider: the single interface the rest of the project uses
// for native desktop automation, and its agent-desktop implementation.
//
// Callers never build agent-desktop argv themselves. This class validates
// inputs (policy.ts), builds argv, runs it (runner.ts), serializes actions,
// and tracks which app each snapshot belongs to so ref-based actions can be
// checked against the app allowlist.

import * as P from './policy.js'
import { adapterError, AgentDesktopError, resolveBinary, run } from './runner.js'
import type {
  ActionData,
  ActionOptions,
  DesktopApplication,
  DesktopWindow,
  FindData,
  FindOptions,
  ScreenshotData,
  SnapshotData,
  SnapshotOptions,
  StatusData,
  Target,
  WaitOptions,
} from './types.js'
import { treeFingerprint } from './render.js'

export interface ActionResult {
  command: string
  ref?: string
  data: ActionData
}

export interface SnapshotResult {
  snapshot: SnapshotData
  /** Set when the tree is structurally identical to the previous snapshot of the same target. */
  unchangedSince?: string
}

export interface DesktopAutomationProvider {
  getStatus(): Promise<{ binary: string; status: StatusData; version: Record<string, unknown> }>
  listApplications(app?: string): Promise<DesktopApplication[]>
  listWindows(app?: string): Promise<DesktopWindow[]>
  listSurfaces(app: string): Promise<unknown>
  getSnapshot(opts: SnapshotOptions): Promise<SnapshotResult>
  findElements(opts: FindOptions): Promise<FindData>
  get(ref: string, property: string): Promise<unknown>
  is(ref: string, property: string): Promise<unknown>
  click(ref: string, opts?: ActionOptions): Promise<ActionResult>
  setValue(ref: string, value: string, opts?: ActionOptions & { sensitive?: boolean }): Promise<ActionResult>
  type(ref: string, text: string, opts?: ActionOptions & { sensitive?: boolean }): Promise<ActionResult>
  clear(ref: string, opts?: ActionOptions): Promise<ActionResult>
  setChecked(ref: string, checked: boolean, opts?: ActionOptions): Promise<ActionResult>
  select(ref: string, value: string, opts?: ActionOptions): Promise<ActionResult>
  setExpanded(ref: string, expanded: boolean, opts?: ActionOptions): Promise<ActionResult>
  scroll(ref: string, direction: string, amount: number, opts?: ActionOptions): Promise<ActionResult>
  scrollTo(ref: string, opts?: ActionOptions): Promise<ActionResult>
  press(combo: string, target: Target, opts?: ActionOptions): Promise<ActionResult>
  wait(opts: WaitOptions): Promise<unknown>
  captureScreenshot(target: Target & { screen?: number }): Promise<ScreenshotData>
  launch(program: string, activate: boolean): Promise<unknown>
  closeApp(app: string, force: boolean): Promise<unknown>
  focusWindow(target: Target & { title?: string }, opts?: ActionOptions): Promise<unknown>
}

export interface CommandStat {
  calls: number
  errors: number
  totalMs: number
  maxMs: number
}

const REGISTRY_LIMIT = 500

export class AgentDesktopProvider implements DesktopAutomationProvider {
  /** snapshot_id → app it was taken from (for allowlist checks on ref actions). */
  private readonly snapshots = new Map<string, string | undefined>()
  /** target key → [snapshot_id, fingerprint] of the most recent full snapshot. */
  private readonly lastTree = new Map<string, [string, string]>()
  private actionChain: Promise<unknown> = Promise.resolve()
  readonly stats = new Map<string, CommandStat>()

  constructor(private readonly signal?: AbortSignal) {}

  // ─── plumbing ──────────────────────────────────────────────────────────────

  private async exec<T>(args: string[], opts: { timeoutMs?: number; stdin?: string; maxOutputBytes?: number } = {}): Promise<T> {
    const command = args[0]
    const stat = this.stats.get(command) ?? { calls: 0, errors: 0, totalMs: 0, maxMs: 0 }
    this.stats.set(command, stat)
    stat.calls++
    const t0 = Date.now()
    try {
      const { envelope } = await run<T>(args, { ...opts, signal: this.signal })
      return envelope.data as T
    } catch (e) {
      stat.errors++
      throw e
    } finally {
      const ms = Date.now() - t0
      stat.totalMs += ms
      stat.maxMs = Math.max(stat.maxMs, ms)
    }
  }

  /**
   * Actions take turns. agent-desktop holds an interaction lease per action,
   * but multi-step edits from concurrent tool calls must not interleave.
   */
  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.actionChain.then(fn, fn)
    this.actionChain = next.catch(() => undefined)
    return next
  }

  private remember(snapshotId: string | undefined, app: string | undefined): void {
    if (!snapshotId) return
    if (this.snapshots.size >= REGISTRY_LIMIT) {
      const oldest = this.snapshots.keys().next().value
      if (oldest !== undefined) this.snapshots.delete(oldest)
    }
    this.snapshots.set(snapshotId, app)
  }

  private async targetArgs(command: string, t: Target): Promise<string[]> {
    const out: string[] = []
    if (t.windowId !== undefined) {
      const id = P.windowId(command, t.windowId)
      out.push(`--window-id=${id}`)
      if (P.allowedApps().length) {
        const win = (await this.rawWindows()).find((w) => w.id === id)
        if (!win) throw adapterError(command, 'WINDOW_NOT_FOUND', `No window with id ${id}.`, 'Call desktop_list_windows for current ids.')
        P.checkApp(command, win.app_name)
      }
    }
    if (t.app !== undefined) {
      const app = P.name(command, 'app', t.app)
      P.checkApp(command, app)
      out.push(`--app=${app}`)
    }
    return out
  }

  /** Validate a ref and enforce the allowlist against the app its snapshot came from. */
  private checkRef(command: string, value: unknown, field = 'ref'): string {
    const r = P.ref(command, value, field)
    if (P.allowedApps().length) {
      const sid = P.snapshotIdOf(r)
      if (!this.snapshots.has(sid)) {
        throw adapterError(command, 'POLICY_DENIED', `Snapshot ${sid} was not taken through this server, so its application cannot be checked against the allowlist.`,
          'Take a snapshot with desktop_snapshot or desktop_find and use a ref from it.')
      }
      P.checkApp(command, this.snapshots.get(sid))
    }
    return r
  }

  private actionFlags(command: string, opts: ActionOptions = {}): string[] {
    const out: string[] = []
    if (P.requireHeaded(command, opts.headed)) out.push('--headed')
    if (opts.waitFor !== undefined) {
      out.push(`--wait-for=${P.waitSelector(command, opts.waitFor)}`)
      out.push(`--wait-timeout=${P.int(command, 'waitTimeoutMs', opts.waitTimeoutMs ?? 10_000, 100, 60_000)}`)
    }
    return out
  }

  private actionTimeout(opts: ActionOptions = {}): number {
    return 30_000 + (opts.waitFor ? (opts.waitTimeoutMs ?? 10_000) : 0)
  }

  private refAction(command: string, refValue: unknown, extra: string[], positional: string[], opts: ActionOptions = {}, stdin?: string): Promise<ActionResult> {
    const r = this.checkRef(command, refValue)
    const flags = this.actionFlags(command, opts)
    return this.serialize(async () => {
      const data = await this.exec<ActionData>([command, ...flags, ...extra, '--', r, ...positional], { timeoutMs: this.actionTimeout(opts), stdin })
      this.rememberEmbeddedSnapshot(data)
      return { command, ref: r, data }
    })
  }

  /** --wait-for makes an action return a snapshot; register it like any other. */
  private rememberEmbeddedSnapshot(data: unknown): void {
    const d = data as { snapshot_id?: string; app?: string; snapshot?: { snapshot_id?: string; app?: string } } | undefined
    if (d?.snapshot_id) this.remember(d.snapshot_id, d.app)
    if (d?.snapshot?.snapshot_id) this.remember(d.snapshot.snapshot_id, d.snapshot.app)
  }

  // ─── status & inventory ────────────────────────────────────────────────────

  async getStatus() {
    const binary = resolveBinary()
    const [status, version] = await Promise.all([
      this.exec<StatusData>(['status'], { timeoutMs: 15_000 }),
      this.exec<Record<string, unknown>>(['version'], { timeoutMs: 15_000 }),
    ])
    return { binary, status, version }
  }

  async listApplications(app?: string): Promise<DesktopApplication[]> {
    const args = ['list-apps', ...(await this.targetArgs('list-apps', { app }))]
    const data = await this.exec<{ apps: DesktopApplication[] }>(args, { timeoutMs: 15_000 })
    const list = P.allowedApps()
    return list.length ? data.apps.filter((a) => list.includes(a.name.toLowerCase())) : data.apps
  }

  private rawWindows(app?: string): Promise<DesktopWindow[]> {
    const args = ['list-windows']
    if (app !== undefined) args.push(`--app=${P.name('list-windows', 'app', app)}`)
    return this.exec<DesktopWindow[]>(args, { timeoutMs: 15_000 })
  }

  async listWindows(app?: string): Promise<DesktopWindow[]> {
    const wins = await this.rawWindows(app)
    const list = P.allowedApps()
    return list.length ? wins.filter((w) => list.includes(w.app_name.toLowerCase())) : wins
  }

  async listSurfaces(app: string) {
    return this.exec(['list-surfaces', ...(await this.targetArgs('list-surfaces', { app }))], { timeoutMs: 15_000 })
  }

  // ─── observation ───────────────────────────────────────────────────────────

  async getSnapshot(o: SnapshotOptions): Promise<SnapshotResult> {
    const c = 'snapshot'
    if (o.app === undefined && o.windowId === undefined && o.surface === undefined) {
      throw adapterError(c, 'INVALID_ARGS', 'Give app or windowId (from desktop_list_apps / desktop_list_windows).')
    }
    const args = [c, ...(await this.targetArgs(c, o))]
    if (o.root !== undefined) args.push(`--root=${this.checkRef(c, o.root, 'root')}`)
    if (o.interactiveOnly !== false) args.push('-i')
    args.push('--compact')
    if (o.skeleton) args.push('--skeleton')
    if (o.maxDepth !== undefined) args.push(`--max-depth=${P.int(c, 'maxDepth', o.maxDepth, 1, 50)}`)
    if (o.surface !== undefined) args.push(`--surface=${P.name(c, 'surface', o.surface, 40)}`)
    if (o.includeBounds) args.push('--include-bounds')
    const timeoutMs = o.timeoutMs !== undefined ? P.int(c, 'timeoutMs', o.timeoutMs, 500, 60_000) : undefined
    if (timeoutMs) args.push(`--timeout-ms=${timeoutMs}`)

    const snapshot = await this.exec<SnapshotData>(args, { timeoutMs: (timeoutMs ?? 3000) + 30_000 })
    this.remember(snapshot.snapshot_id, snapshot.app ?? o.app)

    // Unchanged detection is only meaningful for whole-window, complete reads.
    const key = JSON.stringify([o.app, o.windowId, o.surface, o.root, o.interactiveOnly !== false, !!o.skeleton, o.maxDepth, !!o.includeBounds])
    const fp = treeFingerprint(snapshot.tree)
    const prev = this.lastTree.get(key)
    const complete = snapshot.complete !== false && !snapshot.truncated
    if (complete) this.lastTree.set(key, [snapshot.snapshot_id, fp])
    return { snapshot, unchangedSince: complete && prev && prev[1] === fp ? prev[0] : undefined }
  }

  async findElements(o: FindOptions): Promise<FindData> {
    const c = 'find'
    if (o.app === undefined && o.windowId === undefined) throw adapterError(c, 'INVALID_ARGS', 'Give app or windowId.')
    if (!o.role && !o.name && !o.text && !o.value && !o.nativeId) {
      throw adapterError(c, 'INVALID_ARGS', 'Give at least one of role, name, text, value, nativeId.')
    }
    const args = [c, ...(await this.targetArgs(c, o))]
    if (o.root !== undefined) args.push(`--root=${this.checkRef(c, o.root, 'root')}`)
    if (o.role) args.push(`--role=${P.name(c, 'role', o.role, 40)}`)
    if (o.name) args.push(`--name=${P.name(c, 'name', o.name)}`)
    if (o.text) args.push(`--text=${P.name(c, 'text', o.text)}`)
    if (o.value) args.push(`--value=${P.name(c, 'value', o.value)}`)
    if (o.nativeId) args.push(`--native-id=${P.name(c, 'nativeId', o.nativeId)}`)
    if (o.exact) args.push('--exact')
    args.push(`--limit=${P.int(c, 'limit', o.limit ?? 20, 1, 200)}`)
    const data = await this.exec<FindData>(args)
    this.remember(data.snapshot_id, o.app)
    return data
  }

  async get(refValue: string, property: string) {
    const c = 'get'
    const r = this.checkRef(c, refValue)
    const prop = P.oneOf(c, 'property', property, ['text', 'value', 'title', 'bounds', 'role', 'states'] as const)
    return this.exec([c, `--property=${prop}`, '--', r], { timeoutMs: 15_000 })
  }

  async is(refValue: string, property: string) {
    const c = 'is'
    const r = this.checkRef(c, refValue)
    const prop = P.oneOf(c, 'property', property, ['visible', 'enabled', 'checked', 'focused', 'expanded', 'selected'] as const)
    return this.exec([c, `--property=${prop}`, '--', r], { timeoutMs: 15_000 })
  }

  async wait(o: WaitOptions) {
    const c = 'wait'
    const args = [c]
    const modes = [o.text, o.element, o.window, o.event, o.surface].filter((x) => x !== undefined)
    if (modes.length !== 1) {
      throw adapterError(c, 'INVALID_ARGS', 'Give exactly one condition: text, element, window, event, or surface. Fixed-duration sleeps are not offered; wait for a condition instead.')
    }
    if (o.app !== undefined) {
      const app = P.name(c, 'app', o.app)
      P.checkApp(c, app)
      args.push(`--app=${app}`)
    }
    if (o.text !== undefined) args.push(`--text=${P.name(c, 'text', o.text, 1000)}`)
    if (o.element !== undefined) {
      args.push(`--element=${this.checkRef(c, o.element, 'element')}`)
      if (o.predicate) args.push(`--predicate=${P.oneOf(c, 'predicate', o.predicate, ['exists', 'enabled', 'visible', 'actionable', 'value'] as const)}`)
      if (o.predicate === 'value') args.push(`--value=${P.text(c, 'value', o.value ?? '', 10_000)}`)
    }
    if (o.window !== undefined) args.push(`--window=${P.name(c, 'window', o.window)}`)
    if (o.event !== undefined) {
      args.push(`--event=${P.oneOf(c, 'event', o.event, ['window-opened', 'window-closed', 'app-launched', 'app-terminated', 'focus-changed', 'surface-appeared', 'surface-dismissed'] as const)}`)
    }
    if (o.surface !== undefined) args.push(`--surface=${P.oneOf(c, 'surface', o.surface, ['popover', 'sheet', 'alert', 'menu', 'any'] as const)}`)
    const timeout = P.int(c, 'timeoutMs', o.timeoutMs ?? 10_000, 100, 120_000)
    args.push(`--timeout=${timeout}`)
    return this.exec(args, { timeoutMs: timeout + 15_000 })
  }

  async captureScreenshot(t: Target & { screen?: number }): Promise<ScreenshotData> {
    const c = 'screenshot'
    const args = [c, ...(await this.targetArgs(c, t))]
    if (t.screen !== undefined) {
      if (P.allowedApps().length) throw adapterError(c, 'POLICY_DENIED', 'Whole-screen capture is disabled while an app allowlist is configured.')
      args.push(`--screen=${P.int(c, 'screen', t.screen, 0, 16)}`)
    }
    if (args.length === 1) throw adapterError(c, 'INVALID_ARGS', 'Give app, windowId, or screen.')
    return this.exec<ScreenshotData>(args, { timeoutMs: 30_000, maxOutputBytes: 64 * 1024 * 1024 })
  }

  // ─── actions ───────────────────────────────────────────────────────────────

  click(ref: string, opts?: ActionOptions) {
    return this.refAction('click', ref, [], [], opts)
  }

  setValue(ref: string, value: string, opts: ActionOptions & { sensitive?: boolean } = {}) {
    const v = P.text('set-value', 'value', value, 128 * 1024)
    // Sensitive values go through stdin so they never appear in process arguments.
    return opts.sensitive
      ? this.refAction('set-value', ref, ['--stdin'], [], opts, v)
      : this.refAction('set-value', ref, [], [v], opts)
  }

  type(ref: string, text: string, opts: ActionOptions & { sensitive?: boolean } = {}) {
    const v = P.text('type', 'text', text, 10_000)
    return opts.sensitive
      ? this.refAction('type', ref, ['--stdin'], [], opts, v)
      : this.refAction('type', ref, [], [v], opts)
  }

  clear(ref: string, opts?: ActionOptions) {
    return this.refAction('clear', ref, [], [], opts)
  }

  setChecked(ref: string, checked: boolean, opts?: ActionOptions) {
    return this.refAction(checked ? 'check' : 'uncheck', ref, [], [], opts)
  }

  select(ref: string, value: string, opts?: ActionOptions) {
    return this.refAction('select', ref, [], [P.name('select', 'value', value, 1000)], opts)
  }

  setExpanded(ref: string, expanded: boolean, opts?: ActionOptions) {
    return this.refAction(expanded ? 'expand' : 'collapse', ref, [], [], opts)
  }

  scroll(ref: string, direction: string, amount: number, opts?: ActionOptions) {
    const d = P.oneOf('scroll', 'direction', direction, ['up', 'down', 'left', 'right'] as const)
    const a = P.int('scroll', 'amount', amount, 1, 50)
    return this.refAction('scroll', ref, [`--direction=${d}`, `--amount=${a}`], [], opts)
  }

  scrollTo(ref: string, opts?: ActionOptions) {
    return this.refAction('scroll-to', ref, [], [], opts)
  }

  async press(combo: string, t: Target, opts?: ActionOptions): Promise<ActionResult> {
    const c = 'press'
    const k = P.name(c, 'combo', combo, 60)
    if (!/^[a-z0-9+_\-.,;'/\\[\]=`]+$/i.test(k)) throw adapterError(c, 'INVALID_ARGS', 'combo must look like "return", "escape", "ctrl+s", "shift+tab".')
    const target = await this.targetArgs(c, t)
    const flags = this.actionFlags(c, opts)
    // Never passes --force: agent-desktop's dangerous-shortcut guard stays on.
    return this.serialize(async () => ({ command: c, data: await this.exec<ActionData>([c, ...flags, ...target, '--', k], { timeoutMs: this.actionTimeout(opts) }) }))
  }

  async focusWindow(t: Target & { title?: string }, opts?: ActionOptions) {
    const c = 'focus-window'
    const args = [c, ...(await this.targetArgs(c, t)), ...this.actionFlags(c, opts)]
    if (t.title !== undefined) args.push(`--title=${P.name(c, 'title', t.title)}`)
    if (args.length === 1) throw adapterError(c, 'INVALID_ARGS', 'Give windowId, app, or title.')
    return this.serialize(() => this.exec(args, { timeoutMs: 20_000 }))
  }

  // ─── app lifecycle ─────────────────────────────────────────────────────────

  async launch(program: string, activate: boolean) {
    const c = 'launch'
    const p = P.name(c, 'program', program, 1024)
    P.checkApp(c, p.split(/[\\/]/).pop())
    const args = [c, '--timeout=30000']
    if (activate) args.push('--activate')
    return this.serialize(() => this.exec([...args, '--', p], { timeoutMs: 45_000 }))
  }

  async closeApp(app: string, force: boolean) {
    const c = 'close-app'
    const a = P.name(c, 'app', app)
    P.checkApp(c, a)
    const args = [c]
    if (force) args.push('--force')
    return this.serialize(() => this.exec([...args, '--', a], { timeoutMs: 45_000 }))
  }
}

export { AgentDesktopError }

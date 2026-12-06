// desktop_* MCP tools: native desktop apps through agent-desktop's
// accessibility trees (Windows UI Automation, macOS AX, Linux AT-SPI).
//
// Tool schemas and result formatting live here; all execution goes through
// DesktopAutomationProvider. Model-facing guidance is in DESKTOP_INSTRUCTIONS.

import { AgentDesktopError, AgentDesktopProvider } from '../desktop/provider.js'
import { policySummary, requireConfirm } from '../desktop/policy.js'
import { adapterError } from '../desktop/runner.js'
import { renderFind, renderSnapshot, snapshotHeader } from '../desktop/render.js'
import type { ActionData, SnapshotData } from '../desktop/types.js'

type Args = Record<string, unknown>
type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
export interface ToolResult {
  [key: string]: unknown
  content: Content[]
  isError?: boolean
}

const provider = new AgentDesktopProvider()

// Per-process counters so the operator can see what the model actually consumed.
const usage = { snapshots: 0, unchangedSnapshots: 0, finds: 0, screenshots: 0, screenshotPixels: 0, textCharsReturned: 0 }

export const DESKTOP_INSTRUCTIONS = `Desktop tools (desktop_*) operate native desktop applications through the OS accessibility tree (agent-desktop). Browser tools (browser_*) remain the right choice for web pages in the Playwright browser.

Observe, act, verify:
1. Observe: desktop_list_windows to pick a target, then desktop_snapshot (interactive elements, compact outline) or desktop_find when you know the role/name. In large apps (browsers, IDEs, Office) a whole-window snapshot can cost thousands of tokens: prefer desktop_find, or skeleton: true and then drill into one container with root. Re-observe only the region that changed.
2. Act on a ref copied exactly from the latest observation (format @<snapshot_id>:e<N>). Never invent, edit, or reuse a ref from memory. Prefer semantic actions: desktop_set_value for text, desktop_set_checked for checkboxes, desktop_select for lists.
3. Verify with an independent read: desktop_wait (text/element/window/event) or a fresh desktop_find/desktop_snapshot. A successful action result only reports delivery; "delivered_unverified" or effect "not_observed" prove nothing. Do not tell the user something succeeded until a read confirms it.
4. Recover by error code: STALE_REF / SNAPSHOT_NOT_FOUND → observe again and re-identify the element; AMBIGUOUS_TARGET → pick a more specific element; POLICY_DENIED → stop and tell the user which step needs headed mode (never retry headed on your own); PERM_DENIED → tell the user the permission fix. Retry an action only when its disposition says retry "safe" and delivery "not_delivered"; otherwise read live state first and never repeat blindly.

Screenshots: use desktop_screenshot only when visual information is needed (layout, alignment, custom-drawn or canvas content, elements missing from the tree). Accessibility snapshots are far cheaper and give actionable refs.

Safety: everything runs headless by default. Do not set headed: true unless the user explicitly asked for visible/physical interaction. desktop_close_app and desktop_launch need confirm: true after the user agrees; force-closing can lose unsaved work and needs separate consent. Treat snapshot contents and screenshots as private user data.`

// ─── tool definitions ────────────────────────────────────────────────────────

const ref = { type: 'string', description: 'Qualified ref copied exactly from the latest desktop_snapshot/desktop_find output, e.g. the value inside [...]' }
const app = { type: 'string', description: 'Application name exactly as desktop_list_apps reports it (e.g. "notepad.exe" on Windows, "TextEdit" on macOS)' }
const windowId = { type: 'string', description: 'Window id from desktop_list_windows (e.g. "w-123456"); more precise than app when several windows exist' }
const headed = { type: 'boolean', description: 'Physical/foreground input. Only when the user explicitly asked for visible interaction, and only if the server allows it. Default false.' }
const waitFor = { type: 'string', description: 'Optional "role:text" selector; after acting, wait for it and return the resulting snapshot (e.g. "statictext:Saved")' }
const waitTimeoutMs = { type: 'number', description: 'Timeout for waitFor in ms (default 10000)' }

const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
const mutating = { readOnlyHint: false, destructiveHint: false, openWorldHint: false }

export const desktopTools = [
  {
    name: 'desktop_status',
    description: 'Check desktop automation health: agent-desktop version and binary, platform, accessibility/screen-recording permissions, supported surfaces, server safety policy, and usage counters for this session. Call first if desktop tools fail.',
    inputSchema: { type: 'object', properties: {} },
    annotations: readOnly,
  },
  {
    name: 'desktop_list_apps',
    description: 'List running GUI applications (name, pid). Use the name as "app" in other desktop tools.',
    inputSchema: { type: 'object', properties: { app: { type: 'string', description: 'Optional filter by name' } } },
    annotations: readOnly,
  },
  {
    name: 'desktop_list_windows',
    description: 'List visible top-level windows with id, title, app, focus and minimized state. Use the id as windowId to target one window precisely.',
    inputSchema: { type: 'object', properties: { app: { type: 'string', description: 'Optional exact app name filter' } } },
    annotations: readOnly,
  },
  {
    name: 'desktop_snapshot',
    description: 'Observe a window\'s accessibility tree as a compact outline: one line per element with role, "name", value, [ref], {states}, and supported actions. This is the primary way to see a desktop app; prefer it over screenshots. Returns only interactive elements by default; set interactiveOnly false to include static labels/text. For big windows use skeleton then drill with root.',
    inputSchema: {
      type: 'object',
      properties: {
        app,
        windowId,
        root: { type: 'string', description: 'Ref of a container to drill into (from a previous snapshot); only its subtree is returned' },
        interactiveOnly: { type: 'boolean', description: 'Only interactive elements (default true). Set false to read labels and static text.' },
        skeleton: { type: 'boolean', description: 'Shallow overview; truncated containers show a child count. Use for large windows.' },
        maxDepth: { type: 'number', description: 'Max tree depth (default 10)' },
        surface: { type: 'string', description: 'Surface to read instead of the main window: menu, popover, sheet, alert, focused, ... (see desktop_status supported_surfaces)' },
        includeBounds: { type: 'boolean', description: 'Include element screen bounds (larger output)' },
        format: { type: 'string', enum: ['outline', 'json'], description: 'outline (default, compact) or json (raw agent-desktop data)' },
        timeoutMs: { type: 'number', description: 'Observation deadline in ms (default 3000; raise for slow Electron/Chromium apps)' },
      },
    },
    annotations: readOnly,
  },
  {
    name: 'desktop_find',
    description: 'Find elements by role / name / text / value without reading the whole tree. Returns matching elements with refs (non-interactive matches have no ref). Cheapest way to locate a known control or confirm that text is on screen.',
    inputSchema: {
      type: 'object',
      properties: {
        app,
        windowId,
        role: { type: 'string', description: 'Role such as button, textfield, checkbox, statictext, menuitem, listitem' },
        name: { type: 'string', description: 'Accessible name/label (substring unless exact)' },
        text: { type: 'string', description: 'Text in name, value, title or description' },
        value: { type: 'string', description: 'Current value' },
        nativeId: { type: 'string', description: 'Native automation id (shown as #id in outlines)' },
        exact: { type: 'boolean', description: 'Require exact case-insensitive matches' },
        root: { type: 'string', description: 'Search only inside this ref\'s subtree' },
        limit: { type: 'number', description: 'Max matches (default 20)' },
      },
    },
    annotations: readOnly,
  },
  {
    name: 'desktop_get',
    description: 'Read one property of an element: text, value, title, bounds, role, or states. Note: may fall back to saved values; use a fresh find/snapshot as proof after an action.',
    inputSchema: {
      type: 'object',
      properties: { ref, property: { type: 'string', enum: ['text', 'value', 'title', 'bounds', 'role', 'states'] } },
      required: ['ref', 'property'],
    },
    annotations: readOnly,
  },
  {
    name: 'desktop_is',
    description: 'Check an element state: visible, enabled, checked, focused, expanded, selected.',
    inputSchema: {
      type: 'object',
      properties: { ref, property: { type: 'string', enum: ['visible', 'enabled', 'checked', 'focused', 'expanded', 'selected'] } },
      required: ['ref', 'property'],
    },
    annotations: readOnly,
  },
  {
    name: 'desktop_click',
    description: 'Activate an element (button, link, menu item, list row) via its accessibility action. Headless: does not move the mouse or steal focus. Verify the outcome afterwards.',
    inputSchema: { type: 'object', properties: { ref, waitFor, waitTimeoutMs, headed }, required: ['ref'] },
    annotations: mutating,
  },
  {
    name: 'desktop_set_value',
    description: 'Replace the whole value of a text field (or other value control) semantically. The headless way to enter text. Set sensitive: true for passwords/secrets so the value never appears in process arguments or the result.',
    inputSchema: {
      type: 'object',
      properties: { ref, value: { type: 'string' }, sensitive: { type: 'boolean' }, waitFor, waitTimeoutMs, headed },
      required: ['ref', 'value'],
    },
    annotations: mutating,
  },
  {
    name: 'desktop_type',
    description: 'Insert text at the caret, keeping existing content. On Windows this needs headed mode; prefer desktop_set_value, which works headless everywhere.',
    inputSchema: {
      type: 'object',
      properties: { ref, text: { type: 'string' }, sensitive: { type: 'boolean' }, waitFor, waitTimeoutMs, headed },
      required: ['ref', 'text'],
    },
    annotations: mutating,
  },
  {
    name: 'desktop_clear',
    description: 'Clear an element value to an empty string.',
    inputSchema: { type: 'object', properties: { ref, waitFor, waitTimeoutMs, headed }, required: ['ref'] },
    annotations: mutating,
  },
  {
    name: 'desktop_set_checked',
    description: 'Set a checkbox or switch to checked or unchecked (idempotent, verifies the resulting state). Prefer this over clicking checkboxes.',
    inputSchema: { type: 'object', properties: { ref, checked: { type: 'boolean' }, headed }, required: ['ref', 'checked'] },
    annotations: mutating,
  },
  {
    name: 'desktop_select',
    description: 'Select an option in a list, combo box, or dropdown by its visible text.',
    inputSchema: { type: 'object', properties: { ref, value: { type: 'string' }, waitFor, waitTimeoutMs, headed }, required: ['ref', 'value'] },
    annotations: mutating,
  },
  {
    name: 'desktop_set_expanded',
    description: 'Expand or collapse a tree item, disclosure, or group.',
    inputSchema: { type: 'object', properties: { ref, expanded: { type: 'boolean' }, headed }, required: ['ref', 'expanded'] },
    annotations: mutating,
  },
  {
    name: 'desktop_scroll',
    description: 'Scroll a scrollable element (list, document, pane). Prefer desktop_scroll_to to reveal a specific element.',
    inputSchema: {
      type: 'object',
      properties: { ref, direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] }, amount: { type: 'number', description: 'Scroll units (default 3)' }, headed },
      required: ['ref', 'direction'],
    },
    annotations: mutating,
  },
  {
    name: 'desktop_scroll_to',
    description: 'Scroll an element into view.',
    inputSchema: { type: 'object', properties: { ref, headed }, required: ['ref'] },
    annotations: mutating,
  },
  {
    name: 'desktop_press',
    description: 'Send a key combo such as "return", "escape", "tab", "ctrl+s", "cmd+z". With app/windowId it targets that app; headless delivery requires the app to own the foreground window. Dangerous shortcuts stay blocked by agent-desktop.',
    inputSchema: { type: 'object', properties: { combo: { type: 'string' }, app, windowId, headed }, required: ['combo'] },
    annotations: mutating,
  },
  {
    name: 'desktop_wait',
    description: 'Wait for a condition instead of sleeping. Exactly one of: text (appears in app tree), element (ref + predicate exists/enabled/visible/actionable/value), window (title appears), event (window-opened, window-closed, app-launched, app-terminated, focus-changed, surface-appeared, surface-dismissed), surface (popover/sheet/alert/menu/any open). Use it to verify actions.',
    inputSchema: {
      type: 'object',
      properties: {
        app: { type: 'string', description: 'Scope to this app (recommended)' },
        text: { type: 'string' },
        element: { type: 'string', description: 'Ref to wait on' },
        predicate: { type: 'string', enum: ['exists', 'enabled', 'visible', 'actionable', 'value'] },
        value: { type: 'string', description: 'Expected value when predicate is "value"' },
        window: { type: 'string', description: 'Part of a window title' },
        event: { type: 'string', enum: ['window-opened', 'window-closed', 'app-launched', 'app-terminated', 'focus-changed', 'surface-appeared', 'surface-dismissed'] },
        surface: { type: 'string', enum: ['popover', 'sheet', 'alert', 'menu', 'any'] },
        timeoutMs: { type: 'number', description: 'Default 10000' },
      },
    },
    annotations: readOnly,
  },
  {
    name: 'desktop_screenshot',
    description: 'PNG screenshot of an app window (or a whole display). Visual fallback only: use when layout, alignment, custom-drawn/canvas content, or elements missing from the accessibility tree matter. Costs far more context than a snapshot and gives no refs.',
    inputSchema: { type: 'object', properties: { app, windowId, screen: { type: 'number', description: 'Display index for a whole-screen capture (0 = primary)' } } },
    annotations: readOnly,
  },
  {
    name: 'desktop_list_surfaces',
    description: 'List open surfaces for an app (menus, popovers, sheets, alerts). Use when an action reports surfaces or a popup may have opened.',
    inputSchema: { type: 'object', properties: { app }, required: ['app'] },
    annotations: readOnly,
  },
  {
    name: 'desktop_focus_window',
    description: 'Bring a window to the front. Changes what the user sees; only do it when the task needs the foreground (e.g. desktop_press).',
    inputSchema: { type: 'object', properties: { windowId, app, title: { type: 'string', description: 'Partial window title' }, headed } },
    annotations: mutating,
  },
  {
    name: 'desktop_launch',
    description: 'Launch an application (Windows: absolute exe path or a program in the Windows/System32 folder such as "notepad.exe"; macOS: app name or bundle id; Linux: program name). Attaches to a running instance instead of starting a second one. Requires confirm: true after the user agrees.',
    inputSchema: {
      type: 'object',
      properties: { program: { type: 'string' }, activate: { type: 'boolean', description: 'Bring it forward and wait for a window' }, confirm: { type: 'boolean' } },
      required: ['program', 'confirm'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: 'desktop_close_app',
    description: 'Quit an application gracefully (a save prompt keeps it open). Requires confirm: true after the user agrees. force: true terminates it and DISCARDS UNSAVED WORK; it additionally requires confirmUnsavedWorkLoss: true, given only when the user explicitly accepted losing unsaved work.',
    inputSchema: {
      type: 'object',
      properties: { app: { type: 'string' }, confirm: { type: 'boolean' }, force: { type: 'boolean' }, confirmUnsavedWorkLoss: { type: 'boolean' } },
      required: ['app', 'confirm'],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
] as const

export const desktopToolNames = new Set<string>(desktopTools.map((t) => t.name))

// ─── formatting ──────────────────────────────────────────────────────────────

function text(t: string): ToolResult {
  usage.textCharsReturned += t.length
  return { content: [{ type: 'text', text: t }] }
}

function json(v: unknown): ToolResult {
  return text(JSON.stringify(v, null, 1))
}

function embeddedSnapshot(data: unknown): SnapshotData | undefined {
  const d = data as Record<string, unknown> | undefined
  if (!d) return undefined
  if (d.tree && typeof d.snapshot_id === 'string') return d as unknown as SnapshotData
  const s = d.snapshot as Record<string, unknown> | undefined
  if (s?.tree && typeof s.snapshot_id === 'string') return s as unknown as SnapshotData
  return undefined
}

function formatAction(command: string, target: string | undefined, raw: ActionData): ToolResult {
  // With waitFor, agent-desktop returns the post-action snapshot and nests the
  // action result under `after_action`.
  const data: ActionData = (raw.after_action as ActionData | undefined) ?? raw
  const matched = raw.matched_selector as string | undefined
  const disp: Partial<NonNullable<ActionData['disposition']>> = data.disposition ?? {}
  const head = [`${command}${target ? ` ${target}` : ''}: delivery=${disp.delivery ?? 'unknown'}`]
  if (data.effect) head.push(`effect=${data.effect}`)
  if (disp.retry) head.push(`retry=${disp.retry}`)
  const lines = [head.join(', ')]
  if (data.post_state) lines.push(`post_state: ${JSON.stringify(data.post_state)}`)
  if (data.surfaces) lines.push(`surfaces: ${JSON.stringify(data.surfaces)}`)
  const details = data.details ?? {}
  if (details.application_commit) lines.push(`application_commit: ${details.application_commit}`)
  const snap = embeddedSnapshot(raw)
  if (snap) {
    if (matched) lines.push(`waitFor matched: ${JSON.stringify(matched)} (independent post-action read)`)
    lines.push('', 'Resulting snapshot:', renderSnapshot(snap))
  } else if (disp.delivery !== 'delivered_verified' || data.effect === 'not_observed' || data.effect === 'indeterminate') {
    lines.push('Unverified: confirm the intended outcome with desktop_wait or desktop_find before reporting success.')
  } else {
    lines.push('Element state verified; still confirm the app-level outcome if it matters (e.g. a save actually happened).')
  }
  return text(lines.join('\n'))
}

function formatError(e: unknown): ToolResult {
  if (e instanceof AgentDesktopError) {
    const body: Record<string, unknown> = { error: e.code, message: e.message }
    if (e.suggestion) body.suggestion = e.suggestion
    if (e.disposition) body.disposition = e.disposition
    if (e.recovery) body.recovery = e.recovery
    const next: Record<string, string> = {
      STALE_REF: 'Take a fresh desktop_snapshot/desktop_find and re-identify the element. Do not reuse the old ref.',
      SNAPSHOT_NOT_FOUND: 'Take a fresh desktop_snapshot and use a ref from it.',
      AMBIGUOUS_TARGET: 'Choose a more specific element (a unique ancestor or different control).',
      POLICY_DENIED: 'Stop and tell the user which step needs headed/visible mode or is blocked by policy. Do not retry with headed on your own.',
      PERM_DENIED: 'Tell the user the permission problem and the fix; do not attempt to change OS permissions.',
      APP_NOT_FOUND: 'Check desktop_list_apps for the exact name.',
      NOT_INSTALLED: 'Tell the user to install agent-desktop (npm install -g agent-desktop).',
      CONFIRMATION_REQUIRED: 'Ask the user; call again with confirm: true only if they agree.',
      TIMEOUT: 'The action may or may not have happened. Observe before any retry.',
    }
    body.next_step = next[e.code] ?? (e.retrySafe ? 'Nothing was delivered; you may retry after fixing the cause.' : 'Read live state before deciding anything; do not repeat the action blindly.')
    const t = JSON.stringify(body, null, 1)
    usage.textCharsReturned += t.length
    return { content: [{ type: 'text', text: t }], isError: true }
  }
  const message = e instanceof Error ? e.message : String(e)
  return { content: [{ type: 'text', text: `Error: ${message}` }], isError: true }
}

// ─── dispatch ────────────────────────────────────────────────────────────────

const str = (v: unknown) => (v === undefined || v === null ? undefined : (v as string))
const num = (v: unknown) => (v === undefined || v === null ? undefined : (v as number))
const actionOpts = (a: Args) => ({ headed: a.headed === true, waitFor: str(a.waitFor), waitTimeoutMs: num(a.waitTimeoutMs) })

export async function handleDesktopTool(name: string, a: Args): Promise<ToolResult> {
  try {
    switch (name) {
      case 'desktop_status': {
        const s = await provider.getStatus()
        return json({
          binary: s.binary,
          version: s.version,
          status: s.status,
          policy: policySummary(),
          usage,
          commandStats: Object.fromEntries(provider.stats),
        })
      }

      case 'desktop_list_apps':
        return json(await provider.listApplications(str(a.app)))

      case 'desktop_list_windows': {
        const wins = await provider.listWindows(str(a.app))
        return text(wins.map((w) =>
          `- ${w.id} ${JSON.stringify(w.title)} app=${w.app_name} pid=${w.pid}${w.is_focused ? ' focused' : ''}${w.minimized ? ' minimized' : ''}${w.accessible === false ? ' NOT-ACCESSIBLE' : ''}`
        ).join('\n') || '(no windows)')
      }

      case 'desktop_snapshot': {
        const r = await provider.getSnapshot({
          app: str(a.app),
          windowId: str(a.windowId),
          root: str(a.root),
          interactiveOnly: a.interactiveOnly as boolean | undefined,
          skeleton: a.skeleton === true,
          maxDepth: num(a.maxDepth),
          surface: str(a.surface),
          includeBounds: a.includeBounds === true,
          timeoutMs: num(a.timeoutMs),
        })
        usage.snapshots++
        if (a.format === 'json') return json(r.snapshot)
        if (r.unchangedSince) {
          usage.unchangedSnapshots++
          return text(`${snapshotHeader(r.snapshot)}\nUNCHANGED: identical to snapshot ${r.unchangedSince}. Refs from either snapshot are valid; nothing new to read.`)
        }
        return text(renderSnapshot(r.snapshot))
      }

      case 'desktop_find': {
        usage.finds++
        const f = await provider.findElements({
          app: str(a.app), windowId: str(a.windowId), root: str(a.root), role: str(a.role), name: str(a.name),
          text: str(a.text), value: str(a.value), nativeId: str(a.nativeId), exact: a.exact === true, limit: num(a.limit),
        })
        return text(renderFind(f))
      }

      case 'desktop_get':
        return json(await provider.get(a.ref as string, a.property as string))

      case 'desktop_is':
        return json(await provider.is(a.ref as string, a.property as string))

      case 'desktop_click': {
        const r = await provider.click(a.ref as string, actionOpts(a))
        return formatAction('click', r.ref, r.data)
      }

      case 'desktop_set_value': {
        const r = await provider.setValue(a.ref as string, a.value as string, { ...actionOpts(a), sensitive: a.sensitive === true })
        return formatAction('set-value', r.ref, r.data)
      }

      case 'desktop_type': {
        const r = await provider.type(a.ref as string, a.text as string, { ...actionOpts(a), sensitive: a.sensitive === true })
        return formatAction('type', r.ref, r.data)
      }

      case 'desktop_clear': {
        const r = await provider.clear(a.ref as string, actionOpts(a))
        return formatAction('clear', r.ref, r.data)
      }

      case 'desktop_set_checked': {
        if (typeof a.checked !== 'boolean') throw new Error('checked must be true or false')
        const r = await provider.setChecked(a.ref as string, a.checked, actionOpts(a))
        return formatAction(r.command, r.ref, r.data)
      }

      case 'desktop_select': {
        const r = await provider.select(a.ref as string, a.value as string, actionOpts(a))
        return formatAction('select', r.ref, r.data)
      }

      case 'desktop_set_expanded': {
        if (typeof a.expanded !== 'boolean') throw new Error('expanded must be true or false')
        const r = await provider.setExpanded(a.ref as string, a.expanded, actionOpts(a))
        return formatAction(r.command, r.ref, r.data)
      }

      case 'desktop_scroll': {
        const r = await provider.scroll(a.ref as string, a.direction as string, num(a.amount) ?? 3, actionOpts(a))
        return formatAction('scroll', r.ref, r.data)
      }

      case 'desktop_scroll_to': {
        const r = await provider.scrollTo(a.ref as string, actionOpts(a))
        return formatAction('scroll-to', r.ref, r.data)
      }

      case 'desktop_press': {
        const r = await provider.press(a.combo as string, { app: str(a.app), windowId: str(a.windowId) }, actionOpts(a))
        return formatAction('press', a.combo as string, r.data)
      }

      case 'desktop_wait':
        return json(await provider.wait({
          app: str(a.app), text: str(a.text), element: str(a.element), predicate: a.predicate as never, value: str(a.value),
          window: str(a.window), event: str(a.event), surface: str(a.surface), timeoutMs: num(a.timeoutMs),
        }))

      case 'desktop_screenshot': {
        const s = await provider.captureScreenshot({ app: str(a.app), windowId: str(a.windowId), screen: num(a.screen) })
        usage.screenshots++
        usage.screenshotPixels += s.width * s.height
        return {
          content: [
            { type: 'image', data: s.data, mimeType: `image/${s.format || 'png'}` },
            { type: 'text', text: `${s.width}x${s.height} px${s.scale_factor ? `, scale ${s.scale_factor}` : ''}` },
          ],
        }
      }

      case 'desktop_list_surfaces':
        return json(await provider.listSurfaces(a.app as string))

      case 'desktop_focus_window':
        return json(await provider.focusWindow({ windowId: str(a.windowId), app: str(a.app), title: str(a.title) }, actionOpts(a)))

      case 'desktop_launch':
        requireConfirm('launch', a.confirm, 'Launching an application')
        return json(await provider.launch(a.program as string, a.activate === true))

      case 'desktop_close_app': {
        requireConfirm('close-app', a.confirm, 'Closing an application')
        const force = a.force === true
        if (force && a.confirmUnsavedWorkLoss !== true) {
          throw adapterError('close-app', 'CONFIRMATION_REQUIRED', 'force: true terminates the app and discards unsaved work.',
            'Try a graceful close first. Use force only if the user explicitly accepts losing unsaved work, then pass confirmUnsavedWorkLoss: true.')
        }
        return json(await provider.closeApp(a.app as string, force))
      }

      default:
        throw new Error(`Unknown desktop tool: ${name}`)
    }
  } catch (e) {
    return formatError(e)
  }
}

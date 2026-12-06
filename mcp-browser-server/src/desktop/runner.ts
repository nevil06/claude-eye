// The only place in this project that executes agent-desktop.
//
// - Resolves the native binary once (no shell, no .cmd shims).
// - Spawns it with an argument array: no shell, so no shell injection.
// - Enforces a timeout and an AbortSignal, and kills the child on either.
// - Caps captured output so a runaway command cannot exhaust memory.
// - Parses the JSON envelope and turns `ok: false` into AgentDesktopError.

import { spawn } from 'node:child_process'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import type { Disposition, Envelope, ErrorBody, Recovery } from './types.js'

export class AgentDesktopError extends Error {
  readonly code: string
  readonly suggestion?: string
  readonly disposition?: Disposition
  readonly recovery?: Recovery
  readonly details?: Record<string, unknown>
  readonly command: string

  constructor(command: string, body: ErrorBody) {
    super(body.message)
    this.name = 'AgentDesktopError'
    this.command = command
    this.code = body.code
    this.suggestion = body.suggestion
    this.disposition = body.disposition
    this.recovery = body.recovery
    this.details = body.details
  }

  /** True only when agent-desktop says nothing was delivered, so repeating is harmless. */
  get retrySafe(): boolean {
    return this.disposition?.retry === 'safe' && this.disposition?.delivery === 'not_delivered'
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      suggestion: this.suggestion,
      disposition: this.disposition,
      recovery: this.recovery,
      details: this.details,
    }
  }
}

/** Errors raised by this adapter itself rather than by agent-desktop. */
export function adapterError(command: string, code: string, message: string, suggestion?: string): AgentDesktopError {
  return new AgentDesktopError(command, {
    code,
    message,
    suggestion,
    disposition: { delivery: 'not_delivered', retry: code === 'TIMEOUT' ? 'unsafe' : 'safe' },
  })
}

// ─── Binary resolution ───────────────────────────────────────────────────────

let resolvedBinary: string | null = null

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

function pathDirs(): string[] {
  return (process.env.PATH ?? process.env.Path ?? '').split(delimiter).filter(Boolean)
}

/**
 * Find the agent-desktop executable.
 *
 * 1. AGENT_DESKTOP_BIN (absolute path) wins.
 * 2. Windows: the npm package ships native exes next to a .cmd shim. Node
 *    refuses to spawn .cmd files without a shell, so look for the package's
 *    native `agent-desktop-win32-<arch>.exe` under each PATH entry's
 *    node_modules, or a standalone `agent-desktop.exe` on PATH.
 * 3. macOS/Linux: `agent-desktop` on PATH is directly executable (the linked
 *    binary, or the npm launcher script with a node shebang).
 */
export function resolveBinary(): string {
  if (resolvedBinary) return resolvedBinary

  const override = process.env.AGENT_DESKTOP_BIN
  if (override) {
    if (!isAbsolute(override) || !isFile(override)) {
      throw adapterError('resolve', 'NOT_INSTALLED', `AGENT_DESKTOP_BIN must be an absolute path to an existing file (got "${override}")`)
    }
    resolvedBinary = override
    return override
  }

  const candidates: string[] = []
  if (process.platform === 'win32') {
    const exe = `agent-desktop-win32-${process.arch}.exe`
    for (const dir of pathDirs()) {
      candidates.push(join(dir, 'node_modules', 'agent-desktop', 'bin', exe))
      candidates.push(join(dir, 'agent-desktop.exe'))
    }
  } else {
    for (const dir of pathDirs()) candidates.push(join(dir, 'agent-desktop'))
  }

  for (const c of candidates) {
    if (existsSync(c) && isFile(c)) {
      resolvedBinary = process.platform === 'win32' ? c : realpathSync(c)
      return resolvedBinary
    }
  }

  throw adapterError(
    'resolve',
    'NOT_INSTALLED',
    'agent-desktop was not found.',
    'Install it with `npm install -g agent-desktop` (Node 18+), or set AGENT_DESKTOP_BIN to the absolute path of the native binary.'
  )
}

/** For tests. */
export function resetBinaryCache(): void {
  resolvedBinary = null
}

// ─── Environment hygiene ─────────────────────────────────────────────────────

// agent-desktop needs the user's normal environment (profile paths, display,
// AT-SPI bus, ...) but not credentials. `launch` hands its environment to the
// launched app, so strip anything that looks like a secret.
// (Deliberately not matching bare "AUTH": XAUTHORITY is required for X11 access on Linux.)
const SECRET_ENV = /(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|CREDENTIAL|SESSION_?KEY)/i

function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue
    if (SECRET_ENV.test(k) && !k.startsWith('AGENT_DESKTOP_')) continue
    env[k] = v
  }
  return env
}

// ─── Execution ───────────────────────────────────────────────────────────────

export interface RunOptions {
  /** Hard wall-clock limit for the child process. */
  timeoutMs?: number
  signal?: AbortSignal
  /** Written to the child's stdin (used with --stdin so text never appears in argv). */
  stdin?: string
  /** Max stdout bytes to keep. Screenshots need more than the default. */
  maxOutputBytes?: number
}

export interface RunResult<T> {
  envelope: Envelope<T>
  durationMs: number
  outputBytes: number
}

const DEFAULT_TIMEOUT_MS = 45_000
const DEFAULT_MAX_OUTPUT = 8 * 1024 * 1024
const debug = process.env.CLAUDE_EYE_DEBUG === '1'

/**
 * Run one agent-desktop command and return its parsed envelope.
 * Throws AgentDesktopError when the command reports `ok: false`, times out,
 * is aborted, or produces unparseable output.
 */
export function run<T = unknown>(args: readonly string[], opts: RunOptions = {}): Promise<RunResult<T>> {
  const command = args[0] ?? '(none)'
  const bin = resolveBinary()
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxOut = opts.maxOutputBytes ?? DEFAULT_MAX_OUTPUT

  if (opts.signal?.aborted) {
    return Promise.reject(adapterError(command, 'CANCELLED', 'Cancelled before start'))
  }

  return new Promise((resolvePromise, reject) => {
    const started = Date.now()
    const child = spawn(bin, [...args], {
      shell: false,
      windowsHide: true,
      env: childEnv(),
      stdio: [opts.stdin !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    })

    const out: Buffer[] = []
    let outBytes = 0
    let errText = ''
    let overflow = false
    let settled = false
    let killReason: 'timeout' | 'abort' | null = null

    const kill = (reason: 'timeout' | 'abort') => {
      if (child.exitCode !== null || killReason) return
      killReason = reason
      child.kill()
      // Escalate if the process ignores the first signal (POSIX only; on
      // Windows kill() already terminates).
      setTimeout(() => {
        if (child.exitCode === null) child.kill('SIGKILL')
      }, 2000).unref()
    }

    const timer = setTimeout(() => kill('timeout'), timeoutMs)
    const onAbort = () => kill('abort')
    opts.signal?.addEventListener('abort', onAbort, { once: true })

    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      fn()
    }

    child.stdout!.on('data', (chunk: Buffer) => {
      outBytes += chunk.length
      if (outBytes > maxOut) {
        if (!overflow) {
          overflow = true
          child.kill()
        }
        return
      }
      out.push(chunk)
    })
    child.stderr!.on('data', (chunk: Buffer) => {
      if (errText.length < 16_384) errText += chunk.toString('utf8')
    })

    if (opts.stdin !== undefined) {
      child.stdin!.on('error', () => {}) // child may exit before reading; reported via exit
      child.stdin!.end(opts.stdin, 'utf8')
    }

    child.on('error', (err) => {
      finish(() => reject(adapterError(command, 'SPAWN_FAILED', `Could not start agent-desktop: ${err.message}`)))
    })

    child.on('close', (exitCode) => {
      const durationMs = Date.now() - started
      finish(() => {
        if (debug) process.stderr.write(`[claude-eye] agent-desktop ${command} exit=${exitCode} ${durationMs}ms ${outBytes}B\n`)

        if (killReason === 'timeout') {
          return reject(
            adapterError(command, 'TIMEOUT', `agent-desktop ${command} did not finish within ${timeoutMs} ms and was stopped.`,
              'The action may or may not have happened. Observe the UI again before deciding to retry.')
          )
        }
        if (killReason === 'abort') {
          return reject(adapterError(command, 'CANCELLED', `agent-desktop ${command} was cancelled.`))
        }
        if (overflow) {
          return reject(adapterError(command, 'OUTPUT_TOO_LARGE', `Output exceeded ${maxOut} bytes.`,
            'Narrow the request: use interactiveOnly, skeleton, a root ref, or a smaller maxDepth.'))
        }

        const text = Buffer.concat(out).toString('utf8').trim()
        let envelope: Envelope<T>
        try {
          envelope = JSON.parse(text) as Envelope<T>
        } catch {
          const hint = errText.trim().split('\n').slice(-3).join(' ').slice(0, 500)
          return reject(adapterError(command, 'BAD_OUTPUT',
            `agent-desktop ${command} exited with code ${exitCode} and did not return JSON.${hint ? ` stderr: ${hint}` : ''}`))
        }

        if (!envelope.ok) {
          return reject(new AgentDesktopError(command, envelope.error ?? { code: 'UNKNOWN', message: 'Command failed without an error body' }))
        }
        resolvePromise({ envelope, durationMs, outputBytes: outBytes })
      })
    })
  })
}

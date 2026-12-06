// Argument validation and safety policy for desktop automation.
//
// Every value that reaches agent-desktop's argv passes through here. Options
// are always emitted as `--flag=value`, so a value starting with "-" can never
// be read as a flag; free-text positionals are placed after "--".

import { adapterError } from './runner.js'

// ─── Configuration (environment) ─────────────────────────────────────────────

/** Physical/foreground input is off unless the operator enables it. */
export function headedAllowed(): boolean {
  return process.env.CLAUDE_EYE_DESKTOP_ALLOW_HEADED === '1'
}

/** Optional comma-separated allowlist of app names (case-insensitive). Empty = all apps. */
export function allowedApps(): string[] {
  return (process.env.CLAUDE_EYE_DESKTOP_ALLOWED_APPS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
}

export function policySummary() {
  const apps = allowedApps()
  return {
    headedAllowed: headedAllowed(),
    allowedApps: apps.length ? apps : 'all',
    destructiveActionsRequireConfirm: true,
  }
}

// ─── Validators ──────────────────────────────────────────────────────────────

const REF_RE = /^@s[a-z0-9]{3,64}:e[0-9]{1,7}$/
const WINDOW_ID_RE = /^w-[0-9A-Za-z_-]{1,64}$/
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/

function fail(command: string, message: string, suggestion?: string): never {
  throw adapterError(command, 'INVALID_ARGS', message, suggestion)
}

export function ref(command: string, value: unknown, field = 'ref'): string {
  if (typeof value !== 'string' || !REF_RE.test(value)) {
    fail(command, `${field} must be a qualified ref like "@<snapshot_id>:e<N>" copied exactly from desktop_snapshot or desktop_find output (got ${JSON.stringify(value)}).`,
      'Take a snapshot and copy a ref from it. Never construct or guess a ref.')
  }
  return value
}

export function snapshotIdOf(r: string): string {
  return r.slice(1, r.indexOf(':'))
}

export function windowId(command: string, value: unknown): string {
  if (typeof value !== 'string' || !WINDOW_ID_RE.test(value)) {
    fail(command, `windowId must look like "w-123456" as returned by desktop_list_windows (got ${JSON.stringify(value)}).`)
  }
  return value
}

/** Short identifier-like text: app names, titles, roles, combos. */
export function name(command: string, field: string, value: unknown, max = 260): string {
  if (typeof value !== 'string' || value.trim() === '') fail(command, `${field} must be a non-empty string.`)
  if (value.length > max) fail(command, `${field} is longer than ${max} characters.`)
  if (CONTROL_RE.test(value) || /[\r\n]/.test(value)) fail(command, `${field} must not contain control characters or newlines.`)
  return value
}

/** Free text (values typed into fields). Newlines and tabs allowed. */
export function text(command: string, field: string, value: unknown, max = 100_000): string {
  if (typeof value !== 'string') fail(command, `${field} must be a string.`)
  if (value.length > max) fail(command, `${field} is longer than ${max} characters.`)
  if (CONTROL_RE.test(value)) fail(command, `${field} must not contain control characters.`)
  return value
}

export function int(command: string, field: string, value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    fail(command, `${field} must be an integer between ${min} and ${max} (got ${JSON.stringify(value)}).`)
  }
  return value
}

export function oneOf<T extends string>(command: string, field: string, value: unknown, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    fail(command, `${field} must be one of: ${allowed.join(', ')} (got ${JSON.stringify(value)}).`)
  }
  return value as T
}

/** "role:text" selector used by --wait-for. */
export function waitSelector(command: string, value: unknown): string {
  const v = name(command, 'waitFor', value, 300)
  if (!/^[a-z_]+:.+/i.test(v)) fail(command, 'waitFor must be "role:text", e.g. "statictext:Saved".')
  return v
}

// ─── Policy checks ───────────────────────────────────────────────────────────

export function requireHeaded(command: string, headed: unknown): boolean {
  if (headed !== true) return false
  if (!headedAllowed()) {
    throw adapterError(command, 'POLICY_DENIED',
      'Headed (physical, foreground) input is disabled for this server.',
      'Tell the user which step needs headed mode. Only they can enable it, by setting CLAUDE_EYE_DESKTOP_ALLOW_HEADED=1 in the MCP server config and asking for a visible interaction.')
  }
  return true
}

export function checkApp(command: string, app: string | undefined): void {
  if (!app) return
  const list = allowedApps()
  if (list.length && !list.includes(app.toLowerCase())) {
    throw adapterError(command, 'POLICY_DENIED', `Application "${app}" is not in CLAUDE_EYE_DESKTOP_ALLOWED_APPS.`,
      `Allowed: ${list.join(', ')}. Ask the user to add it to the server configuration if they want it automated.`)
  }
}

export function requireConfirm(command: string, confirmed: unknown, what: string): void {
  if (confirmed !== true) {
    throw adapterError(command, 'CONFIRMATION_REQUIRED', `${what} requires explicit user approval.`,
      'Ask the user first. If they agree, call again with confirm: true.')
  }
}

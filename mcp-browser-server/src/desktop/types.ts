// Types for agent-desktop's JSON envelope (schema "2.7", agent-desktop 1.4.x).
// Only the fields this project reads are typed; everything else is kept as
// `unknown` so new upstream fields pass through without breaking parsing.

export type Delivery =
  | 'not_delivered'
  | 'delivered_verified'
  | 'delivered_unverified'
  | 'delivery_uncertain'
  | 'unknown'

export interface Disposition {
  delivery: Delivery | string
  retry?: 'safe' | 'unsafe' | string
}

export interface Recovery {
  strategy?: string
  retryable?: boolean
  requires_fresh_snapshot?: boolean
}

export interface ErrorBody {
  code: string
  message: string
  suggestion?: string
  recovery?: Recovery
  details?: Record<string, unknown>
  disposition?: Disposition
}

export interface Envelope<T = unknown> {
  version: string
  ok: boolean
  command: string
  data?: T
  error?: ErrorBody
}

export interface AxNode {
  ref_id?: string | null
  role?: string
  name?: string
  value?: string | null
  description?: string
  states?: string[]
  available_actions?: string[]
  native_id?: { kind: string; value: string }
  bounds?: { x: number; y: number; width: number; height: number }
  children_count?: number
  row_count?: number
  column_count?: number
  children?: AxNode[]
  [key: string]: unknown
}

export interface SnapshotData {
  app?: string
  complete?: boolean
  truncated?: boolean
  ref_count?: number
  snapshot_id: string
  tree: AxNode
  window?: { id: string; title: string }
  [key: string]: unknown
}

export interface FindMatch {
  ref_id: string | null
  role?: string
  name?: string | null
  value?: string | null
  states?: string[]
  interactive?: boolean
  path?: string[]
  bounds?: { x: number; y: number; width: number; height: number }
}

export interface FindData {
  matches?: FindMatch[]
  count?: number
  snapshot_id?: string
  total_matches?: number
  truncated?: boolean
}

export interface DesktopApplication {
  name: string
  pid: number
  presentation?: string
  process_instance?: string
}

export interface DesktopWindow {
  id: string
  title: string
  app_name: string
  pid: number
  is_focused?: boolean
  minimized?: boolean
  visible?: boolean
  accessible?: boolean
  bounds?: { x: number; y: number; width: number; height: number }
}

export interface ActionData {
  action?: string
  disposition?: Disposition
  effect?: 'observed' | 'indeterminate' | 'not_observed' | string
  post_state?: Record<string, unknown>
  surfaces?: unknown
  details?: Record<string, unknown>
  [key: string]: unknown
}

export interface ScreenshotData {
  data: string
  format: string
  width: number
  height: number
  scale_factor?: number
}

export interface StatusData {
  platform: string
  version: string
  permissions: Record<string, { state: string }>
  supported_surfaces?: string[]
  state_root_privacy?: { ok: boolean; [k: string]: unknown }
  [key: string]: unknown
}

/** Target for observation commands. Exactly one of app/windowId is normally given. */
export interface Target {
  app?: string
  windowId?: string
}

export interface SnapshotOptions extends Target {
  root?: string
  interactiveOnly?: boolean
  skeleton?: boolean
  maxDepth?: number
  surface?: string
  includeBounds?: boolean
  timeoutMs?: number
}

export interface FindOptions extends Target {
  root?: string
  role?: string
  name?: string
  text?: string
  value?: string
  nativeId?: string
  exact?: boolean
  limit?: number
}

export interface WaitOptions {
  app?: string
  text?: string
  element?: string
  predicate?: 'exists' | 'enabled' | 'visible' | 'actionable' | 'value'
  value?: string
  window?: string
  event?: string
  surface?: string
  timeoutMs?: number
}

export interface ActionOptions {
  headed?: boolean
  /** role:text selector; agent-desktop polls for it after acting and returns a snapshot. */
  waitFor?: string
  waitTimeoutMs?: number
}

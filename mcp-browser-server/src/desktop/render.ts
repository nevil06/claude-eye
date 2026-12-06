// Compact text renderings of agent-desktop results for the model.
//
// Raw snapshot JSON repeats keys, role descriptions, native runtime ids and the
// near-universal "SetFocus" action on every node. The outline keeps what the
// model needs to choose and act (role, name, value, states, ref, meaningful
// actions, stable automation id) at a fraction of the size.

import { createHash } from 'node:crypto'
import type { AxNode, FindData, SnapshotData } from './types.js'

const NOISE_ACTIONS = new Set(['SetFocus'])
const MAX_TEXT = 120

function q(s: string): string {
  const t = s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}…` : s
  return JSON.stringify(t)
}

function nodeLine(n: AxNode): string {
  const parts: string[] = [n.role ?? 'node']
  if (n.name) parts.push(q(n.name))
  if (n.value !== undefined && n.value !== null && n.value !== '' && n.value !== n.name) parts.push(`value=${q(String(n.value))}`)
  if (n.ref_id) parts.push(`[${n.ref_id}]`)
  if (n.states?.length) parts.push(`{${n.states.join(',')}}`)
  const actions = (n.available_actions ?? []).filter((a) => !NOISE_ACTIONS.has(a))
  if (actions.length) parts.push(`actions=${actions.join(',')}`)
  // Automation ids that are pure numbers are runtime handles, not stable identity.
  if (n.native_id?.value && !/^\d+$/.test(n.native_id.value)) parts.push(`#${n.native_id.value}`)
  if (typeof n.children_count === 'number' && !n.children?.length) parts.push(`(+${n.children_count} children, drill with root)`)
  if (typeof n.row_count === 'number') parts.push(`rows=${n.row_count}`)
  if (typeof n.column_count === 'number') parts.push(`cols=${n.column_count}`)
  if (n.bounds) parts.push(`@${Math.round(n.bounds.x)},${Math.round(n.bounds.y)} ${Math.round(n.bounds.width)}x${Math.round(n.bounds.height)}`)
  return parts.join(' ')
}

function walk(n: AxNode, depth: number, lines: string[]): void {
  lines.push(`${'  '.repeat(depth)}- ${nodeLine(n)}`)
  for (const c of n.children ?? []) walk(c, depth + 1, lines)
}

export function snapshotHeader(s: SnapshotData): string {
  const bits = [`snapshot ${s.snapshot_id}`]
  if (s.app) bits.push(`app=${q(s.app)}`)
  if (s.window) bits.push(`window=${q(s.window.title)} (${s.window.id})`)
  bits.push(`refs=${s.ref_count ?? '?'}`)
  bits.push(`complete=${s.complete !== false && !s.truncated}`)
  return bits.join(' ')
}

export function renderSnapshot(s: SnapshotData): string {
  const lines = [snapshotHeader(s)]
  if (s.complete === false || s.truncated) {
    lines.push('NOTE: observation is incomplete; missing elements are not proof of absence. Drill a root ref or raise maxDepth.')
  }
  walk(s.tree, 0, lines)
  return lines.join('\n')
}

export function renderFind(f: FindData): string {
  if (typeof f.count === 'number' && !f.matches) return `count=${f.count}`
  const matches = f.matches ?? []
  const lines = [`find snapshot ${f.snapshot_id ?? '?'}: ${matches.length} shown of ${f.total_matches ?? matches.length}${f.truncated ? ' (truncated)' : ''}`]
  for (const m of matches) {
    const parts: string[] = [m.role ?? 'node']
    if (m.name) parts.push(q(m.name))
    if (m.value) parts.push(`value=${q(m.value)}`)
    parts.push(m.ref_id ? `[${m.ref_id}]` : '[no ref: not interactive]')
    if (m.states?.length) parts.push(`{${m.states.join(',')}}`)
    if (m.path?.length) parts.push(`in ${m.path.join(' > ')}`)
    lines.push(`- ${parts.join(' ')}`)
  }
  return lines.join('\n')
}

/** Structural fingerprint of a tree, ignoring snapshot-specific ref ids. */
export function treeFingerprint(n: AxNode): string {
  const h = createHash('sha256')
  const visit = (x: AxNode) => {
    h.update(`${x.role}|${x.name ?? ''}|${x.value ?? ''}|${(x.states ?? []).join(',')}|${x.ref_id ? 'r' : ''}|${x.children_count ?? ''}(`)
    for (const c of x.children ?? []) visit(c)
    h.update(')')
  }
  visit(n)
  return h.digest('hex')
}

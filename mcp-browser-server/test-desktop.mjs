// End-to-end test of the desktop_* tools through the real MCP server over stdio.
//
// Drives ../test-desktop/fixture.ps1 (a harmless WinForms window) on Windows.
// Refs are copied out of the rendered outline exactly as a model would; none
// are hardcoded. Requires: npm run build, agent-desktop installed, and an
// interactive Windows desktop session.
//
//   node test-desktop.mjs

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'

const here = (p) => fileURLToPath(new URL(p, import.meta.url))
let passed = 0
let failed = 0
const timings = []

function check(label, ok, got) {
  if (ok) {
    console.log(`  ✓ ${label}`)
    passed++
  } else {
    console.error(`  ✗ ${label}`)
    if (got !== undefined) console.error(`    Got: ${String(typeof got === 'string' ? got : JSON.stringify(got)).slice(0, 400)}`)
    failed++
  }
}

async function connect(env = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [here('./dist/index.js')],
    env: { ...process.env, ...env },
    stderr: 'inherit',
  })
  const client = new Client({ name: 'desktop-test', version: '1.0.0' })
  await client.connect(transport)
  return client
}

async function call(client, name, args = {}) {
  const t0 = Date.now()
  const res = await client.callTool({ name, arguments: args })
  const ms = Date.now() - t0
  const text = res.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n')
  timings.push({ name, ms, chars: text.length })
  return { ...res, text, ms }
}

const errCode = (r) => {
  try {
    return JSON.parse(r.text).error
  } catch {
    return undefined
  }
}
/** Pull the ref for an element line matching role and "name" out of an outline. */
function refFor(outline, role, name) {
  const line = outline.split('\n').find((l) => l.includes(`- ${role} ${JSON.stringify(name)}`))
  return line?.match(/\[(@s[a-z0-9]+:e\d+)\]/)?.[1]
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ─────────────────────────────────────────────────────────────────────────────

console.log('\n=== Desktop (agent-desktop) MCP Test ===\n')

if (process.platform !== 'win32') {
  console.log('The interaction fixture is WinForms (Windows only). On macOS/Linux, run the status/list checks')
  console.log('manually: see README "Testing desktop automation".')
  process.exit(0)
}

const client = await connect()

// Test G (part): browser tools still registered alongside desktop tools
console.log('0. tool registry')
const { tools } = await client.listTools()
const names = tools.map((t) => t.name)
check('existing 21 browser_* tools still registered', names.filter((n) => n.startsWith('browser_')).length === 21, names)
check('desktop_* tools registered', names.filter((n) => n.startsWith('desktop_')).length >= 20, names)
check('server publishes agent instructions', (client.getInstructions() ?? '').includes('Observe, act, verify'))
check('close_app marked destructive', tools.find((t) => t.name === 'desktop_close_app')?.annotations?.destructiveHint === true)

// Test A: installation / status
console.log('\n1. desktop_status (Test A)')
const st = await call(client, 'desktop_status')
const status = JSON.parse(st.text)
check('status ok', !st.isError, st.text)
check('platform windows', status.status?.platform === 'windows', status.status)
check('arch reported', ['x86_64', 'aarch64'].includes(status.version?.target), status.version)
check('accessibility permission granted', status.status?.permissions?.accessibility?.state === 'granted', status.status?.permissions)
check('supported surfaces listed', (status.status?.supported_surfaces ?? []).includes('window'))
check('native binary resolved (no .cmd shim)', /\.exe$/i.test(status.binary), status.binary)
check('headed disabled by default', status.policy?.headedAllowed === false, status.policy)

// Launch the fixture with a unique title
const title = `Claude Eye Fixture ${randomBytes(3).toString('hex')}`
const fixture = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', here('../test-desktop/fixture.ps1'), '-Title', title], { stdio: 'ignore' })

// Test B: discovery (wait for the window by condition, not a fixed sleep)
console.log('\n2. discovery (Test B)')
const w = await call(client, 'desktop_wait', { window: title, timeoutMs: 20000 })
check('desktop_wait sees fixture window open', !w.isError && JSON.parse(w.text).found !== false, w.text)
const apps = await call(client, 'desktop_list_apps')
check('list_apps returns apps', !apps.isError && JSON.parse(apps.text).length > 0, apps.text)
check('list_apps includes powershell.exe', JSON.parse(apps.text).some((a) => a.name.toLowerCase() === 'powershell.exe'))
const wins = await call(client, 'desktop_list_windows')
const winLine = wins.text.split('\n').find((l) => l.includes(JSON.stringify(title)))
const windowId = winLine?.match(/(w-[0-9A-Za-z_-]+)/)?.[1]
check('list_windows finds fixture window', !!windowId, wins.text)

// Test C: snapshot
console.log('\n3. desktop_snapshot (Test C)')
const snap = await call(client, 'desktop_snapshot', { windowId })
console.log(snap.text.split('\n').map((l) => `      ${l}`).join('\n'))
const sid = snap.text.match(/^snapshot (s[a-z0-9]+)/)?.[1]
check('outline has snapshot id', !!sid, snap.text)
check('complete observation', snap.text.includes('complete=true'))
const nameRef = refFor(snap.text, 'textfield', 'Name')
const greetRef = refFor(snap.text, 'button', 'Greet')
const shoutRef = refFor(snap.text, 'checkbox', 'Shout')
check('textfield ref found', !!nameRef, snap.text)
check('button ref found', !!greetRef)
check('checkbox ref found', !!shoutRef)
check('refs carry the snapshot id', [nameRef, greetRef, shoutRef].every((r) => r?.startsWith(`@${sid}:`)))
const snapJson = await call(client, 'desktop_snapshot', { windowId, format: 'json' })
const parsed = JSON.parse(snapJson.text)
check('json format parses with tree + snapshot_id', !!parsed.tree && typeof parsed.snapshot_id === 'string')
check('outline is smaller than raw json', snap.text.length < snapJson.text.length, `${snap.text.length} vs ${snapJson.text.length}`)
const snapAgain = await call(client, 'desktop_snapshot', { windowId })
check('unchanged UI reported as UNCHANGED (no tree resent)', snapAgain.text.includes('UNCHANGED'), snapAgain.text)

// Test D: interaction loop  observe → act → verify
console.log('\n4. interaction loop (Test D)')
const found = await call(client, 'desktop_find', { windowId, role: 'textfield', name: 'Name' })
const foundRef = found.text.match(/\[(@s[a-z0-9]+:e\d+)\]/)?.[1]
check('find textfield returns a ref', !!foundRef, found.text)
const sv = await call(client, 'desktop_set_value', { ref: foundRef, value: 'Ada' })
check('set_value delivered_verified', sv.text.includes('delivery=delivered_verified'), sv.text)
const val = await call(client, 'desktop_get', { ref: foundRef, property: 'value' })
check('get value reads back "Ada"', JSON.parse(val.text).value === 'Ada', val.text)
const ck = await call(client, 'desktop_set_checked', { ref: shoutRef, checked: true })
check('check delivered_verified', ck.text.includes('delivery=delivered_verified'), ck.text)
const isChecked = await call(client, 'desktop_is', { ref: shoutRef, property: 'checked' })
check('is checked → true', /true/.test(isChecked.text), isChecked.text)
const clk = await call(client, 'desktop_click', { ref: greetRef })
check('click reports delivery', /delivery=/.test(clk.text), clk.text)
check('click result asks for verification when unverified', clk.text.includes('delivery=delivered_verified') || clk.text.includes('Unverified'), clk.text)
const verify = await call(client, 'desktop_find', { windowId, role: 'statictext', text: 'HELLO, ADA!' })
check('verified: status label shows "HELLO, ADA!"', verify.text.includes('"HELLO, ADA!"'), verify.text)
const waitOk = await call(client, 'desktop_wait', { app: 'powershell.exe', text: 'HELLO, ADA!', timeoutMs: 5000 })
check('desktop_wait text condition found', !waitOk.isError && JSON.parse(waitOk.text).found === true, waitOk.text)

// act + verify in one call with waitFor
const sv2 = await call(client, 'desktop_set_value', { ref: foundRef, value: 'Grace' })
await call(client, 'desktop_set_checked', { ref: shoutRef, checked: false })
const clk2 = await call(client, 'desktop_click', { ref: greetRef, waitFor: 'statictext:Hello, Grace!', waitTimeoutMs: 5000 })
check('click with waitFor returns matched post-action snapshot', clk2.text.includes('waitFor matched') && clk2.text.includes('"Hello, Grace!"'), clk2.text)
check('set_value 2 ok', !sv2.isError)

// sensitive value never echoed
const sens = await call(client, 'desktop_set_value', { ref: foundRef, value: 'hunter2-secret', sensitive: true })
check('sensitive set_value succeeds', !sens.isError, sens.text)
check('sensitive value not echoed in result', !sens.text.includes('hunter2-secret'), sens.text)

// Test E: screenshot fallback
console.log('\n5. desktop_screenshot (Test E)')
const shot = await call(client, 'desktop_screenshot', { windowId })
const img = shot.content.find((c) => c.type === 'image')
check('returns image content', !!img && img.mimeType === 'image/png', shot.content.map((c) => c.type))
check('PNG signature', !!img && Buffer.from(img.data, 'base64').subarray(1, 4).toString() === 'PNG')

// Test F (error handling / recovery / policy)
console.log('\n6. errors, recovery and policy')
const bad = await call(client, 'desktop_click', { ref: '@sdoesnotexist1:e1' })
check('fabricated ref → SNAPSHOT_NOT_FOUND', bad.isError && errCode(bad) === 'SNAPSHOT_NOT_FOUND', bad.text)
check('error carries next_step guidance', JSON.parse(bad.text).next_step?.includes('fresh'), bad.text)
const malformed = await call(client, 'desktop_click', { ref: 'e3' })
check('malformed ref → INVALID_ARGS (rejected before execution)', malformed.isError && errCode(malformed) === 'INVALID_ARGS', malformed.text)
const inj = await call(client, 'desktop_find', { windowId, role: 'button', name: 'x" & calc.exe & "' })
check('shell metacharacters are inert (no injection, plain no-match)', !inj.isError && inj.text.includes('0 shown'), inj.text)
const typed = await call(client, 'desktop_type', { ref: foundRef, text: 'x' })
check('headless type on Windows → POLICY_DENIED from agent-desktop', typed.isError && errCode(typed) === 'POLICY_DENIED', typed.text)
check('POLICY_DENIED says to stop, not retry headed', JSON.parse(typed.text).next_step?.includes('Do not retry with headed'))
const headed = await call(client, 'desktop_click', { ref: greetRef, headed: true })
check('headed request refused by server policy', headed.isError && errCode(headed) === 'POLICY_DENIED' && headed.text.includes('CLAUDE_EYE_DESKTOP_ALLOW_HEADED'), headed.text)
const noApp = await call(client, 'desktop_snapshot', { app: 'definitely-not-running-xyz.exe' })
check('unknown app → APP_NOT_FOUND', noApp.isError && errCode(noApp) === 'APP_NOT_FOUND', noApp.text)
const close1 = await call(client, 'desktop_close_app', { app: 'powershell.exe' })
check('close_app without confirm → CONFIRMATION_REQUIRED', close1.isError && errCode(close1) === 'CONFIRMATION_REQUIRED', close1.text)
const close2 = await call(client, 'desktop_close_app', { app: 'powershell.exe', confirm: true, force: true })
check('force close without unsaved-work consent → CONFIRMATION_REQUIRED', close2.isError && errCode(close2) === 'CONFIRMATION_REQUIRED', close2.text)
const sleepOnly = await call(client, 'desktop_wait', { timeoutMs: 1000 })
check('wait without a condition refused (no blind sleeps)', sleepOnly.isError && errCode(sleepOnly) === 'INVALID_ARGS')

// Allowlist policy in a second server instance
console.log('\n7. app allowlist policy')
const restricted = await connect({ CLAUDE_EYE_DESKTOP_ALLOWED_APPS: 'notepad.exe' })
const rs = await call(restricted, 'desktop_snapshot', { windowId })
check('window of non-allowlisted app → POLICY_DENIED', rs.isError && errCode(rs) === 'POLICY_DENIED', rs.text)
const rw = await call(restricted, 'desktop_list_windows')
check('list_windows hides non-allowlisted apps', !rw.text.includes(title), rw.text)
const rr = await call(restricted, 'desktop_click', { ref: greetRef })
check('ref from a snapshot this server did not take → POLICY_DENIED', rr.isError && errCode(rr) === 'POLICY_DENIED', rr.text)
await restricted.close()

// Stale ref after the window goes away
console.log('\n8. stale ref recovery')
fixture.kill()
await call(client, 'desktop_wait', { event: 'window-closed', app: 'powershell.exe', timeoutMs: 3000 }) // baseline may already be past; tolerated
await sleep(500)
const stale = await call(client, 'desktop_click', { ref: greetRef })
console.log(`      code after window closed: ${errCode(stale)}`)
check('acting on a ref whose window closed fails safely', stale.isError && ['STALE_REF', 'APP_NOT_FOUND', 'WINDOW_NOT_FOUND', 'ELEMENT_NOT_FOUND'].includes(errCode(stale)), stale.text)
check('nothing delivered', JSON.parse(stale.text).disposition?.delivery === 'not_delivered', stale.text)

await client.close()

console.log('\nTimings (ms, chars returned):')
for (const t of timings) console.log(`  ${t.name.padEnd(22)} ${String(t.ms).padStart(5)} ms  ${String(t.chars).padStart(6)} chars`)

console.log(`\n${'='.repeat(35)}`)
console.log(`PASSED: ${passed}  FAILED: ${failed}`)
console.log(`${'='.repeat(35)}\n`)
process.exit(failed > 0 ? 1 : 0)

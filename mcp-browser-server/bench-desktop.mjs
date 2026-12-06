// Measures latency and model-context size of accessibility observations versus
// screenshots, on the WinForms fixture (and optionally a larger running app).
//
//   node bench-desktop.mjs                 # fixture only
//   BENCH_APP=explorer.exe node bench-desktop.mjs   # also measure an open app (sizes only, no content printed)
//
// Image token estimate uses Anthropic's published approximation
// tokens ≈ (width × height) / 750 after downscaling to a 1568 px long edge.
// Text token estimate is chars / 4. Both are estimates; latencies are measured.

import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { randomBytes } from 'node:crypto'

const here = (p) => fileURLToPath(new URL(p, import.meta.url))
const { AgentDesktopProvider } = await import(pathToFileURL(here('./dist/desktop/provider.js')).href)
const { renderSnapshot, renderFind } = await import(pathToFileURL(here('./dist/desktop/render.js')).href)

const N = Number(process.env.BENCH_RUNS ?? 10)
const p = new AgentDesktopProvider()

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const textTokens = (s) => Math.round(s.length / 4)
function imageTokens(w, h) {
  const scale = Math.min(1, 1568 / Math.max(w, h))
  return Math.round((w * scale * h * scale) / 750)
}

async function time(fn) {
  const ms = []
  let last
  for (let i = 0; i < N; i++) {
    const t0 = performance.now()
    last = await fn()
    ms.push(performance.now() - t0)
  }
  return { ms: Math.round(median(ms)), last }
}

async function measure(label, target) {
  const rows = []
  const add = (what, r, tokens, chars) => rows.push({ what, medianMs: r.ms, chars, estTokens: tokens })

  const outline = await time(async () => renderSnapshot((await p.getSnapshot({ ...target })).snapshot))
  add('snapshot -i (outline)', outline, textTokens(outline.last), outline.last.length)

  const rawI = await time(async () => JSON.stringify((await p.getSnapshot({ ...target })).snapshot))
  add('snapshot -i (raw JSON)', rawI, textTokens(rawI.last), rawI.last.length)

  const full = await time(async () => renderSnapshot((await p.getSnapshot({ ...target, interactiveOnly: false })).snapshot))
  add('snapshot full (outline)', full, textTokens(full.last), full.last.length)

  const skel = await time(async () => renderSnapshot((await p.getSnapshot({ ...target, skeleton: true })).snapshot))
  add('snapshot skeleton -i (outline)', skel, textTokens(skel.last), skel.last.length)

  const find = await time(async () => renderFind(await p.findElements({ ...target, role: 'button', limit: 5 })))
  add('find role=button limit=5', find, textTokens(find.last), find.last.length)

  const shot = await time(() => p.captureScreenshot(target))
  add(`screenshot ${shot.last.width}x${shot.last.height}`, shot, imageTokens(shot.last.width, shot.last.height), shot.last.data.length)

  console.log(`\n${label} (median of ${N})`)
  console.table(rows)
  return Object.fromEntries(rows.map((r) => [r.what.split(' ')[0] + (r.what.includes('raw') ? '_raw' : r.what.includes('full') ? '_full' : r.what.includes('skeleton') ? '_skel' : ''), r]))
}

// ─── fixture ─────────────────────────────────────────────────────────────────

if (process.platform !== 'win32') {
  console.log('Fixture benchmark is Windows-only. Set BENCH_APP to measure an app on this platform.')
} else {
  const title = `Claude Eye Bench ${randomBytes(3).toString('hex')}`
  const fixture = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', here('../test-desktop/fixture.ps1'), '-Title', title], { stdio: 'ignore' })
  try {
    await p.wait({ window: title, timeoutMs: 20000 })
    const win = (await p.listWindows('powershell.exe')).find((w) => w.title === title)
    const m = await measure('Fixture window', { windowId: win.id })

    // Representative task: enter a name, tick a box, press a button, verify the label.
    // Accessibility loop: 1 observe + 3 actions + 1 verify read.
    // Screenshot loop: a screenshot before each of the 3 actions plus one to verify
    // (and it still needs coordinates + headed mouse input to act at all).
    const a11yTask = m.snapshot.estTokens + 3 * 70 + m.find.estTokens
    const shotTask = 4 * m.screenshot.estTokens
    console.log('\nTask "fill name, tick Shout, click Greet, verify label" — estimated context per run:')
    console.log(`  accessibility-first: ~${a11yTask} tokens (1 snapshot, 3 action results ≈70 tokens each, 1 find)`)
    console.log(`  screenshot-per-step: ~${shotTask} tokens (4 screenshots), plus coordinate actions that need headed mode`)
  } finally {
    fixture.kill()
  }
}

// ─── optional real app ───────────────────────────────────────────────────────

if (process.env.BENCH_APP) {
  const wins = await p.listWindows(process.env.BENCH_APP)
  const win = wins.find((w) => !w.minimized) ?? wins[0]
  if (!win) console.log(`\nNo window for ${process.env.BENCH_APP}`)
  else if (win.minimized) console.log(`\n${process.env.BENCH_APP} window is minimized; restore it to measure.`)
  else await measure(`${process.env.BENCH_APP} window (sizes only)`, { windowId: win.id })
}

console.log('\nagent-desktop command stats:', Object.fromEntries(p.stats))

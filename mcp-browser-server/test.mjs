// Comprehensive test of all mcp-browser-server tools
import { navigate } from './dist/tools/navigate.js'
import { screenshot } from './dist/tools/screenshot.js'
import { getDOM, queryElements } from './dist/tools/dom.js'
import { getComputedStyles } from './dist/tools/styles.js'
import { getConsoleLogs, getNetworkErrors } from './dist/tools/console.js'
import { click, typeText, setViewport } from './dist/tools/interact.js'
import { checkAllTextContrast } from './dist/tools/contrast.js'
import { getAccessibilityIssues } from './dist/tools/accessibility.js'
import { writeFileSync } from 'fs'

const URL = 'http://localhost:7777'
let passed = 0
let failed = 0

function log(label, result, check) {
  const ok = check(result)
  if (ok) {
    console.log(`  ✓ ${label}`)
    passed++
  } else {
    console.error(`  ✗ ${label}`)
    console.error(`    Got: ${typeof result === 'string' ? result.slice(0, 200) : result}`)
    failed++
  }
}

console.log('\n=== MCP Browser Server Test ===\n')

// 1. Navigate
console.log('1. browser_navigate')
const navResult = await navigate(URL)
const nav = JSON.parse(navResult)
log('status 200', nav, r => r.status === 200)
log('title contains "Test"', nav, r => r.title.includes('Test'))
log('finalUrl correct', nav, r => r.finalUrl.includes('localhost:7777'))

// wait 2s for the intentional JS error to fire
await new Promise(r => setTimeout(r, 2000))

// 2. Screenshot
console.log('\n2. browser_screenshot')
const b64 = await screenshot()
log('returns base64 string', b64, r => typeof r === 'string' && r.length > 1000)
writeFileSync('test-screenshot.png', Buffer.from(b64, 'base64'))
log('wrote test-screenshot.png', b64, () => true)

// 3. DOM
console.log('\n3. browser_get_dom')
const dom = await getDOM()
log('contains h1 tag', dom, r => r.includes('<h1>'))
log('contains test text', dom, r => r.includes('normal contrast'))
log('rendered after JS (not empty)', dom, r => r.length > 500)

// 4. Query elements
console.log('\n4. browser_query_elements')
const els = JSON.parse(await queryElements('button'))
log('found button', els, r => r.length > 0)
log('button has text', els, r => r[0]?.text?.includes('Click'))
log('button has bounding box', els, r => r[0]?.rect?.width > 0)

// 5. Computed styles
console.log('\n5. browser_get_computed_styles')
const styles = JSON.parse(await getComputedStyles('h1'))
log('has color property', styles, r => !!r.color)
log('color is rgb format', styles, r => r.color.startsWith('rgb'))
log('has font-size', styles, r => !!r['font-size'])
log('font-size is px', styles, r => r['font-size'].includes('px'))

// 6. Console logs
console.log('\n6. browser_get_console_logs')
const logs = JSON.parse(getConsoleLogs())
log('captured console.log', logs, r => r.logs.some(l => l.text.includes('Page loaded OK')))
log('captured console.warn', logs, r => r.logs.some(l => l.type === 'warning' || l.type === 'warn' || l.text.includes('test warning')))
log('captured page JS error (undefinedVar)', logs, r => r.logs.some(l => l.type === 'error'))

// 7. Network errors
console.log('\n7. browser_get_network_errors')
const netErrs = JSON.parse(getNetworkErrors())
log('detected missing.png 404', netErrs, r => r.errors.some(e => e.url.includes('missing.png')))

// 8. Contrast check
console.log('\n8. browser_check_all_contrast')
const contrast = JSON.parse(await checkAllTextContrast())
log('found contrast failures', contrast, r => r.failures > 0)
log('bad-contrast class detected', contrast, r =>
  r.results.some(x => x.wcagAA === 'FAIL')
)
log('good contrast also present', contrast, r =>
  r.results.some(x => x.wcagAA === 'PASS')
)

// 9. Accessibility issues
console.log('\n9. browser_check_accessibility')
const a11y = JSON.parse(await getAccessibilityIssues())
log('found issues', a11y, r => r.total > 0)
log('detected missing alt on img', a11y, r =>
  r.issues.some(i => i.issue.includes('alt'))
)

// 10. Interaction — click button
console.log('\n10. browser_click + state check')
const clickResult = await click('#btn')
log('click reported success', clickResult, r => r.includes('Clicked'))
const afterClick = JSON.parse(await queryElements('#result'))
log('button click changed DOM (result text set)', afterClick, r =>
  r.some(el => el.text === 'Clicked!')
)

// 11. Type into input
console.log('\n11. browser_type')
const typeResult = await typeText('#name', 'Hello World')
log('type reported success', typeResult, r => r.includes('Hello World'))
const inputVal = JSON.parse(await queryElements('#name'))
log('input value reflects typed text', inputVal, r =>
  r.some(el => el.value === 'Hello World')
)

// 12. Viewport / responsive
console.log('\n12. browser_set_viewport')
const vpResult = await setViewport(375, 667)
log('viewport set to mobile', vpResult, r => r.includes('375x667'))
const mobileShot = await screenshot()
log('mobile screenshot captured', mobileShot, r => r.length > 500)
writeFileSync('test-screenshot-mobile.png', Buffer.from(mobileShot, 'base64'))

// Summary
console.log(`\n${'='.repeat(35)}`)
console.log(`PASSED: ${passed}  FAILED: ${failed}`)
console.log(`${'='.repeat(35)}\n`)
if (failed > 0) process.exit(1)

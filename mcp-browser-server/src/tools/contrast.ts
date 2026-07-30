import { getPage } from '../browser.js'

// Convert any CSS color string to [r, g, b]
function parseColor(color: string): [number, number, number] | null {
  // Handle rgb(a) format: rgb(255, 0, 0) or rgba(255, 0, 0, 1)
  const rgbMatch = color.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/)
  if (rgbMatch) {
    return [parseInt(rgbMatch[1]), parseInt(rgbMatch[2]), parseInt(rgbMatch[3])]
  }
  return null
}

// WCAG relative luminance formula
function relativeLuminance(r: number, g: number, b: number): number {
  const [rs, gs, bs] = [r, g, b].map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * rs + 0.7152 * gs + 0.0722 * bs
}

// WCAG contrast ratio
function contrastRatio(l1: number, l2: number): number {
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

export async function checkContrast(selector: string): Promise<string> {
  const page = await getPage()

  const results = await page.$$eval(selector, (els) =>
    els.map((el) => {
      const computed = window.getComputedStyle(el)
      return {
        tag: el.tagName.toLowerCase(),
        id: el.id || null,
        text: el.textContent?.trim().slice(0, 100) || '',
        color: computed.color,
        backgroundColor: computed.backgroundColor,
        fontSize: computed.fontSize,
        fontWeight: computed.fontWeight,
      }
    })
  )

  const analyzed = results.map((item) => {
    const fg = parseColor(item.color)
    const bg = parseColor(item.backgroundColor)

    if (!fg || !bg) {
      return { ...item, contrastRatio: null, wcagAA: null, wcagAAA: null, issue: 'Could not parse colors' }
    }

    const fgL = relativeLuminance(...fg)
    const bgL = relativeLuminance(...bg)
    const ratio = contrastRatio(fgL, bgL)
    const ratioRounded = Math.round(ratio * 100) / 100

    // WCAG 2.1 thresholds
    const isLargeText =
      parseFloat(item.fontSize) >= 18 ||
      (parseFloat(item.fontSize) >= 14 && item.fontWeight >= '700')

    const passAA = isLargeText ? ratio >= 3 : ratio >= 4.5
    const passAAA = isLargeText ? ratio >= 4.5 : ratio >= 7

    return {
      tag: item.tag,
      id: item.id,
      text: item.text,
      color: item.color,
      backgroundColor: item.backgroundColor,
      fontSize: item.fontSize,
      fontWeight: item.fontWeight,
      contrastRatio: ratioRounded,
      wcagAA: passAA ? 'PASS' : 'FAIL',
      wcagAAA: passAAA ? 'PASS' : 'FAIL',
      isLargeText,
    }
  })

  const failures = analyzed.filter((r) => r.wcagAA === 'FAIL')

  return JSON.stringify(
    {
      total: analyzed.length,
      failures: failures.length,
      results: analyzed,
    },
    null,
    2
  )
}

export async function checkAllTextContrast(): Promise<string> {
  return checkContrast(
    'p, h1, h2, h3, h4, h5, h6, span, a, button, label, li, td, th, div, input, textarea'
  )
}

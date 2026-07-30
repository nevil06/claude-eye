import { getPage } from '../browser.js'

export async function getAccessibilityIssues(): Promise<string> {
  const page = await getPage()

  const issues = await page.evaluate(() => {
    const problems: Array<{
      element: string
      issue: string
      suggestion: string
    }> = []

    // Images without alt text
    document.querySelectorAll('img').forEach((img) => {
      if (!img.alt && !img.getAttribute('aria-label') && !img.getAttribute('role')) {
        problems.push({
          element: `<img src="${img.src.slice(0, 80)}">`,
          issue: 'Image missing alt text',
          suggestion: 'Add alt="" for decorative images or alt="description" for meaningful ones',
        })
      }
    })

    // Buttons without accessible names
    document.querySelectorAll('button').forEach((btn) => {
      const name = btn.textContent?.trim() || btn.getAttribute('aria-label') || btn.title
      if (!name) {
        problems.push({
          element: btn.outerHTML.slice(0, 100),
          issue: 'Button has no accessible name',
          suggestion: 'Add text content or aria-label to the button',
        })
      }
    })

    // Inputs without labels
    document.querySelectorAll('input, textarea, select').forEach((input) => {
      const el = input as HTMLInputElement
      const id = el.id
      const hasLabel = id && document.querySelector(`label[for="${id}"]`)
      const hasAria = el.getAttribute('aria-label') || el.getAttribute('aria-labelledby')
      if (!hasLabel && !hasAria && el.type !== 'hidden' && el.type !== 'submit') {
        problems.push({
          element: el.outerHTML.slice(0, 100),
          issue: 'Form input missing label',
          suggestion: 'Add a <label> with matching "for" attribute or use aria-label',
        })
      }
    })

    // Links without text
    document.querySelectorAll('a').forEach((a) => {
      const text = a.textContent?.trim() || a.getAttribute('aria-label') || a.title
      if (!text) {
        problems.push({
          element: a.outerHTML.slice(0, 100),
          issue: 'Link has no accessible text',
          suggestion: 'Add visible text content or aria-label to the link',
        })
      }
    })

    // Missing lang attribute on html
    const html = document.querySelector('html')
    if (!html?.getAttribute('lang')) {
      problems.push({
        element: '<html>',
        issue: 'HTML element missing lang attribute',
        suggestion: 'Add lang="en" or appropriate language code',
      })
    }

    // Missing meta viewport
    const metaViewport = document.querySelector('meta[name="viewport"]')
    if (!metaViewport) {
      problems.push({
        element: '<head>',
        issue: 'Missing meta viewport tag',
        suggestion: 'Add <meta name="viewport" content="width=device-width, initial-scale=1">',
      })
    }

    return problems
  })

  return JSON.stringify(
    {
      total: issues.length,
      issues,
    },
    null,
    2
  )
}

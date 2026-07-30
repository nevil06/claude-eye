import { getPage } from '../browser.js'

export async function getDOM(): Promise<string> {
  const page = await getPage()
  // Returns the fully rendered DOM (after JS execution)
  const html = await page.content()
  return html
}

export async function getAccessibilityTree(): Promise<string> {
  const page = await getPage()
  // Use Playwright's built-in ARIA snapshot
  const snapshot = await page.evaluate(() => {
    function nodeToObj(node: Element): object {
      return {
        role: node.getAttribute('role') || node.tagName.toLowerCase(),
        name: node.getAttribute('aria-label') || node.getAttribute('alt') || node.textContent?.trim().slice(0, 80) || '',
        children: Array.from(node.children).map(nodeToObj),
      }
    }
    return nodeToObj(document.body)
  })
  return JSON.stringify(snapshot, null, 2)
}

export async function queryElements(selector: string): Promise<string> {
  const page = await getPage()

  const elements = await page.$$eval(selector, (els) =>
    els.map((el) => {
      const rect = el.getBoundingClientRect()
      const value =
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        el instanceof HTMLSelectElement
          ? el.value
          : null
      return {
        tag: el.tagName.toLowerCase(),
        id: el.id || null,
        className: el.className || null,
        text: el.textContent?.trim().slice(0, 200) || null,
        value,
        visible: rect.width > 0 && rect.height > 0,
        rect: {
          top: Math.round(rect.top),
          left: Math.round(rect.left),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        },
        attributes: Array.from(el.attributes).reduce(
          (acc: Record<string, string>, attr) => {
            acc[attr.name] = attr.value
            return acc
          },
          {}
        ),
      }
    })
  )

  return JSON.stringify(elements, null, 2)
}

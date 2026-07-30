import { getPage } from '../browser.js'

// CSS properties we care about for visual accuracy checks
const VISUAL_PROPERTIES = [
  'color',
  'background-color',
  'background',
  'font-size',
  'font-family',
  'font-weight',
  'line-height',
  'letter-spacing',
  'text-align',
  'display',
  'position',
  'width',
  'height',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'border',
  'border-radius',
  'box-shadow',
  'opacity',
  'z-index',
  'flex-direction',
  'justify-content',
  'align-items',
  'gap',
  'overflow',
  'visibility',
  'cursor',
]

export async function getComputedStyles(selector: string): Promise<string> {
  const page = await getPage()

  const styles = await page.$eval(
    selector,
    (el, props) => {
      const computed = window.getComputedStyle(el)
      const result: Record<string, string> = {}
      for (const prop of props) {
        result[prop] = computed.getPropertyValue(prop)
      }
      return result
    },
    VISUAL_PROPERTIES
  )

  return JSON.stringify(styles, null, 2)
}

export async function getComputedStylesAll(selector: string): Promise<string> {
  const page = await getPage()

  const results = await page.$$eval(
    selector,
    (els, props) =>
      els.map((el, i) => {
        const computed = window.getComputedStyle(el)
        const styles: Record<string, string> = {}
        for (const prop of props) {
          styles[prop] = computed.getPropertyValue(prop)
        }
        return {
          index: i,
          tag: el.tagName.toLowerCase(),
          id: el.id || null,
          className: el.className || null,
          styles,
        }
      }),
    VISUAL_PROPERTIES
  )

  return JSON.stringify(results, null, 2)
}

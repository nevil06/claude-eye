import { getPage } from '../browser.js'

export async function click(selector: string): Promise<string> {
  const page = await getPage()
  await page.locator(selector).first().waitFor({ timeout: 5000 })
  await page.locator(selector).first().click()
  // Wait for any navigation or re-render
  await page.waitForTimeout(500)
  return `Clicked: ${selector}`
}

export async function typeText(selector: string, text: string, clear = true): Promise<string> {
  const page = await getPage()
  const el = page.locator(selector).first()
  await el.waitFor({ timeout: 5000 })
  if (clear) await el.clear()
  await el.fill(text)
  return `Typed "${text}" into: ${selector}`
}

export async function hover(selector: string): Promise<string> {
  const page = await getPage()
  await page.locator(selector).first().hover()
  await page.waitForTimeout(300)
  return `Hovered: ${selector}`
}

export async function scroll(x: number, y: number): Promise<string> {
  const page = await getPage()
  await page.evaluate(({ x, y }) => window.scrollTo(x, y), { x, y })
  await page.waitForTimeout(300)
  return `Scrolled to (${x}, ${y})`
}

export async function waitForSelector(selector: string, timeout = 10000): Promise<string> {
  const page = await getPage()
  await page.waitForSelector(selector, { timeout })
  return `Element visible: ${selector}`
}

export async function evaluate(script: string): Promise<string> {
  const page = await getPage()
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const result = await page.evaluate(script)
  return JSON.stringify(result, null, 2)
}

export async function setViewport(width: number, height: number): Promise<string> {
  const page = await getPage()
  await page.setViewportSize({ width, height })
  await page.waitForTimeout(300)
  return `Viewport set to ${width}x${height}`
}

import { getPage } from '../browser.js'

export async function screenshot(selector?: string): Promise<string> {
  const page = await getPage()

  let imageBuffer: Buffer

  if (selector) {
    const element = page.locator(selector).first()
    await element.waitFor({ timeout: 5000 })
    imageBuffer = await element.screenshot({ type: 'png' }) as Buffer
  } else {
    imageBuffer = await page.screenshot({ type: 'png', fullPage: true }) as Buffer
  }

  return imageBuffer.toString('base64')
}

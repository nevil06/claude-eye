import { getPage, clearLogs } from '../browser.js'

export async function navigate(url: string): Promise<string> {
  const page = await getPage()
  clearLogs() // fresh logs per navigation

  const response = await page.goto(url, {
    waitUntil: 'networkidle',
    timeout: 30000,
  })

  const status = response?.status() ?? 0
  const title = await page.title()
  const finalUrl = page.url()

  return JSON.stringify({ status, title, finalUrl, ok: status < 400 }, null, 2)
}

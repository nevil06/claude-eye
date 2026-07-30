import { chromium, Browser, BrowserContext, Page } from 'playwright'

let browser: Browser | null = null
let context: BrowserContext | null = null
let page: Page | null = null

// Tracks all console messages and network failures per page session
export const consoleLogs: Array<{ type: string; text: string; timestamp: string }> = []
export const networkErrors: Array<{ url: string; status: number | null; error: string | null }> = []

export async function getPage(): Promise<Page> {
  if (!browser || !browser.isConnected()) {
    browser = await chromium.launch({ headless: false })
  }

  if (!context) {
    context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
    })
  }

  if (!page || page.isClosed()) {
    page = await context.newPage()

    // Capture all console messages
    page.on('console', (msg) => {
      consoleLogs.push({
        type: msg.type(),
        text: msg.text(),
        timestamp: new Date().toISOString(),
      })
    })

    // Capture page errors (uncaught exceptions)
    page.on('pageerror', (err) => {
      consoleLogs.push({
        type: 'error',
        text: `[PAGE ERROR] ${err.message}`,
        timestamp: new Date().toISOString(),
      })
    })

    // Capture failed network requests
    page.on('response', (response) => {
      if (response.status() >= 400) {
        networkErrors.push({
          url: response.url(),
          status: response.status(),
          error: null,
        })
      }
    })

    page.on('requestfailed', (request) => {
      networkErrors.push({
        url: request.url(),
        status: null,
        error: request.failure()?.errorText ?? 'Unknown error',
      })
    })
  }

  return page
}

export function clearLogs(): void {
  consoleLogs.length = 0
  networkErrors.length = 0
}

export async function resetPage(): Promise<void> {
  if (page && !page.isClosed()) {
    await page.close()
    page = null
  }
  clearLogs()
}

export async function closeBrowser(): Promise<void> {
  if (browser) {
    await browser.close()
    browser = null
    context = null
    page = null
  }
}

import { getPage } from '../browser.js'

interface PickedElement {
  selector: string
  tag: string
  id: string | null
  className: string | null
  text: string | null
  rect: { top: number; left: number; width: number; height: number }
}

// Waits for the user to click an element directly in the live browser window.
// Highlights whatever is under the cursor so the user can confirm before clicking,
// then resolves with a selector verified to match exactly that one element.
export async function pickElement(timeoutMs = 30000): Promise<string> {
  const page = await getPage()

  const result = await page.evaluate((timeout) => {
    return new Promise<PickedElement | null>((resolve) => {
      function cssPath(el: Element): string {
        if (el.id && document.querySelectorAll(`#${CSS.escape(el.id)}`).length === 1) {
          return `#${CSS.escape(el.id)}`
        }

        const parts: string[] = []
        let node: Element | null = el

        while (node && node.tagName.toLowerCase() !== 'html') {
          if (node.id && document.querySelectorAll(`#${CSS.escape(node.id)}`).length === 1) {
            parts.unshift(`#${CSS.escape(node.id)}`)
            break
          }

          let part = node.tagName.toLowerCase()
          const parent: Element | null = node.parentElement
          if (parent) {
            const sameTagSiblings = Array.from(parent.children).filter(
              (c) => c.tagName === node!.tagName
            )
            if (sameTagSiblings.length > 1) {
              part += `:nth-of-type(${sameTagSiblings.indexOf(node) + 1})`
            }
          }

          parts.unshift(part)
          node = parent
        }

        return parts.join(' > ')
      }

      const banner = document.createElement('div')
      banner.textContent = 'Click the element you want to select...'
      Object.assign(banner.style, {
        position: 'fixed',
        top: '0',
        left: '0',
        right: '0',
        background: '#ff3366',
        color: '#fff',
        font: 'bold 14px sans-serif',
        padding: '8px',
        textAlign: 'center',
        zIndex: '2147483647',
        pointerEvents: 'none',
      })
      document.body.appendChild(banner)

      const overlay = document.createElement('div')
      Object.assign(overlay.style, {
        position: 'fixed',
        pointerEvents: 'none',
        border: '2px solid #ff3366',
        background: 'rgba(255,51,102,0.15)',
        zIndex: '2147483647',
        display: 'none',
      })
      document.body.appendChild(overlay)

      const tooltip = document.createElement('div')
      Object.assign(tooltip.style, {
        position: 'fixed',
        zIndex: '2147483647',
        background: '#111',
        color: '#fff',
        font: '12px monospace',
        padding: '2px 6px',
        borderRadius: '4px',
        pointerEvents: 'none',
        display: 'none',
      })
      document.body.appendChild(tooltip)

      let timer: ReturnType<typeof setTimeout>

      function cleanup(): void {
        document.removeEventListener('mousemove', onMouseMove, true)
        document.removeEventListener('click', onClick, true)
        banner.remove()
        overlay.remove()
        tooltip.remove()
        clearTimeout(timer)
      }

      function onMouseMove(e: MouseEvent): void {
        const el = e.target as Element
        const rect = el.getBoundingClientRect()
        overlay.style.display = 'block'
        overlay.style.top = `${rect.top}px`
        overlay.style.left = `${rect.left}px`
        overlay.style.width = `${rect.width}px`
        overlay.style.height = `${rect.height}px`

        tooltip.style.display = 'block'
        tooltip.textContent = cssPath(el)
        tooltip.style.top = `${Math.max(0, rect.top - 22)}px`
        tooltip.style.left = `${rect.left}px`
      }

      function onClick(e: MouseEvent): void {
        e.preventDefault()
        e.stopPropagation()

        const el = e.target as Element
        const rect = el.getBoundingClientRect()
        const picked: PickedElement = {
          selector: cssPath(el),
          tag: el.tagName.toLowerCase(),
          id: el.id || null,
          className: (el as HTMLElement).className || null,
          text: el.textContent?.trim().slice(0, 200) || null,
          rect: {
            top: Math.round(rect.top),
            left: Math.round(rect.left),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          },
        }

        cleanup()
        resolve(picked)
      }

      document.addEventListener('mousemove', onMouseMove, true)
      document.addEventListener('click', onClick, true)

      timer = setTimeout(() => {
        cleanup()
        resolve(null)
      }, timeout)
    })
  }, timeoutMs)

  return JSON.stringify(
    result ?? { picked: false, message: 'No element was clicked within the timeout' },
    null,
    2
  )
}

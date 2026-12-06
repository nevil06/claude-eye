import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'

import { navigate } from './tools/navigate.js'
import { screenshot } from './tools/screenshot.js'
import { getDOM, getAccessibilityTree, queryElements } from './tools/dom.js'
import { getComputedStyles, getComputedStylesAll } from './tools/styles.js'
import { getConsoleLogs, getNetworkErrors, clearAllLogs } from './tools/console.js'
import { click, typeText, hover, scroll, waitForSelector, evaluate, setViewport } from './tools/interact.js'
import { checkContrast, checkAllTextContrast } from './tools/contrast.js'
import { getAccessibilityIssues } from './tools/accessibility.js'
import { pickElement } from './tools/pick.js'
import { desktopTools, desktopToolNames, handleDesktopTool, DESKTOP_INSTRUCTIONS } from './tools/desktop.js'

const server = new Server(
  { name: 'mcp-browser-server', version: '1.0.0' },
  { capabilities: { tools: {} }, instructions: DESKTOP_INSTRUCTIONS }
)

// ─── Tool definitions ────────────────────────────────────────────────────────

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'browser_navigate',
      description: 'Navigate to a URL. Waits for network to be idle before returning. Returns page status, title, and final URL.',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Full URL including http:// or https://' },
        },
        required: ['url'],
      },
    },
    {
      name: 'browser_screenshot',
      description: 'Take a screenshot of the current page (full page by default). Optionally target a specific element with a CSS selector.',
      inputSchema: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'Optional CSS selector to screenshot a specific element' },
        },
      },
    },
    {
      name: 'browser_get_dom',
      description: 'Get the fully rendered HTML of the current page (after JavaScript execution). Use this to see the actual rendered structure.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'browser_get_accessibility_tree',
      description: 'Get the full ARIA accessibility tree of the current page. Useful for understanding semantic structure and roles.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'browser_query_elements',
      description: 'Find elements matching a CSS selector and get their properties: tag, id, class, text, bounding box, visibility, and all attributes.',
      inputSchema: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector to query' },
        },
        required: ['selector'],
      },
    },
    {
      name: 'browser_get_computed_styles',
      description: 'Get exact computed CSS styles for an element (first match). Returns colors, fonts, spacing, layout properties as computed by the browser — 100% accurate pixel values.',
      inputSchema: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector of the element' },
        },
        required: ['selector'],
      },
    },
    {
      name: 'browser_get_computed_styles_all',
      description: 'Get computed CSS styles for ALL elements matching a selector. Useful for checking consistency across multiple elements.',
      inputSchema: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector' },
        },
        required: ['selector'],
      },
    },
    {
      name: 'browser_get_console_logs',
      description: 'Get all browser console messages (log, warn, error, info). Optionally filter by type. Captures JS errors and uncaught exceptions.',
      inputSchema: {
        type: 'object',
        properties: {
          filterType: {
            type: 'string',
            enum: ['log', 'warn', 'error', 'info', 'debug'],
            description: 'Optional: filter to a specific log type',
          },
        },
      },
    },
    {
      name: 'browser_get_network_errors',
      description: 'Get all network requests that failed (4xx, 5xx status codes or connection errors). Useful for finding broken API calls, missing assets, 404s.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'browser_clear_logs',
      description: 'Clear all captured console logs and network errors. Useful before performing a specific action you want to monitor.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'browser_click',
      description: 'Click an element on the page by CSS selector. Waits for element to be visible before clicking.',
      inputSchema: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector of element to click' },
        },
        required: ['selector'],
      },
    },
    {
      name: 'browser_type',
      description: 'Type text into an input field or textarea. Clears the field first by default.',
      inputSchema: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector of the input' },
          text: { type: 'string', description: 'Text to type' },
          clear: { type: 'boolean', description: 'Clear existing content first (default: true)' },
        },
        required: ['selector', 'text'],
      },
    },
    {
      name: 'browser_hover',
      description: 'Hover over an element. Useful for triggering hover states, tooltips, and dropdown menus, then take a screenshot to see the result.',
      inputSchema: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector of element to hover' },
        },
        required: ['selector'],
      },
    },
    {
      name: 'browser_scroll',
      description: 'Scroll the page to a specific (x, y) position.',
      inputSchema: {
        type: 'object',
        properties: {
          x: { type: 'number', description: 'Horizontal scroll position in pixels' },
          y: { type: 'number', description: 'Vertical scroll position in pixels' },
        },
        required: ['x', 'y'],
      },
    },
    {
      name: 'browser_wait_for',
      description: 'Wait for a CSS selector to appear on the page. Use after triggering async actions.',
      inputSchema: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector to wait for' },
          timeout: { type: 'number', description: 'Max wait time in milliseconds (default: 10000)' },
        },
        required: ['selector'],
      },
    },
    {
      name: 'browser_evaluate',
      description: 'Execute arbitrary JavaScript in the page context and return the result. Powerful for extracting custom data or checking runtime state.',
      inputSchema: {
        type: 'object',
        properties: {
          script: { type: 'string', description: 'JavaScript expression to evaluate (must return a serializable value)' },
        },
        required: ['script'],
      },
    },
    {
      name: 'browser_set_viewport',
      description: 'Resize the browser viewport. Use to test responsive design (e.g., 375x667 for mobile, 768x1024 for tablet, 1280x800 for desktop).',
      inputSchema: {
        type: 'object',
        properties: {
          width: { type: 'number', description: 'Viewport width in pixels' },
          height: { type: 'number', description: 'Viewport height in pixels' },
        },
        required: ['width', 'height'],
      },
    },
    {
      name: 'browser_check_contrast',
      description: 'Check WCAG color contrast ratios for elements matching a selector. Returns exact contrast ratio and WCAG AA/AAA pass/fail for each element.',
      inputSchema: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector of elements to check' },
        },
        required: ['selector'],
      },
    },
    {
      name: 'browser_check_all_contrast',
      description: 'Check WCAG color contrast for ALL text elements on the page (p, h1-h6, span, a, button, label, li, etc). Shows all failures.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'browser_check_accessibility',
      description: 'Scan the page for common accessibility issues: missing alt text, unlabeled inputs, buttons without names, missing lang attribute, links without text.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'browser_pick_element',
      description: 'Let the user visually pick an element by clicking it in the live browser window (highlights elements on hover). Returns a verified-unique CSS selector plus tag/id/class/text for the clicked element. Use this instead of guessing a selector when the user wants to point at something on the page (e.g. "this button", "that field") to avoid ambiguity with similar elements.',
      inputSchema: {
        type: 'object',
        properties: {
          timeout: { type: 'number', description: 'Max time to wait for a click, in milliseconds (default: 30000)' },
        },
      },
    },
    // Native desktop apps via agent-desktop (see src/tools/desktop.ts)
    ...desktopTools,
  ],
}))

// ─── Tool execution ──────────────────────────────────────────────────────────

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params

  if (desktopToolNames.has(name)) return handleDesktopTool(name, args)

  try {
    let result: string

    switch (name) {
      case 'browser_navigate':
        result = await navigate(args.url as string)
        break

      case 'browser_screenshot': {
        const b64 = await screenshot(args.selector as string | undefined)
        return {
          content: [
            { type: 'image', data: b64, mimeType: 'image/png' },
          ],
        }
      }

      case 'browser_get_dom':
        result = await getDOM()
        break

      case 'browser_get_accessibility_tree':
        result = await getAccessibilityTree()
        break

      case 'browser_query_elements':
        result = await queryElements(args.selector as string)
        break

      case 'browser_get_computed_styles':
        result = await getComputedStyles(args.selector as string)
        break

      case 'browser_get_computed_styles_all':
        result = await getComputedStylesAll(args.selector as string)
        break

      case 'browser_get_console_logs':
        result = getConsoleLogs(args.filterType as string | undefined)
        break

      case 'browser_get_network_errors':
        result = getNetworkErrors()
        break

      case 'browser_clear_logs':
        result = clearAllLogs()
        break

      case 'browser_click':
        result = await click(args.selector as string)
        break

      case 'browser_type':
        result = await typeText(
          args.selector as string,
          args.text as string,
          args.clear !== false
        )
        break

      case 'browser_hover':
        result = await hover(args.selector as string)
        break

      case 'browser_scroll':
        result = await scroll(args.x as number, args.y as number)
        break

      case 'browser_wait_for':
        result = await waitForSelector(args.selector as string, args.timeout as number | undefined)
        break

      case 'browser_evaluate':
        result = await evaluate(args.script as string)
        break

      case 'browser_set_viewport':
        result = await setViewport(args.width as number, args.height as number)
        break

      case 'browser_check_contrast':
        result = await checkContrast(args.selector as string)
        break

      case 'browser_check_all_contrast':
        result = await checkAllTextContrast()
        break

      case 'browser_check_accessibility':
        result = await getAccessibilityIssues()
        break

      case 'browser_pick_element':
        result = await pickElement(args.timeout as number | undefined)
        break

      default:
        throw new Error(`Unknown tool: ${name}`)
    }

    return {
      content: [{ type: 'text', text: result }],
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return {
      content: [{ type: 'text', text: `Error: ${message}` }],
      isError: true,
    }
  }
})

// ─── Start ───────────────────────────────────────────────────────────────────

const transport = new StdioServerTransport()
await server.connect(transport)

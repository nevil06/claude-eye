# Desktop automation (agent-desktop)

claude-eye's MCP server can operate **native desktop applications**, not just
web pages. It does this through [agent-desktop](https://github.com/vercel-labs/agent-desktop)
by Vercel Labs, which reads and drives each OS's accessibility tree:

| OS | Backend | Notes |
|---|---|---|
| Windows 10/11 | UI Automation | Must run in the signed-in user's interactive session (not a service, not WSL) |
| macOS 13+ | Accessibility API (AX) | Needs Accessibility permission; Screen Recording for screenshots |
| Linux | AT-SPI | Needs the target's desktop session and a reachable AT-SPI bus; X11 or Wayland |

The model sees the app as a compact list of controls with **refs**
(`@<snapshot_id>:e<N>`), acts on a ref, then verifies with an independent
read. Screenshots remain available as a fallback for visual questions.

## Architecture

```
 MCP client (Claude Code, Kiro, ...)  ← the model and its reasoning live here
        │  stdio, MCP tools/call
        ▼
 mcp-browser-server/src/index.ts       one server, one tool registry
   ├─ browser_*  → src/tools/*.ts → Playwright Chromium          (unchanged)
   └─ desktop_*  → src/tools/desktop.ts   tool schemas, result formatting,
                       │                  model instructions
                       ▼
                   src/desktop/provider.ts   DesktopAutomationProvider interface
                       │                     + AgentDesktopProvider: argv building,
                       │                     action serialization, snapshot registry
                       ├─ src/desktop/policy.ts  validation, headed gate, app allowlist,
                       │                         confirmation for destructive actions
                       ├─ src/desktop/render.ts  compact outline, unchanged detection
                       ▼
                   src/desktop/runner.ts     the ONLY place that spawns agent-desktop:
                                             binary resolution, no shell, timeout,
                                             cancellation, output cap, JSON envelope
                       ▼
                   agent-desktop native binary (CLI, JSON output)
                       ▼
                   UIA / AX / AT-SPI
```

### Why a CLI adapter and not agent-desktop's own MCP server

agent-desktop ships `agent-desktop mcp`, which exposes all 75 commands as tools.
This project already is an MCP server with its own tool registry, so adding a
second server would have meant two competing tool surfaces. The adapter instead adds:

- a curated set of 23 `desktop_*` tools (it leaves out sandboxes, notifications, held keys/mouse,
  clipboard, raw coordinates and batch);
- server-side safety policy (headed gate, app allowlist, confirmation for launch/close);
- a compact outline renderer that cuts the raw snapshot JSON by about 55–60%;
- one place for timeouts, cancellation and process cleanup.

Anyone who wants the full surface can still register `agent-desktop mcp`
separately (see [MCP configuration](#mcp-configuration)).

## Installation

Requirements: Node.js 18+, and an interactive desktop session on the target OS.

```bash
npm install -g agent-desktop
agent-desktop version   # {"data":{"os":"windows","target":"x86_64","version":"1.4.0"}}
agent-desktop status    # permissions + supported surfaces

cd mcp-browser-server
npm install
npm run build
```

The server finds the binary in this order:

1. `AGENT_DESKTOP_BIN`, an absolute path to the native binary.
2. Windows: `node_modules/agent-desktop/bin/agent-desktop-win32-<arch>.exe` under any
   PATH entry (this is where `npm install -g` puts it), or `agent-desktop.exe` on PATH.
   The npm `.cmd` shim is deliberately not used, because Node can only spawn it through a shell.
3. macOS/Linux: `agent-desktop` on PATH.

If npm printed *"runs through the Node launcher … adds about 125 ms per call"*, that
affects only the CLI typed in a terminal. This server calls the native exe directly.

### WSL and VMs

A process inside WSL **cannot** automate the Windows desktop through a Linux
binary. Run the server with Windows Node so it executes the Windows binary in
the user's session. For a Linux desktop inside a VM, run the server inside that
VM's graphical session, where `DBUS_SESSION_BUS_ADDRESS` reaches the AT-SPI bus.

### Permissions

| OS | What to grant | Check |
|---|---|---|
| Windows | Nothing to grant. To control an **elevated** app, the server must run at the same integrity level, because UIPI blocks input into higher-integrity processes. | `desktop_status` → `permissions.accessibility.state: granted` |
| macOS | System Settings → Privacy & Security → **Accessibility** for the app that launches the server (your terminal or IDE). Add **Screen Recording** for `desktop_screenshot`. | `agent-desktop permissions` |
| Linux | Accessibility enabled in the desktop (`gsettings set org.gnome.desktop.interface toolkit-accessibility true` on GNOME). Wayland screenshot capture asks for consent. | `agent-desktop status` |

The server never changes OS permissions or elevates privileges on its own.

## MCP configuration

The desktop tools are part of the existing server, so the existing registration is
all you need. Optional environment variables control the safety policy:

```json
{
  "mcpServers": {
    "browser": {
      "command": "node",
      "args": ["/absolute/path/to/mcp-browser-server/dist/index.js"],
      "env": {
        "CLAUDE_EYE_DESKTOP_ALLOWED_APPS": "notepad.exe,calc.exe",
        "CLAUDE_EYE_DESKTOP_ALLOW_HEADED": "0"
      }
    }
  }
}
```

| Variable | Default | Effect |
|---|---|---|
| `CLAUDE_EYE_DESKTOP_ALLOWED_APPS` | unset (all apps) | Comma-separated app names. When set, observation of and actions on any other app are refused, `desktop_list_*` hides other apps, refs from snapshots not taken through this server are refused, and whole-screen screenshots are disabled. |
| `CLAUDE_EYE_DESKTOP_ALLOW_HEADED` | `0` | `1` lets the model pass `headed: true` for physical or foreground input. Even then, the model is instructed to use it only when the user explicitly asked for visible interaction. |
| `AGENT_DESKTOP_BIN` | auto | Absolute path to the agent-desktop binary. |
| `CLAUDE_EYE_DEBUG` | `0` | `1` logs each agent-desktop command name, exit code, duration and output size to stderr, never arguments or output. |

To use agent-desktop's own full MCP server alongside this one instead:

```json
{ "mcpServers": { "agent-desktop": { "command": "agent-desktop", "args": ["mcp"] } } }
```

On Windows, put the absolute path to the `.exe` in `command`. That server has none of
the policy above.

## Tools

| Tool | Purpose |
|---|---|
| `desktop_status` | Version, binary, platform, permissions, surfaces, policy, and usage counters for this session |
| `desktop_list_apps` / `desktop_list_windows` | Discover targets (`app` name, `windowId`) |
| `desktop_snapshot` | Compact outline of a window's accessibility tree (`interactiveOnly`, `skeleton`, `root`, `surface`, `format: json`) |
| `desktop_find` | Locate elements by role, name, text, value or nativeId without reading the whole tree |
| `desktop_get` / `desktop_is` | Read one property or state |
| `desktop_click` | Semantic activate; `waitFor: "role:text"` returns the post-action snapshot |
| `desktop_set_value` | Replace a field's value (the headless text route); `sensitive: true` sends it via stdin |
| `desktop_type` | Insert at the caret (headed-only on Windows) |
| `desktop_clear`, `desktop_set_checked`, `desktop_select`, `desktop_set_expanded`, `desktop_scroll`, `desktop_scroll_to` | Other semantic actions |
| `desktop_press` | Key combos; agent-desktop's dangerous-shortcut guard stays on |
| `desktop_wait` | Wait for text, element, window, event or surface (no fixed sleeps) |
| `desktop_screenshot` | PNG of a window or display; the visual fallback |
| `desktop_list_surfaces`, `desktop_focus_window` | Menus, popovers, dialogs; bring a window forward |
| `desktop_launch` / `desktop_close_app` | Need `confirm: true`. Force-close also needs `confirmUnsavedWorkLoss: true` |

## Example: observe → act → verify

What a model does with the fixture in `test-desktop/` (output format from real test runs, abridged):

```
desktop_list_windows {}
- w-5180134 "Claude Eye Fixture 1ee94c" app=powershell.exe pid=… focused

desktop_snapshot { "windowId": "w-5180134" }
snapshot s2a04og7xbs2yp app="powershell.exe" window="Claude Eye Fixture 1ee94c" (w-5180134) refs=8 complete=true
- window "Claude Eye Fixture 1ee94c"
  - textfield "Name" [@s2a04og7xbs2yp:e1] {focused} actions=SetValue #nameBox
  - checkbox "Shout" [@s2a04og7xbs2yp:e2] actions=Click,Toggle #agreeBox
  - button "Greet" [@s2a04og7xbs2yp:e3] actions=Click #greetButton
  …

desktop_set_value { "ref": "@s2a04og7xbs2yp:e1", "value": "Ada" }
set-value @s2a04og7xbs2yp:e1: delivery=delivered_verified, retry=unsafe
post_state: {"enabled":true,"offscreen":false,"role":"textfield","states":["focused"],"value":"Ada"}

desktop_click { "ref": "@s2a04og7xbs2yp:e3" }
click @s2a04og7xbs2yp:e3: delivery=delivered_unverified, effect=not_observed, retry=unsafe
Unverified: confirm the intended outcome with desktop_wait or desktop_find before reporting success.

desktop_find { "windowId": "w-5180134", "role": "statictext", "text": "Hello, Ada!" }
- statictext "Hello, Ada!" [no ref: not interactive] in window:Claude Eye Fixture 1ee94c
```

The click alone said `not_observed`. Only the `find` proved that the greeting appeared.

### Error recovery the model is told to follow

| Code | What happened | Next step |
|---|---|---|
| `STALE_REF` | The element behind the ref is gone or changed | Observe again and re-identify the element |
| `SNAPSHOT_NOT_FOUND` | The ref was invented or comes from another session | Take a snapshot and use a ref from it |
| `AMBIGUOUS_TARGET` | Identical twin controls | Pick a uniquely identifiable control |
| `POLICY_DENIED` | The step needs headed mode, or server policy refused it | Stop and tell the user. Never retry headed on its own |
| `PERM_DENIED` | OS permission, UIPI or a non-interactive session | Tell the user the fix |
| `CONFIRMATION_REQUIRED` | Launch or close without consent | Ask the user |
| `TIMEOUT` | The adapter killed a command that ran too long | The outcome is unknown, so observe before any retry |

An action is retried only when its disposition is `retry: safe` with
`delivery: not_delivered`. Every other failure means "read live state first".

## Measured performance (Windows 11, agent-desktop 1.4.0, median of 10 runs)

Latency is measured. Token figures are estimates: text ≈ chars/4, and images ≈
w×h/750 after downscaling to a 1568 px long edge.

**Small WinForms fixture** (608×349 window):

| Observation | Latency | Size | ≈ tokens |
|---|---|---|---|
| snapshot, interactive, outline | 158 ms | 793 chars | 198 |
| snapshot, interactive, raw JSON | 145 ms | 2,007 chars | 502 |
| find role=button | 139 ms | 427 chars | 107 |
| screenshot | 300 ms | 20.8 KB base64 | 283 |

**Chrome window with many tabs** (1920×1008, median of 5):

| Observation | Latency | Size | ≈ tokens |
|---|---|---|---|
| snapshot, interactive, outline | 357 ms | 11,063 chars | 2,766 |
| snapshot, interactive, raw JSON | 347 ms | 24,599 chars | 6,150 |
| snapshot, skeleton, outline | 353 ms | 11,375 chars | 2,844 |
| find role=button limit=5 | 344 ms | 910 chars | 228 |
| screenshot | 322 ms | 318 KB base64 | 1,721 |

What the numbers mean:

- The outline renderer cuts snapshot size by 55–60% compared with raw JSON.
- On a small window, a snapshot costs about the same as a screenshot. Its advantage is that it
  yields actionable refs and machine-checkable state.
- **On a big app, a whole-window snapshot can cost more than a screenshot.** Chrome's own tab
  strip and toolbars hold about 70 interactive buttons, and skeleton mode did not shrink that. `desktop_find`
  (~230 tokens) or a `root` drill is the cheap route, and the model instructions say so.
- `maxDepth` did not visibly limit output when combined with `--compact` in agent-desktop 1.4.0.
- An identical repeat snapshot returns `UNCHANGED` (≈55 tokens) instead of resending the tree.
- The fixture task (fill name, tick box, click, verify) costs about 515 tokens accessibility-first,
  versus about 1,130 tokens for a screenshot at every step. The screenshot approach would also need
  coordinate clicks, which require headed mode.
- There was no previous desktop implementation in this repo to compare against. The baseline
  above is the screenshot-driven alternative, measured on the same machine.

Run `npm run bench:desktop` to reproduce. `BENCH_APP=<app> npm run bench:desktop` also
measures an open app; it prints sizes only, never content.

## Testing

```bash
cd mcp-browser-server
npm run build

# Desktop: launches test-desktop/fixture.ps1 (Windows), drives it through the MCP server
npm run test:desktop          # 55 checks: install/status, discovery, snapshot, interaction,
                              # screenshot, errors, policy/allowlist, stale-ref recovery

# Browser regression (existing suite)
npm run serve:test-page &     # serves ../test-page on :7777
npm run test:browser
```

The fixture is a harmless WinForms window (a text box, a checkbox, a button and a label).
It touches no files and no network. On macOS and Linux, `test-desktop.mjs` exits early:
check `desktop_status` / `desktop_list_windows` by hand with a harmless app such as TextEdit
or gedit.

## Security model

- **No shell.** The binary is spawned with an argument array. Options are always
  `--flag=value` and free text follows `--`, so a value starting with `-` can't become a flag.
  Shell metacharacters are inert (tested).
- **Validation** of refs, window ids, enums, lengths and control characters happens before anything runs.
- **Headless by default.** Physical input needs both the operator switch and a per-call `headed: true`.
- **Consent.** `desktop_launch` and `desktop_close_app` need `confirm: true`.
  Force-closing also needs `confirmUnsavedWorkLoss: true`. Tool annotations mark close as destructive.
- **Secrets.** Environment variables whose names look like credentials are stripped from the child
  process (and so from apps it launches). `sensitive: true` sends field values over stdin, so they
  stay out of process arguments and results.
- **Privacy.** Snapshots and screenshots go only to the MCP client that asked for them. Nothing is
  written to disk or uploaded, and debug logs never include arguments or output. Clipboard tools
  are deliberately not exposed.
- **Resource limits.** Every command has a timeout and an output cap, and is killed on timeout or
  cancellation. Actions are serialized so concurrent tool calls can't interleave edits.

## Known limitations

- On Windows, `type`, `focus`, `right-click`, an expand that opens a popup, and physical mouse input
  need headed mode. Use `desktop_set_value` for text.
- Headless `desktop_press` reaches an app only while it owns the foreground window.
- UIPI: an unelevated server can observe elevated apps but cannot send them input.
- Custom-drawn, canvas, and some game or GPU UIs expose little or nothing to accessibility. Use
  `desktop_screenshot`. A thin tree does not prove that a window is empty.
- Electron and Chromium trees can be sparse while accessibility settles. Raise `timeoutMs` on the snapshot.
- Refs belong to the snapshot that produced them. The adapter does not use `--session`, so refs
  are shared by every agent-desktop caller of the same user.
- `desktop_type` and `desktop_set_value` with `sensitive: true` omit the value from the result, so read
  it back with `desktop_get` if you need to check it.
- Verified end to end on Windows 11 x64 only. The macOS and Linux paths follow agent-desktop's
  documented behaviour but were not run here.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `NOT_INSTALLED` | `npm install -g agent-desktop`, or set `AGENT_DESKTOP_BIN` |
| `PERM_DENIED: UI Automation access is denied` | The server runs in a service or non-interactive session. Start the MCP client from the signed-in desktop |
| `PERM_DENIED` on input to an admin app | UIPI. Run the MCP client elevated only if you accept that |
| macOS `PERM_DENIED` | Grant Accessibility (and Screen Recording) to the terminal or IDE, then restart it |
| Linux empty trees | Enable toolkit accessibility, and check that `DBUS_SESSION_BUS_ADDRESS` is set in the server's environment |
| `APP_NOT_FOUND` | Use the exact name from `desktop_list_apps` (on Windows, the exe name such as `notepad.exe`) |
| `state_root_privacy.ok: false` in status | Follow the fix that `agent-desktop status` reports, or point `AGENT_DESKTOP_HOME` at a new folder under your profile |
| Slow first call | The first UIA call warms up. Later calls take ~100–200 ms |

## Extending the adapter

1. Check the real syntax and output: `agent-desktop <command> --help`, then run it once and read the JSON.
2. Add a typed method to `DesktopAutomationProvider` and `AgentDesktopProvider`
   (`src/desktop/provider.ts`):
   - validate every input with `policy.ts`;
   - build argv as `--flag=value`, with positionals after `--`;
   - pass refs through `checkRef` so the allowlist applies;
   - wrap mutating commands in `serialize()`.
3. Add the tool schema, MCP annotations and a dispatch case in `src/tools/desktop.ts`. Format results
   compactly, and never claim success from delivery alone.
4. Add checks to `test-desktop.mjs` against the fixture (or extend `fixture.ps1`).
5. To target another backend, implement `DesktopAutomationProvider` in a new class and swap the
   instance in `src/tools/desktop.ts`. Nothing else spawns processes.

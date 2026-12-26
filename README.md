# Usage Bar for Claude

<img src="icons/icon128.png" width="64" alt="">

An unofficial Chrome/Edge extension that shows a status bar above the claude.ai chat box: 5-hour and weekly usage, an estimated context size, a prompt cache countdown and the message count. Everything stays in your browser; it only sends GET requests to claude.ai.

Not affiliated with or endorsed by Anthropic. "Claude" is a trademark of Anthropic.

![The bar and its breakdown popover, with sample data](docs/screenshot.png)

On the Free plan, claude.ai does not report usage limits here, so 5h and 7d show `N/A`.

## Install in Chrome or Edge
1. Clone or download this repository to a folder you will keep.
2. Open `chrome://extensions` (Edge: `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and pick the `usage-bar-for-claude` folder.
4. Reload any open claude.ai tab.

## Install in Claude-WebExtension-Launcher
Copy the `usage-bar-for-claude` folder into the launcher's **`web-extensions`** folder, so that `web-extensions/usage-bar-for-claude/manifest.json` exists, then quit and restart Claude.

| OS | `web-extensions` Folder |
|---|---|
| Windows | `C:\Program Files\WindowsApps\ClaudeWebExtLauncher\web-extensions` (Needs Administrator Rights) |
| macOS | `~/Library/Application Support/Claude WebExtension Launcher/web-extensions` |
| Linux | `~/.local/share/claude-webext-launcher/web-extensions` (Or Under `$XDG_DATA_HOME`) |

Claude Desktop has no `chrome.cookies` or `chrome.alarms`. There the page supplies the `lastActiveOrg` value and a 60-second tick in the page replaces the alarm.

## What the numbers mean
- **Usage** comes from `/api/organizations/{org}/usage`. A limit the server does not report shows `N/A` (Free plan). With no limits at all it checks every 15 minutes.
- **Polling** is at most once a minute; the refresh button allows once per 10 seconds. Errors back off up to 30 minutes, and `⚠ stale` marks old data.
- **Context** is about 4 characters per token over the active branch. It leaves out the system prompt and project knowledge. Images and PDFs without text are rough guesses (PDF: 2,000 tokens a page). In chats that run code with large files, files may be counted although Claude only reads parts of them.
- **Cache** is a local timer from the last finished reply. It is not read from the server.
- **Pace** says "ahead" when % used exceeds % of the window elapsed by more than 5 points.

## If something stops working
claude.ai's endpoints and page markup are undocumented and change. No bar: the composer selectors are in `mount()` in `content.js`. Cache timer never starts: see the two detectors above it. Numbers missing: see `parseUsage()` and `countChat()` in `background.js`.
# ZeroScript Free - AI Roblox Studio Agent (ChatGPT, DeepSeek, Gemini, Kimi, GLM, Qwen, Arena, Meta AI)

Control Roblox Studio with AI, for free. ZeroScript turns a normal AI chat (ChatGPT, DeepSeek, Google Gemini, Kimi, GLM, Qwen, Arena, or Meta AI) into an agent that builds and scripts your Roblox game for you: just describe what you want, and it reads/edits scripts, runs Luau, inspects the game tree, and generates assets directly in Roblox Studio. No API key, no terminal, no coding required.

It's a Chrome/Edge browser extension plus a small local bridge that connects the chat to Roblox Studio through the official MCP server. **DeepSeek is the recommended provider.** ChatGPT, Gemini, Kimi, GLM, Qwen, Arena and Meta AI also work. On ChatGPT, screenshots and image input are disabled on purpose (its free tier caps files/images on a separate quota from messages, so vision would only work part of the day); ChatGPT also summarises its own context in long sessions, so ZeroScript re-states its operating instructions periodically (shown as a "Reminder" chip) to stop it forgetting it can run commands. Gemini and Kimi can be less stable: Gemini tends to stop using the Roblox tools in long sessions, and Kimi sometimes reaches for its own native tools instead of the Roblox commands. On Arena, keep the mode dropdown on **Direct** (ZeroScript only supports Direct mode).

## Setup

**Load the extension manually (Edge or Chrome):**
1. Go to `edge://extensions` (Edge) or `chrome://extensions` (Chrome)
2. Enable **Developer mode** (top right toggle)
3. Click **Load unpacked**
4. Select the `zeroscript-extension` folder
5. The extension is now active

**Then set up the Bridge:**
1. **Download the Bridge** from the [GitHub releases page](https://github.com/sebattfg/ZeroScript-Free)
2. **Open Roblox Studio** and load a Place
3. **Enable the MCP server in Roblox Studio** (first time only): click **Assistant AI** in the top bar, then **...** > **Manage MCP Servers** > **Enable Studio as MCP Server**
4. **Run the Bridge** - double-click `start.bat` (Windows) or `MacOS_Start.command` (macOS); a small window opens, the Bridge is running. On macOS, the first launch shows a Gatekeeper warning (normal for any downloaded script): click **Done**, then **System Settings > Privacy & Security**, scroll down, and click **Open Anyway**.
5. **Go to https://chat.deepseek.com** (recommended), https://chatgpt.com, https://gemini.google.com, https://www.kimi.ai, https://chat.z.ai, https://chat.qwen.ai, https://arena.ai, or https://www.meta.ai, open a new chat (only works on these exact addresses; on Arena use Direct mode)
6. Click **Start session** in the ZeroScript panel
7. Type what you want to build

📺 [Watch the setup tutorial](https://youtu.be/kPKiZLZ9_Ps)

## Architecture (for contributors)

The extension is split between a provider-agnostic core and per-AI-site providers:

```
core/config.js        system prompt, feedback strings, tool categories (global ZS)
core/parser.js        ZeroScript command parsing - pure string logic   (global ZSParse)
core/main.js          agentic loop, UI, camouflage, session state      (uses ZSProvider)
providers/deepseek.js everything DeepSeek-specific: DOM selectors, generation
                      detection, send mechanics, composer modes…       (global ZSProvider)
providers/gemini.js   same interface for Google Gemini (Angular DOM, Quill
                      composer, code-block masking)                    (global ZSProvider)
providers/kimi.js     same interface for Kimi / Moonshot AI (Vue DOM, Lexical
                      composer, segment-code masking)                  (global ZSProvider)
providers/glm.js      same interface for GLM / Z.ai (Svelte DOM, code-block
                      wrapper masking)                                 (global ZSProvider)
providers/qwen.js     same interface for Qwen / chat.qwen.ai (Vue DOM, network-tap
                      SSE stream, Monaco disposal guard)               (global ZSProvider)
providers/qwen-net.js MAIN-world fetch tap for Qwen SSE stream        (injected by manifest)
providers/chatgpt.js  same interface for ChatGPT / chatgpt.com (React DOM,
                      ProseMirror composer, CodeMirror reply reading) (global ZSProvider)
providers/chatgpt-cm.js MAIN-world CodeMirror tap: republishes each code block's
                      TRUE document (the rendered DOM truncates long
                      lines)                                          (injected by manifest)
providers/arena.js    same interface for Arena / arena.ai (React DOM, multi-model
                      playground, A/B-comparison auto-commit, Direct-mode gate) (global ZSProvider)
providers/meta.js     same interface for Meta AI / meta.ai (React DOM, textarea
                      composer, JSON-viewer + code-collapse masking)   (global ZSProvider)
background.js         WebSocket to the local bridge (provider-agnostic)
```

`core/main.js` never touches the host site's DOM directly - it only calls the
`ZSProvider` interface. To integrate another AI site: write a new
`providers/<site>.js` exporting the same interface, then add its URL pattern to
`manifest.json` (`content_scripts` + `host_permissions`) and to
`PROVIDER_URLS` in `background.js`. No core change required.

Smoke tests (plain Node, no dependencies - run them from this directory):

- `node test-parser.js` - the command parser (`core/parser.js`).
- `node test-chatgpt.js` - ChatGPT reply reading (`providers/chatgpt.js`),
  driven against a stub DOM: CodeMirror line joining, the `data-zs-cm`
  MAIN-world tap that long code blocks depend on, and subtree exclusion.

Both print `PASS`/`FAIL` per case and exit non-zero on failure.

## Diagnostics (for developers)

`npm test` runs nine Node suites with no browser and no build step:

| Suite | What it guards |
|---|---|
| `test-parser.js` | Command parser: END_M matching, tool-call extraction, open/closed blocks, fence handling |
| `test-chatgpt.js` | ChatGPT tile adapter: code-mirror line accounting, excludeSel skipping, cm-drift probe, selectAll guard |
| `test-config.js` | config.js: toolCategory classification, garbage-option prompt building, feedback strings |
| `test-manifest.js` | manifest.json hosts vs PROVIDER_URLS, declared files exist |
| `test-meters.js` | Every provider's length-only `textLengthWithout()` matches its string builder, char-for-char |
| `test-cm-drift.js` | chatgpt-cm drift self-diagnostic sets `data-zs-cm-drift` exactly once |
| `test-main-logic.js` | core/main.js decision core: bareKey/knownTool prefix matching, positional vs provider-keyed turn keys, conversation-scoped halt/execute memories, 12-char prefix guard |
| `test-docs.js` | Version/doc consistency: bridge BRIDGE_VERSION ↔ manifest ↔ README lead ↔ CHANGELOG; npm test chain matches the suite files on disk; this table and CODE_REVIEW.html naming every suite |
| `test-redesign.js` | 2026-redesign selector hardening against a stub DOM: Gemini NEON build (section turns, copy-host reply, Lexical composer) AND legacy build (no regression), Arena fallbacks ([role=log] list, .prose-children/deep-text turn enumeration, contenteditable composer, data-role=user classification, conservative zero-turns when nothing resolves) |

Open the bar's DevTools console and watch for these one-shot lines (3.5s after load):

| Line | Meaning |
|---|---|
| `[zs-diag] gemini.probe …` | Which Gemini build is live (`legacy`/`neon`), which composer/turn/send candidates resolved |
| `[zs-diag] arena.probe …` | Which Arena candidates resolved (list role, editor kind, send/stop found, `proseKids`) |
| `[zs-diag] chatgpt.probe …` / `deepseek.probe` / `glm.probe` / `kimi.probe` / `meta.probe` / `qwen.probe` | Composer resolved? Turn count? (one-shot, 3.5s after load) |
| `[zs] …-drift` warning | The composer was unresolvable — the site was redesigned; `document.documentElement.dataset.zs<Site>Drift` is set (plus the pre-existing `zsCmDrift` for ChatGPT tiles) |

While the agent is working, the composer shows nothing of the injected prompt:
the `.zs-typing` mask renders the text transparent and caps its height. There is
no full-composer overlay (removed in 1.5.8) — the composer stays visible and the
bar shows the agent's status; `setInputLock` blocks typing into it.

A missing composer on a fresh redesign means selectors need updating — that one
line is all we need from you. (These probes never fire on a normal page and
never repeat.)

## Support

☕ [Ko-fi](https://ko-fi.com/sebattfg) - Robux tip passes available in the extension panel

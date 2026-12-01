// SPDX-License-Identifier: GPL-3.0-or-later
// providers/gemini.js - the Google Gemini (gemini.google.com) provider.
// Exports the same ZSProvider interface as providers/deepseek.js; the core
// (core/main.js) is provider-agnostic. To DISABLE Gemini support, simply remove
// this file from manifest.json (and its URL from background.js PROVIDER_URLS).
//
// Gemini DOM notes (validated live, 2026-06; dual-build as of 2026-12):
//  - LEGACY build (still live for accounts Google hasn't migrated):
//    Angular app with SEMANTIC custom elements - one exchange =
//    <div.conversation-container> holding a <user-query> AND a
//    <model-response>. The reply markdown lives in <message-content>;
//    thinking-model reasoning lives in <model-thoughts>.
//  - NEON build (2026 redesign; reported live 2026-11-25 by voyager-crew/
//    voyager#1113): atomic-CSS markup with stable test hooks - turns are
//    <section data-test-id="user-query"> / <section data-test-id=
//    "model-response" data-turn-status>; the composer is a LEXICAL
//    <div role="textbox" data-test-id="prompt-input" data-lexical-editor=
//    "true"> inside <form> inside <div data-chat-composer-dock> inside
//    <div data-chat-container>. Turns/composer are selected via comma-grouped
//    candidates (both builds at once); the reply body reads
//    <message-content> | [data-inline-copy-host] | [data-highlight-to-ask-host].
//  - Injection stays select-all + document.execCommand("insertText") chunked
//    by line (validated live on Quill; Lexical handles the same beforeinput
//    path in Chrome). A Trusted-Types CSP guard is moot on Lexical.
//  - The primary action button (inside the input area) is a mat-icon fonticon
//    on LEGACY ("arrow_upward" = send, "stop" = generating, "mic" = idle).
//    aria-labels are localized; fonticon names are NOT. On NEON the button is
//    test-id/aria-label based - hence the label/data-testid fallbacks and the
//    one-shot init() probe (diag "gemini.probe") that reports which build is
//    live, which candidates resolved and whether the composer was found;
//    <html data-zs-gemini-drift> is stamped when it is not.
//  - No truncation "Continue" button; no per-turn "stopped" marker we can
//    rely on → findContinueBtn/turnHalted return null/false.
// eslint-disable-next-line no-unused-vars
const ZSProvider = (() => {
  "use strict";
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let diag = () => {}; // injected by core via init()

  // Two builds coexist during Google's staggered rollout:
  //  LEGACY (pre-2026-08): Angular + <user-query>/<model-response> custom tags,
  //    Quill .ql-editor, <input-area-v2>, mat-icon fonticons.
  //  NEON (2026 redesign, "Neon" model menu; confirmed live 2026-11-25, see
  //    voyager-crew/voyager#1113): atomic-CSS markup with stable test-id hooks:
  //    turns are <section data-test-id="user-query"> / <section data-test-id=
  //    "model-response" data-turn-status>, the composer is a Lexical
  //    <div role="textbox" data-test-id="prompt-input" data-lexical-editor=
  //    "true"> inside a <form> inside <div data-chat-composer-dock> inside
  //    <div data-chat-container>.
  // Turn counting uses comma-grouped selectors so BOTH builds work unchanged.
  const S = {
    userItem: 'user-query, section[data-test-id="user-query"]',
    assistantItem: 'model-response, section[data-test-id="model-response"]',
    anyItem: 'user-query, model-response, section[data-test-id="user-query"], section[data-test-id="model-response"]',
    reply: "message-content",
    replyCandidates: [
      "message-content",
      "[data-inline-copy-host]",
      "[data-highlight-to-ask-host]",
    ],
    thinking: "model-thoughts",
    editor: ".ql-editor[contenteditable='true']",
    inputArea: "input-area-v2",
    codeWrap: "code-block, pre",
    errorSurfaces: 'mat-snack-bar-container,[role="alert"],[class*="error-message"]',
    // Selector CANDIDATES for the 2026 redesign (chat bar pill + consolidated
    // "+" menu, announced May/Aug 2026): try the legacy selector first, then
    // plausible successors and generic fallbacks. First match wins, so behaviour
    // is identical for users still on the legacy build. UNVERIFIED against the
    // live new DOM - the init() probe below logs exactly which one resolves.
    editorCandidates: [
      '[data-test-id="prompt-input"][role="textbox"]',
      '[data-lexical-editor="true"][role="textbox"]',
      ".ql-editor[contenteditable='true']",
      ".ql-editor[contenteditable]",
      "rich-textarea .ql-editor",
      "rich-textarea [contenteditable='true']",
      "[contenteditable='true'][role='textbox']",
      ".ql-editor",
    ],
    inputAreaCandidates: [
      "[data-chat-composer-dock]",
      "[data-chat-container] form",
      "form:has([data-lexical-editor='true'])",
      "form:has([contenteditable='true'])",
      "input-area-v2",
      "rich-textarea",
      "input-area-container",
      "[class*='input-area']",
      "[class*='composer']",
    ],
    sendIconCandidates: ["arrow_upward", "send", "arrow_upward_alt", "arrow_up", "send_arrow"],
    stopIconCandidates: ["stop", "stop_circle", "square"],
    sendLabelRe: /send|envoyer|submit/i,
    stopLabelRe: /stop|arr[êe]ter|interrompre/i,
  };
  // First element matching any candidate selector, null when none matches.
  const firstEl = (sels) => {
    for (const sel of sels) {
      try {
        const el = document.querySelector(sel);
        if (el) return el;
      } catch {} // :has() unsupported on very old engines - skip, never throw
    }
    return null;
  };
  // The composer box, resolved through the candidate list (legacy tag names
  // first, generic containers last). EVERY site-side lookup of the input area
  // goes through this now - the redesign renamed the tags.
  const inputAreaEl = () => firstEl(S.inputAreaCandidates);
  // First match WITHIN a root, or null. Used for reply-body candidates, which
  // must not match outside the current turn.
  const firstIn = (root, sels) => {
    if (!root) return null;
    for (const sel of sels) {
      try { const el = root.querySelector(sel); if (el) return el; } catch {}
    }
    return null;
  };
  // The markdown body of a turn: legacy <message-content>, else the reply's
  // copy host / highlight host (Neon), else the turn element itself (better a
  // superset than nothing - text nodes are what the meter/parser consume).
  const replyEl = (item) => (item ? firstIn(item, S.replyCandidates) || item : null);

  const RE = {
    contextLimit: new RegExp(
      [
        "conversation.{0,20}(too long|trop long)",
        "context.{0,20}(limit|exceeded|d\\u00e9pass\\u00e9)",
        "limite.{0,20}(de contexte|atteinte)",
        "please.{0,30}start.{0,20}new.{0,20}(chat|conversation)",
        "(token|context).{0,10}limit",
        "maximum.{0,20}context",
      ].join("|"),
      "i"
    ),
    tooLong: /conversation .{0,20}(too long|getting too long|trop longue)/i,
    busy: /something went wrong|une erreur s.est produite|try again later|réessayer plus tard|temporarily unavailable/i,
  };

  // Gemini streams continuously with a hard stop-icon signal for the WHOLE
  // generation (including thinking), so idle windows can be much tighter than
  // DeepSeek's. Thinking models still get generous reasoning windows.
  const timings = {
    GEN_IDLE_MS: 1500,
    REASON_IDLE_MS: 12000,
    WARMUP_MS: 45000,
    REASON_NOREPLY_MS: 90000,
    STABLE_MS: 9000,
    RESPONSE_TIMEOUT_MS: 300000,
  };

  // ── Turn classification ───────────────────────────────────────────────────
  const isUserItem = (item) => !!item && item.tagName === "USER-QUERY";
  const isAssistantItem = (item) => !!item && item.tagName === "MODEL-RESPONSE";

  // Gemini prefixes every turn's textContent with a screen-reader label
  // ("Vous avez dit" / "Gemini a dit", inside .cdk-visually-hidden). That
  // prefix broke the core's anchored matching (e.g. /^Output of '/), so ALL
  // text extraction walks the tree and skips those (and any excluded) subtrees.
  const SR_HIDDEN = ".cdk-visually-hidden, [class*='screen-reader']";
  function textWithout(root, excludeSel) {
    if (!root) return "";
    const skip = SR_HIDDEN + (excludeSel ? ", " + excludeSel : "");
    let t = "";
    const walk = (n) => {
      if (n.nodeType === 3) { t += n.nodeValue; return; }
      if (n.nodeType !== 1) return;
      if (n.matches && n.matches(skip)) return;
      for (const c of n.childNodes) walk(c);
    };
    walk(root);
    return t;
  }

  // Non-thinking reply text only (tool blocks drafted inside the model's
  // reasoning must never be detected or executed).
  function itemText(item) {
    if (!item) return "";
    if (isAssistantItem(item)) {
      const md = replyEl(item);
      return md && !md.closest(S.thinking) ? textWithout(md) : "";
    }
    return textWithout(item);
  }

  function classifyText(item, excludeSel) {
    if (isAssistantItem(item)) {
      const md = replyEl(item);
      if (!md || (excludeSel && md.closest(excludeSel))) return "";
      return textWithout(md, excludeSel);
    }
    return textWithout(item, excludeSel);
  }

  // ── DOM primitives ────────────────────────────────────────────────────────
  const allItems = () => [...document.querySelectorAll(S.anyItem)];
  const assistantItems = () => [...document.querySelectorAll(S.assistantItem)];
  const assistantCount = () => assistantItems().length;
  const userCount = () => document.querySelectorAll(S.userItem).length;
  // Scope to the SITE's composer only: skip ZeroScript's own injected UI (the
  // settings textarea #zs-set-text in #zs-root). On login/OAuth pages with no
  // site editor this returns null, keeping the "not on a chat page" guard in
  // the send hooks intact (otherwise our own textarea would defeat it and the
  // hooks could swallow the site's login button).
  const getEditor = () => {
    for (const sel of S.editorCandidates) {
      for (const e of document.querySelectorAll(sel)) {
        if (!e.closest("#zs-root")) return e;
      }
    }
    return null;
  };
  const editorText = () => {
    const e = getEditor();
    return e ? e.textContent || "" : "";
  };

  const lastAssistant = () => {
    const it = assistantItems();
    return it.length ? it[it.length - 1] : null;
  };

  const chatIsEmpty = () => allItems().length === 0;
  // A genuinely fresh chat: no turns rendered yet, with the composer mounted.
  // NOTE: we intentionally do NOT also require the bare "/app" route anymore -
  // Gemini's own "New chat" button clears the turn list WITHOUT resetting the
  // address bar (it keeps the PREVIOUS conversation's /app/<id> until the first
  // message is actually sent, validated live 2026-07). Gating on the URL left
  // isFreshChat() - and, transitively, conversationKey() below - still seeing
  // the OLD conversation id on a chat that was visually empty, so the
  // ZeroScript bar stuck on "Agent active" with no way to start a new session.
  const isFreshChat = () => chatIsEmpty() && !!getEditor();

  // The composer box the Start gate hides as one unit.
  const composerFrame = () => inputAreaEl();

  // Where the core mounts its in-flow status bar. The <input-area-v2> composer
  // sits inside a flex-COLUMN <fieldset.input-area-container>, so inserting the
  // bar right before the composer makes it span the full input width and push
  // the composer down (validated live). Returns {parent, before}.
  function barMount() {
    const ia = composerFrame();
    if (!ia) return null;
    // The in-flow mount is validated for the LEGACY build only (composer inside a
    // flex-column fieldset). On the 2026 "Neon" rebuild the composer dock's
    // layout is unknown (and the dock may be position:fixed against the page
    // bottom); inserting a node into that tree is unvalidated and could blow up
    // the layout. Returning null makes the core fall back to the floating/
    // anchored bar, which is built to adapt to exactly this situation.
    if (!ia.closest || !ia.closest("input-area-v2")) return null;
    const col = ia.parentElement; // fieldset.input-area-container (flex column)
    if (!col) return null;
    return { parent: col, before: ia };
  }

  // ── Input lock ────────────────────────────────────────────────────────────
  // Quill is a contenteditable: flipping contenteditable=false would also block
  // our own execCommand injection, so typeAndSend temporarily re-enables it.
  let _locked = false;
  function setInputLock(on) {
    _locked = on;
    const ed = getEditor();
    if (!ed) return;
    ed.setAttribute("contenteditable", on ? "false" : "true");
    const ph = ed.closest("rich-textarea") || ed;
    if (on) ph.setAttribute("data-zs-locked", "1");
    else ph.removeAttribute("data-zs-locked");
  }

  // ── Action button (send / stop / mic) ─────────────────────────────────────
  const iconName = (el) => {
    const i = el && el.querySelector("mat-icon");
    return i ? (i.getAttribute("fonticon") || i.getAttribute("data-mat-icon-name") || (i.textContent || "").trim()) : "";
  };
  function actionButtons() {
    const box = inputAreaEl();
    return box ? [...box.querySelectorAll("button")].filter((b) => b.offsetParent !== null) : [];
  }
  const findButtonByIcon = (names) => {
    const list = Array.isArray(names) ? names : [names];
    return actionButtons().find((b) => list.includes(iconName(b))) || null;
  };
  // Label fallback for a genuinely renamed build: match visible composer
  // buttons by aria-label/title (EN+FR) when no known fonticon shows up. Only
  // consulted when the fonticon path finds nothing, so it can never shadow a
  // legacy match.
  const findButtonByLabel = (re) =>
    actionButtons().find((b) =>
      re.test(b.getAttribute("aria-label") || "") ||
      re.test(b.getAttribute("title") || "") ||
      re.test(b.getAttribute("data-testid") || "") ||
      re.test(b.getAttribute("data-test-id") || "")
    ) || null;
  const sendButton = () => findButtonByIcon(S.sendIconCandidates) || findButtonByLabel(S.sendLabelRe);
  const stopButton = () => findButtonByIcon(S.stopIconCandidates) || findButtonByLabel(S.stopLabelRe);

  // ── Generation detection ──────────────────────────────────────────────────
  // Length-only twin of textWithout for the HOT sampling path (called on every
  // generation poll): identical skip rules, but never builds the string.
  function textLengthWithout(root, excludeSel) {
    if (!root) return 0;
    const skip = SR_HIDDEN + (excludeSel ? ", " + excludeSel : "");
    let n = 0;
    const walk = (node) => {
      if (node.nodeType === 3) { n += node.nodeValue.length; return; }
      if (node.nodeType !== 1) return;
      if (node.matches && node.matches(skip)) return;
      for (const c of node.childNodes) walk(c);
    };
    walk(root);
    return n;
  }

  // The stop icon is present for the ENTIRE generation (validated live), which
  // makes detection far simpler than DeepSeek. Growth tracking remains as a
  // belt-and-braces fallback for the instants around start/end.
  function streamTextLength(item) {
    if (!item) return 0;
    const think = item.querySelector(S.thinking);
    const md = replyEl(item);
    return (think ? (think.textContent || "").length : 0) + 1 + (md ? textLengthWithout(md, ".zs-chip") : 0);
  }
  const streamLen = (item) => streamTextLength(item === undefined ? lastAssistant() : item);

  let _streamMax = -1, _streamAt = 0, _streamItem = null;
  function sampleStream() {
    const item = lastAssistant();
    const len = streamTextLength(item);
    const now = Date.now();
    if (item !== _streamItem || len < _streamMax - 400) {
      _streamItem = item; _streamMax = len; _streamAt = now; return;
    }
    if (len > _streamMax) { _streamMax = len; _streamAt = now; }
  }
  const grewWithin = (ms) => _streamMax > 1 && Date.now() - _streamAt < ms;

  // CRITICAL Gemini quirk (validated live): the stop button can WEDGE in the ON
  // state after a generation finishes - the icon stays "stop" with the text
  // frozen, forever. Trusting it blindly pinned isGenerating() permanently true,
  // which froze the loop (no send, no auto-resume, Stop button stuck on). So the
  // stop button is treated as "live" only while the stream is actually advancing
  // (or it only just appeared - generation spinning up). Frozen past WEDGE_MS ⇒
  // wedged ⇒ not generating.
  const WEDGE_MS = 10000;
  let _stopSince = 0;
  function genActive() {
    sampleStream();
    const stop = !!stopButton();
    const now = Date.now();
    if (stop) {
      if (!_stopSince) _stopSince = now;
      return (now - _streamAt < WEDGE_MS) || (now - _stopSince < 2000);
    }
    _stopSince = 0;
    return grewWithin(timings.GEN_IDLE_MS);
  }
  const isGenerating = genActive;
  const isBusyNow = genActive;
  const isHardGenerating = genActive;

  // Reset a WEDGED stop button. Gemini's action button can stay frozen on the
  // "stop" icon forever after a generation ENDS (the same quirk genActive guards
  // against for detection). When it does, the send (arrow_upward) button never
  // appears, so typeAndSend can't send and the injected tool result is stranded
  // in the composer (seen live: send.click found:false x4 → "Message could not
  // be sent"). Clicking the frozen stop resets the composer to its idle state and
  // arrow_upward reappears (validated live). Guarded by genActive so a genuinely
  // live generation is NEVER aborted. Returns true if it clicked.
  function unwedgeStop() {
    const stop = stopButton();
    if (stop && !genActive()) {
      diag("send.unwedge", {});
      try { stop.click(); } catch {}
      return true;
    }
    return false;
  }

  // Keep trying to unwedge for a bounded window, then confirm the send button
  // came back. One single attempt was not enough, and that is what made the
  // system prompt occasionally never leave the composer on Start:
  // genActive() latches true for 2s from the FIRST moment it sees a stop button
  // (`_stopSince`), so the very first unwedge attempt on a freshly-loaded page -
  // exactly the bootstrap case - is refused by its own guard. By the time the
  // latch expires, typeAndSend had already fallen through to the Enter fallback,
  // which does nothing on a wedged composer. Retrying across the latch window
  // fixes it without ever touching a genuinely live generation (genActive stays
  // true for the whole of a real stream, so every attempt is refused then).
  async function unwedgeStopPersistently(totalMs = 4000) {
    const t0 = Date.now();
    while (Date.now() - t0 < totalMs) {
      if (sendButton()) return true;
      if (unwedgeStop() && await waitFor(() => !!sendButton(), 1500)) return true;
      await sleep(250);
    }
    return !!sendButton();
  }

  // Gemini exposes no reliable per-turn "stopped" marker → never halted.
  const turnHalted = () => false;
  // No truncation Continue button on Gemini.
  const findContinueBtn = () => null;
  const clickContinueBtn = () => false;

  function snapshot() {
    try {
      const it = lastAssistant();
      if (!it) return { th: 0, rp: 0 };
      const think = it.querySelector(S.thinking);
      const md = replyEl(it);
      return {
        th: think ? (think.textContent || "").trim().length : 0,
        rp: md ? (md.textContent || "").length : 0,
      };
    } catch { return {}; }
  }

  function readAssistant() {
    const item = lastAssistant();
    if (!item) return { present: false, reply: "", thinking: "", item: null };
    const think = item.querySelector(S.thinking);
    const md = replyEl(item);
    return {
      present: true,
      reply: md ? textWithout(md, ".zs-chip").trim() : "",
      thinking: think ? (think.textContent || "").trim() : "",
      item,
    };
  }

  async function waitFor(pred, timeout) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      if (pred()) return true;
      await sleep(120);
    }
    return false;
  }

  // ── Sending ───────────────────────────────────────────────────────────────
  // Gemini's composer is a Quill editor wrapped by an Angular ControlValueAccessor.
  // We run in the extension's ISOLATED world, so the page's `window.Quill`
  // (and its instance API) is NOT reachable - we can only touch the shared DOM.
  // document.execCommand("insertText") drives the browser's native editing
  // pipeline, which fires the beforeinput/input events Quill's editor listens
  // to → its model updates, .ql-blank clears, the Angular CVA syncs and the send
  // button appears. This works reliably WHEN the composer is actually visible
  // (the Start gate is removed before the loop sends), which it always is during
  // the agentic loop. A selectAll first guarantees we replace any stale content.
  // PERF + FIDELITY (measured live, 2026): a single execCommand("insertText") of a
  // MULTI-LINE string is catastrophically slow in Gemini's Quill editor - every
  // "\n" makes Quill split the content into a new <p> block and re-normalise the
  // whole document, ~80ms PER LINE (linear). A ~90-line system prompt froze the
  // composer for ~7s under the "Working…" cover (big tool outputs stalled too).
  // We instead insert each line with insertText and join them with insertLineBreak
  // (a SOFT break, like Shift+Enter): the content stays in ONE block (~3ms/line,
  // ~430ms for 150 lines) yet Gemini STILL transmits the message as real, separate
  // lines (validated: the sent turn renders one query-text-line per line). Keeping
  // real line structure matters - an earlier attempt that flattened newlines to
  // U+2028 made the image-capable "Flash" model misfire into GENERATING AN IMAGE
  // at boot, because the prompt arrived as one mangled line. The first op runs over
  // the select-all so any stale content is replaced; empty lines skip insertText
  // (an empty insertText collapses the selection and breaks the following inserts).
  // Gemini has no server-side composer cap worth hitting, but its EDITOR does:
  // the insert cost below is paid per LINE, synchronously, on the page's main
  // thread, and it degrades as the document grows. A big tool result (validated
  // live: a 2599-line http_get) froze the whole page for ~a minute - nothing
  // clickable, the "Agent is working…" cover stuck, then it resumed on its own
  // once the insert finished. So the cap here is about the DOM cost, not the
  // model's context: keep head+tail, drop the middle, and tell the model that
  // content was dropped so it does not re-run the command.
  const SEND_MAX_CHARS = 120000;
  const SEND_MAX_LINES = 1200;   // the line count is what actually hurts
  function truncateForSend(text) {
    if (!text) return text;
    const lines = String(text).split("\n");
    if (text.length <= SEND_MAX_CHARS && lines.length <= SEND_MAX_LINES) return text;
    const marker = (what) =>
      `\n\n[…ZeroScript: result truncated (${what}) so it can be pasted into ` +
      `Gemini's composer without freezing the page. Do NOT re-run the command; ` +
      `work with the head and tail shown here…]\n\n`;
    let out, note;
    if (lines.length > SEND_MAX_LINES) {
      const head = Math.floor(SEND_MAX_LINES * 0.85);
      const tail = SEND_MAX_LINES - head;
      note = `${lines.length - SEND_MAX_LINES} of ${lines.length} lines omitted`;
      out = lines.slice(0, head).join("\n") + marker(note) + lines.slice(lines.length - tail).join("\n");
    } else {
      out = text;
    }
    if (out.length > SEND_MAX_CHARS) {
      const budget = SEND_MAX_CHARS - 300;
      const head = Math.floor(budget * 0.85);
      note = `${out.length - budget} of ${out.length} characters omitted`;
      out = out.slice(0, head) + marker(note) + out.slice(out.length - (budget - head));
    }
    diag("send.truncated", { from: text.length, to: out.length, lines: lines.length });
    return out;
  }

  // Yield to the event loop between chunks. Without this the whole insert is one
  // uninterruptible synchronous burst: the page cannot repaint or respond to a
  // click for its entire duration (the "I can't click anything anymore" report).
  // Yielding does not make the insert faster, it makes the page stay alive while
  // it happens - and lets the Stop button remain usable.
  const INSERT_CHUNK_LINES = 120;
  async function setEditorText(ed, text) {
    ed.focus();
    const sel = window.getSelection();
    // Trusted-Types/Quill: without a Selection we cannot select-all + insertText,
    // so fail loudly (the agent loop reports it) instead of throwing an opaque
    // TypeError deep inside the retry path.
    if (!sel) throw new Error("Gemini composer selection unavailable (getSelection() returned null)");
    const range = document.createRange();
    range.selectNodeContents(ed);
    sel.removeAllRanges();
    sel.addRange(range);
    const lines = String(text).split("\n");
    const t0 = Date.now();
    for (let i = 0; i < lines.length; i++) {
      // execCommand reports refusal with `false` (page CSP / Trusted Types /
      // editor state). Ignoring it silently shipped PARTIAL or EMPTY prompts to
      // the model - a command fuse or blank send with no signal. Fail loudly
      // instead: the retry path surfaces this as a visible injection error.
      if (lines[i]) {
        if (document.execCommand("insertText", false, lines[i]) === false) {
          throw new Error("Gemini refused the composer insert (insertText returned false) - composer not filled; aborting send");
        }
      }
      if (i < lines.length - 1) {
        if (document.execCommand("insertLineBreak") === false) {
          throw new Error("Gemini refused the composer line break (insertLineBreak returned false) - aborting send");
        }
      }
      if (i && i % INSERT_CHUNK_LINES === 0) await sleep(0);
    }
    if (lines.length > INSERT_CHUNK_LINES) diag("send.insertDone", { lines: lines.length, ms: Date.now() - t0 });
  }

  async function typeAndSend(text, images) {
    const ed = getEditor();
    if (!ed) throw new Error("Gemini input box not found");
    // Cap BEFORE any comparison below, so the retry path's `editorText() !== text`
    // test compares against what we actually typed.
    text = truncateForSend(text);
    const relock = _locked;
    if (relock) ed.setAttribute("contenteditable", "true"); // injection needs it editable
    try {
      // submitAndGetBase RETRIES this whole function (up to 4x) when the send
      // doesn't land within its window. Naively redoing both steps every retry
      // is destructive: (1) setEditorText's select-all + insertText wipes the
      // editor's internal reference to whatever is already pending, and (2)
      // pasting again attaches ANOTHER duplicate file on top of the first
      // (validated live: 3 retries produced 3 separate attach.dispatchPaste
      // calls with 3 different files, and the model's replies stayed generic
      // - it never got one coherent image). So: only retype if the text isn't
      // already there, and only attach if nothing is pending yet.
      if (editorText() !== text) await setEditorText(ed, text);
      const hasPendingAttachment = () => {
        const box = inputAreaEl();
        return !!(box && box.querySelector("[class*='preview'], [class*='thumbnail']"));
      };
      if (images && images.length && !hasPendingAttachment()) {
        diag("attach.beforeCall", { count: images.length });
        try { const ok = await attachImages(images); diag("attach.afterCall", { ok }); }
        catch (e) { diag("attach.threw", { msg: String((e && e.message) || e) }); }
      }
      // A generation that just ended can leave the action button WEDGED on the
      // stop icon (see unwedgeStop), so arrow_upward never appears and the send
      // fails. If the stream is frozen yet a stop button shows, reset it first.
      if (!sendButton()) await unwedgeStopPersistently();
      // Wait for Angular to render the send (arrow_upward) button - proof that
      // it registered the text. The Quill-API injection (see setEditorText)
      // fires text-change so this resolves; if it doesn't, the send won't work.
      await waitFor(() => !!sendButton(), 3000);
      // Last resort before the Enter fallback: re-type. A composer that was
      // wedged when setEditorText ran can swallow the insert entirely, leaving
      // an empty editor and therefore no send button - the "Start did nothing,
      // the system prompt was never sent" report. Retyping now that the stop is
      // cleared is safe: the editor is either empty or holds our own text.
      if (!sendButton() && editorText() !== text) {
        diag("send.retype", {});
        await setEditorText(ed, text);
        await waitFor(() => !!sendButton(), 2000);
      }
      const btn = sendButton();
      diag("send.click", { found: !!btn, pending: hasPendingAttachment() });
      if (btn) { btn.click(); return; }
      // Fallback: Enter sends in Gemini's composer.
      const o = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true };
      ed.dispatchEvent(new KeyboardEvent("keydown", o));
      ed.dispatchEvent(new KeyboardEvent("keyup", o));
    } finally {
      if (relock) { const e2 = getEditor(); if (e2) e2.setAttribute("contenteditable", "false"); }
    }
  }

  function stopGeneration() {
    const b = stopButton();
    if (b) try { b.click(); } catch {}
  }

  // No site modes to enforce on Gemini (model picker is left to the user).
  function enforceComposer() { return { ready: true }; }
  async function ensureComposerReady(reason) {
    diag("mode_ready", { reason, provider: "gemini" });
    return { ready: !!getEditor() };
  }

  // ── Error / limit detection (site chrome only) ────────────────────────────
  function scanError() {
    try {
      for (const el of document.querySelectorAll(S.errorSurfaces)) {
        if (el.offsetParent === null) continue;
        if (el.closest(S.anyItem)) continue; // model content, not UI chrome
        const t = (el.innerText || "").trim();
        if (t.length > 8 && t.length < 600 && RE.contextLimit.test(t)) return t.slice(0, 240);
      }
    } catch {}
    if (!getEditor()) return "The input box disappeared (session ended?).";
    return null;
  }
  const isTooLongMsg = (text) => RE.tooLong.test(text);
  const isBusyMsg = (text) => RE.busy.test(text);

  // ── Image attachment (best effort: paste onto the composer) ──────────────
  function fileFromImage(img, i) {
    const mime = img.mimeType || "image/jpeg";
    const bin = atob(img.data);
    const arr = new Uint8Array(bin.length);
    for (let j = 0; j < bin.length; j++) arr[j] = bin.charCodeAt(j);
    const ext = mime.includes("png") ? "png" : "jpg";
    return new File([arr], `zeroscript_${Date.now()}_${i}.${ext}`, { type: mime });
  }
  async function attachImages(images) {
    const ed = getEditor();
    if (!ed) { diag("attach.noEditor"); return false; }
    if (!images || !images.length) return false;
    const dt = new DataTransfer();
    images.forEach((img, i) => { try { dt.items.add(fileFromImage(img, i)); } catch {} });
    if (!dt.items.length) { diag("attach.noDtItems"); return false; }
    diag("attach.dispatchPaste", { items: dt.items.length });
    ed.focus();
    ed.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    // An upload preview appearing in the input area is the FAST accepted-signal,
    // but it renders instantly from a local blob: URL - well before Gemini
    // finishes uploading the file to its backend. Sending while the upload's
    // own progress spinner is still up silently drops the attachment (validated
    // live: the message went out text-only and the file sat in the composer,
    // unsent, indefinitely - even though the preview had long since appeared).
    const previewOk = await waitFor(() => {
      const box = inputAreaEl();
      return !!(box && box.querySelector("img, [class*='preview'], [class*='thumbnail']"));
    }, 15000);
    diag("attach.previewOk", { previewOk });
    if (!previewOk) return false;
    // Gemini's uploader renders a <mat-spinner> (Angular Material) inside the
    // file-preview container while the paste is still uploading to its backend
    // - NOT mat-progress-spinner. Missing it here made the wait resolve instantly,
    // so the send fired mid-upload and the file was dropped (text went out alone,
    // the attachment stuck loading in the composer). Verified live: the mat-spinner
    // is present ~2-4s (grows with file size), then removed on completion.
    const spinnerSel = 'mat-spinner, mat-progress-spinner, progress, [role="progressbar"]';
    const hasSpinner = () => {
      const box = inputAreaEl();
      return !!(box && box.querySelector(spinnerSel));
    };
    // The preview wrapper and the spinner mount in the SAME Angular render, so a
    // "no spinner ⇒ done" check can win a frame before the spinner appears and
    // resolve prematurely. First give the spinner a short window to show up; if it
    // never does (tiny file, instant upload) that's fine - proceed either way.
    await waitFor(hasSpinner, 1500);
    const spinnerCleared = await waitFor(() => !hasSpinner(), 20000);
    diag("attach.spinnerCleared", { spinnerCleared });
    return true;
  }
  function clearAttachments() {
    try {
      const box = inputAreaEl();
      if (!box) return;
      box.querySelectorAll("[aria-label*='upprimer'], [aria-label*='emove'], [class*='delete'], [class*='remove']")
        .forEach((d) => { try { d.click(); } catch {} });
    } catch {}
  }


  // A conversation with NO turns rendered yet is treated as transient ("") so
  // the core never persists it - and never stays sticky on it - as "started".
  // This covers both the bare "/app" route AND Gemini's "New chat" button,
  // which clears the turn list but keeps the PREVIOUS conversation's /app/<id>
  // in the address bar until the first message is actually sent (see
  // isFreshChat() above for the full story).
  const conversationKey = () =>
    (chatIsEmpty() || /\/app\/?$/.test(location.pathname)) ? "" : location.pathname;

  // ── User-send interception ────────────────────────────────────────────────
  function installSendHooks(handlers) {
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
        const ed = getEditor();
        if (!ed || !ed.contains(e.target)) return;
        if (editorText().trim() === "") return;
        if (handlers.isBlocked()) return;
        if (!handlers.isStarted()) {
          if (!chatIsEmpty()) return; // existing conversation → not ours to gate
          handlers.onBlockedAttempt(); // nudge only; never block plain chat
          return;
        }
        handlers.onUserMessage(assistantCount());
      },
      true
    );

    document.addEventListener(
      "click",
      (e) => {
        if (!getEditor()) return;
        const btn = e.target && e.target.closest && e.target.closest(S.inputAreaCandidates.map((c) => c + " button").join(", "));
        if (!btn) return;
        const ic = iconName(btn);
        const stopB = stopButton(), sendB = sendButton();
        const isStopBtn = (stopB && (btn === stopB || stopB.contains(btn))) || S.stopIconCandidates.includes(ic);
        const isSendBtn = (sendB && (btn === sendB || sendB.contains(btn))) || S.sendIconCandidates.includes(ic);
        if (isStopBtn) {
          // Only a REAL user click is a native stop. unwedgeStop() clicks this
          // same button programmatically to reset a frozen stop icon before a
          // send - that synthetic click (isTrusted=false) must NOT be mistaken
          // for the user halting the agent, or the next legit command gets
          // marked "stopped" and the loop wrongly winds down (seen live).
          if (!e.isTrusted) return;
          handlers.onNativeStop();
          return;
        }
        if (!isSendBtn) return;
        if (handlers.isBlocked()) return;
        if (!handlers.isStarted()) {
          if (!chatIsEmpty()) return;
          handlers.onBlockedAttempt(); // nudge only; never block plain chat
          return;
        }
        handlers.onUserMessage(assistantCount());
      },
      true
    );
  }

  // ── Tool-block location for camouflage ────────────────────────────────────
  // Gemini wraps each fenced code block in a <code-block> element (markers and
  // JSON survive intact in textContent), and a whole ###LUA###…###END_LUA### or
  // ###MCP_TOOL### block is ONE atomic code-block. So hiding is simple and
  // robust: hide every <code-block> in the reply whose text carries a command
  // shape, plus any bare top-level paragraph that holds an inline command (the
  // model is told to use code blocks, but this catches a stray inline one).
  // The host-walk the DeepSeek provider uses is WRONG here - it descends inside
  // a code-block, so hiding the wrapper then fails. The core anchors the chip at
  // the turn level (chipAtItemLevel), so the returned position is unused; this
  // function's real job is applying the .zs-tool-hide classes correctly.
  const CMD_SHAPE = /"(?:command|tool)"\s*:\s*"|###\s*lua|###mcp_tool###/i;
  function findToolBlockSpot(item /*, chip */) {
    const found = item.querySelectorAll(S.replyCandidates.join(","));
    const replies = (found.length ? [...found] : [item]).filter((m) => !m.closest(S.thinking));
    let hidAny = null;
    for (const mc of replies) {
      // 1. Fenced code blocks carrying a command.
      mc.querySelectorAll(S.codeWrap).forEach((cb) => {
        if (cb.closest(".zs-chip")) return;
        if (CMD_SHAPE.test(cb.textContent || "")) {
          cb.classList.add("zs-tool-hide");
          // Angular recreates <code-block> nodes (markdown settle at end of
          // stream + again when the next turn is sent), stripping the class
          // above and flashing the raw command until the next sweep. The
          // <message-content> element KEEPS its identity through those
          // re-renders (validated live), so also mark it: the overlay.css
          // rule `message-content.zs-cmd-mask code-block` keeps every
          // recreated block hidden with zero flash.
          mc.classList.add("zs-cmd-mask");
          hidAny = hidAny || { parent: cb.parentElement, ref: cb };
        }
      });
      // 2. Bare top-level blocks with an inline command (no code-block inside).
      [...mc.children].forEach((el) => {
        if (el.classList.contains("zs-chip") || el.querySelector(S.codeWrap)) return;
        const t = el.textContent || "";
        if (t.length < 600 && CMD_SHAPE.test(t)) {
          el.classList.add("zs-tool-hide");
          hidAny = hidAny || { parent: el.parentElement, ref: el };
        }
      });
    }
    return hidAny;
  }

  return {
    id: "gemini",
    displayName: "Gemini",
    // Gemini's web model is natively multimodal (image understanding), so
    // screen_capture is safe to expose here. Other providers default this
    // to false until confirmed live (see main.js BLOCKED_TOOLS gate).
    supportsVision: true,
    timings,
    // Reasoning-area selector, exported so the CORE's raw-command-visible probes
    // exclude it (same fix as DeepSeek): Gemini's thinking models (2.5 Pro/Flash)
    // render their reasoning in <model-thoughts> and often QUOTE the command
    // JSON/###LUA### there. The camouflage never hides that quote (by design), so
    // without this exclusion the core reads it as "raw block still visible"
    // forever - the chip then FLAPS done→run→done and rebuilds on every sweep.
    thinkingSel: S.thinking,
    // Gemini (Angular) re-renders a turn's content subtree on every update,
    // wiping any chip placed inside it. Tell the core to anchor chips at the
    // turn-element level instead, where they survive those re-renders.
    chipAtItemLevel: true,
    // The "Working…" input cover overshoots the editor box by this many px on
    // each side. Gemini's Quill keeps typed text near the rounded corners, so a
    // few px of bleed hides the slivers that would otherwise peek (see placeBar /
    // inputCover). Providers with a native <textarea> omit this (default 0).
    coverPad: 8,
    // Gemini's .ql-editor rect sits a few px below the visual input-box centre,
    // so nudge the "Agent is working…" cover up to read as vertically centred.
    coverOffsetY: -6,
    // Gemini's turn elements are semantic and never virtualized away, so
    // assistantCount() reliably increases for every new reply. The core's
    // watcher uses this to refuse finalizing before this send's reply turn
    // exists (fixes premature loop.end on the previous turn's stable text).
    reliableCounts: true,
    // Shown as a permanent, non-intrusive notice in the ZeroScript panel.
    // Gemini drifts away from emitting tool blocks after a while in long
    // sessions - observed live, model behavior, not something the prompt fixes.
    unstableWarning:
      "Gemini tends to stop using the Roblox tools after a while in long sessions (model behavior, not the extension). " +
      "If it starts answering in plain text instead of acting, remind it to use the commands - or start a new session.",
    init({ diag: d } = {}) {
      if (d) diag = d;
      // One-shot drift probe (mirror of chatgpt-cm's checkDrift): Gemini's
      // 2026 redesign renamed the composer chrome. Log exactly which candidate
      // selectors resolve on THIS page so a report from any user pins the break
      // in one line; stamp <html data-zs-gemini-drift> when the composer is
      // unresolvable. Never throws, never repeats, never blocks anything.
      try {
        setTimeout(() => {
          try {
            const ed = getEditor();
            const items = allItems().length;
            const info = {
              build: (document.querySelector('[data-lexical-editor="true"], section[data-test-id="model-response"]') ? "neon" : "legacy"),
              editor: !!ed,
              inputArea: !!inputAreaEl(),
              sendIcon: (() => { const b = sendButton(); return b ? iconName(b) || "(label)" : null; })(),
              turnItems: items,
              // Neon carries data-turn-status on each model-response section -
              // its values are unknown to us, so log the last few verbatim. If
              // one of them flips during streaming, that's our stop signal for
              // the next iteration (today detection stays button-based).
              turnStatus: [...document.querySelectorAll('section[data-test-id="model-response"]')].slice(-3).map((n) => n.getAttribute("data-turn-status")),
              url: location.pathname,
            };
            diag("gemini.probe", info);
            if (!ed) {
              document.documentElement.setAttribute("data-zs-gemini-drift", "composer-not-found");
              console.warn("[zs] gemini.probe: composer not found - Gemini may have redesigned; selectors need updating (see data-zs-gemini-drift).", info);
            }
          } catch (e) { diag("gemini.probe_err", { msg: String(e && e.message || e) }); }
        }, 3500);
      } catch {}
    },
    // turns
    allItems, isUserItem, isAssistantItem, itemText, classifyText,
    assistantCount, userCount, lastAssistant, readAssistant,
    streamLen, snapshot,
    // composer / state
    getEditor, editorText, chatIsEmpty, isFreshChat, composerFrame, barMount,
    setInputLock, typeAndSend, stopGeneration,
    isGenerating, isBusyNow, isHardGenerating,
    enforceComposer, ensureComposerReady,
    turnHalted, findContinueBtn, clickContinueBtn,
    scanError, isTooLongMsg, isBusyMsg,
    // actions
    attachImages, clearAttachments, conversationKey,
    installSendHooks, findToolBlockSpot,
  };
})();

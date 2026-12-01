// Unit tests for core/main.js's pure decision core (run: node test-main-logic.js).
// Not shipped to the browser. main.js is a content-script IIFE that touches
// document/chrome at import time, so we stub those globals first.
// NOTE: every case here covers behaviour that was previously UNTESTED and that
// decides whether a tool call runs or is silently deduplicated.

const fs = require("fs");
const out = (str) => fs.writeSync(1, str + "\n");
const path = require("path");

// Deep no-op proxy: any property access / call returns the same proxy, so
// incidental import-time uses (chrome.*, nested APIs) never throw.
const deepNoop = new Proxy(function () {}, {
  get: (t, p) => (p === Symbol.toPrimitive ? () => 0 : deepNoop),
  apply: () => deepNoop,
});
global.window = global;
global.getComputedStyle = () => ({ colorScheme: "" });
global.requestAnimationFrame = () => 0; // never fires: the bar-anchoring loop stays inert
global.cancelAnimationFrame = () => {};
global.navigator = { clipboard: { writeText: async () => {} } };
const stubEl = () => new Proxy(
  { style: {}, dataset: {}, children: [],
    setAttribute() {}, appendChild() {}, removeChild() {}, addEventListener() {}, removeEventListener() {},
    getAttribute: () => "", parentElement: null, classList: { add() {}, remove() {}, contains: () => false, toggle() {} },
    querySelector: () => stubEl(), querySelectorAll: () => [], set innerHTML(v) {}, get innerHTML() { return ""; } },
  { get: (t, p) => (p in t ? t[p] : deepNoop) }
);
global.document = {
  addEventListener() {}, hidden: false,
  documentElement: stubEl(), body: stubEl(), head: stubEl(),
  getElementById: () => null, createElement: stubEl,
};
global.MutationObserver = class { constructor() {} observe() {} disconnect() {} takeRecords() { return []; } };
global.chrome = new Proxy({
  runtime: {
    getManifest: () => ({ version: "1.5.7-test" }),
    onMessage: { addListener() {} },
  },
  storage: { local: {
    get(keys, cb) { const res = {}; if (typeof cb === "function") cb(res); return Promise.resolve(res); },
    set(keys, cb) { if (typeof cb === "function") cb(undefined); return Promise.resolve(); },
  } },
}, { get: (t, p) => (p in t ? t[p] : deepNoop) });

const ZS = require("./core/config.js");
const ZSParse = new Function(fs.readFileSync(path.join(__dirname, "core/parser.js"), "utf8") + "; return ZSParse;")();

const LONG_A = "assistant turn alpha - long enough to clear the twelve character identification guard easily";
const LONG_B = "assistant turn beta, also quite long and unmistakably different from alpha for prefix matching";
const LONG_U = "the user typed this; it is also long, but it is a user turn and isAssistantItem rejects it";

function makeProvider() {
  const state = {
    conv: "conv-1",
    items: [
      { key: "u1", assistant: false, text: LONG_U },
      { key: "a1", assistant: true, text: LONG_A },
      { key: "u2", assistant: false, text: LONG_U },
      { key: "a2", assistant: true, text: LONG_B },
    ],
  };
  const P = {
    id: "test",
    timings: {},
    supportsVision: true,
    allItems: () => state.items,
    isAssistantItem: (i) => !!i.assistant,
    itemText: (i) => i.text,
    itemKey: (i) => i.key,
    conversationKey: () => state.conv,
    lastAssistant: () => state.items.filter((i) => i.assistant).slice(-1)[0] || null,
    userCount: () => state.items.filter((i) => !i.assistant).length,
    assistantCount: () => state.items.filter((i) => i.assistant).length,
    init() {}, // main.js calls P.init({ diag }) at import time
    // renderBar/placeBar run at import; everything below must behave falsy-safe.
    displayName: "Test",
    unstableWarning: "",
    isGenerating: () => false,
    isHardGenerating: () => false,
    isBusyNow: () => false,
    isBusyMsg: () => false,
    isTooLongMsg: () => false,
    scanError: () => null,
    turnHalted: () => false,
    isFreshChat: () => true,
    chatIsEmpty: () => true,
    modeWarning: () => null,
    captchaPresent: () => false,
    overlayBlocking: () => false,
    editorText: () => "",
    getEditor: () => null,
    composerFrame: () => null,
    isUserItem: (i) => !i.assistant,
    classifyText: () => "text",
    thinkingSel: ".zs-test-never-matches",
    chipAnchor: () => null,
    chipTrailRef: () => null,
    chipAtItemLevel: () => false,
    chipAppend: () => false,
    coverTarget: () => null,
    barMount: () => null,
    barAnchor: () => null,
    hasRegenerate: () => false,
    installSendHooks() {}, // installs click/Enter listeners on the provider's own composer
  };
  return { P, state };
}

function load(P, withItemKey = true) {
  if (!withItemKey) delete P.itemKey; // force the positional fallback
  const mainPath = require.resolve("./core/main.js");
  delete require.cache[mainPath];
  global.ZSProvider = P;
  global.ZS = ZS;
  global.ZSParse = ZSParse;
  return require("./core/main.js");
}

let failed = 0;
const ok = (name, cond) => { out((cond ? "PASS" : "FAIL") + "  " + name); if (!cond) failed++; };

const { P, state } = makeProvider();
const M = load(P, true);
const [u1, a1, u2, a2] = state.items;

// ── bareKey: strip per-server prefix and dotted namespaces ───────────────
ok("bareKey strips slash prefix", M.bareKey("roblox/script_read") === "script_read");
ok("bareKey strips dotted namespace after slash", M.bareKey("server.a/deep.b") === "b");
ok("bareKey leaves plain names", M.bareKey("multi_edit") === "multi_edit");
ok("bareKey(\"\") is \"\"", M.bareKey("") === "");
ok("bareKey(null) is \"\"", M.bareKey(null) === "");
ok("bareKey(undefined) is \"\"", M.bareKey(undefined) === "");

// ── knownTool: exact, prefix-insensitive both ways ───────────────────────
M.A.toolNames = new Set(); // empty catalogue → unknown, no crash
ok("knownTool with empty catalogue is false", M.knownTool("script_read") === false);
M.A.toolNames = new Set(["roblox/script_read", "multi_edit", "server.a/srv_thing.execute_luau"]);
ok("knownTool exact (prefixed) match", M.knownTool("roblox/script_read") === true);
ok("knownTool bare matches prefixed catalogue entry", M.knownTool("script_read") === true);
ok("knownTool plain entry", M.knownTool("multi_edit") === true);
ok("knownTool matches dotted-namespaced entry bare", M.knownTool("execute_luau") === true);
ok("knownTool rejects absent tool", M.knownTool("nope_tool") === false);
ok("knownTool(\"\") is false", M.knownTool("") === false);
ok("knownTool(null) is false", M.knownTool(null) === false);
M.A.toolNames = new Set(["roblox/script_read", "other/script_read"]); // prefix collision
ok("knownTool still true under prefix collision", M.knownTool("script_read") === true);

// ── assistantIdx: POSITIONAL among assistant turns only ─────────────────
ok("assistantIdx first assistant is 0", M.assistantIdx(a1) === 0);
ok("assistantIdx second assistant is 1", M.assistantIdx(a2) === 1);
ok("assistantIdx of a user turn is -1", M.assistantIdx(u1) === -1);

// ── turnKey: provider id wins; positional fallback without one ───────────
ok("turnKey prefers provider itemKey", M.turnKey(a1) === "ka1" && M.turnKey(a2) === "ka2");
{
  const { P: P2, state: s2 } = makeProvider();
  const M2 = load(P2, false); // no itemKey → positional fallback
  ok("turnKey falls back to positional index", M2.turnKey(s2.items[1]) === "0" && M2.turnKey(s2.items[3]) === "1");
}

// ── halted/executed memories survive node recreation ─────────────────────
M.rememberHalted(a1);
ok("isRememberedHalted matches final text (prefix of it)", M.isRememberedHalted(a1, LONG_A + " — and the turn grew after the halt"));
ok("isRememberedHalted rejects unrelated text", M.isRememberedHalted(a1, LONG_B + " nothing to do with it") === false);
{
  state.conv = "conv-2"; // different conversation → memory must not leak
  ok("isRememberedHalted is conversation-scoped", M.isRememberedHalted(a1, LONG_A) === false);
  state.conv = "conv-1";
  ok("isRememberedHalted works again in original conversation", M.isRememberedHalted(a1, LONG_A) === true);
}
{
  // Too-little-text guard: a turn stopped mid-stream (empty answer) must NOT be
  // recordable - its prefix would startsWith-match anything later at that index.
  const tiny = { key: "t3", assistant: true, text: "tiny" };
  state.items = [...state.items, tiny];
  M.rememberHalted(tiny);
  ok("rememberHalted refuses a <12-char prefix", M.isRememberedHalted(tiny, "tiny") === false);
  const blankish = { key: "t4", assistant: true, text: "             " }; // 13 spaces
  state.items = [...state.items, blankish];
  M.rememberHalted(blankish);
  ok("rememberHalted refuses a whitespace-only prefix", M.isRememberedHalted(blankish, "             ") === false);
  state.items = state.items.slice(0, 4);
}
M.rememberExecuted(a2);
ok("isRememberedExecuted round-trips", M.isRememberedExecuted(a2, LONG_B + " more text later") === true);
{
  state.conv = "conv-3";
  ok("isRememberedExecuted is conversation-scoped", M.isRememberedExecuted(a2, LONG_B) === false);
  state.conv = "conv-1";
}
M.forgetHalted(a1);
ok("forgetHalted clears the halt memory", M.isRememberedHalted(a1, LONG_A) === false);

out(failed ? `\n${failed} MAIN-LOGIC FAILURES` : "\nALL MAIN-LOGIC TESTS PASS");
process.exit(failed ? 1 : 0); // main.js import leaves watchdog intervals running; exit now.

// Meter equivalence test (run: node test-meters.js). Not shipped.
// Verifies that the length-only stream meters (textLengthWithout) added for the
// polling hot path report EXACTLY the same counts as the real string builders
// (textWithout) on the same DOM trees - same fixtures, same order. If these
// ever drift, the agent loop's "did the reply grow?" signal breaks silently.
const fs = require("fs");

function txt(v) {
  return { nodeType: 3, nodeValue: v, childNodes: [] };
}
function el(tag, opts, children) {
  const o = opts || {};
  const classes = (o.class || "").split(/\s+/).filter(Boolean);
  const attrs = o.attrs || {};
  const node = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    childNodes: (children || []).map((c) => (typeof c === "string" ? txt(c) : c)),
    classList: { contains: (c) => classes.includes(c) },
    getAttribute: (n) => (n in attrs ? attrs[n] : null),
    matches: (sel) => classes.some((c) => sel.split(",").map((s) => s.trim()).includes("." + c)),
  };
  // HTMLCollection-like view: element children only, as in the real DOM.
  Object.defineProperty(node, "children", {
    get: () => node.childNodes.filter((c) => c.nodeType === 1),
  });
  node.querySelectorAll = (sel) => {
    const out = [];
    const hit = (n) => {
      if (n.nodeType !== 1) return;
      if (n.matches(sel)) out.push(n);
      for (const c of n.childNodes) hit(c);
    };
    hit(node);
    return out;
  };
  node.querySelector = (sel) => node.querySelectorAll(sel)[0] || null;
  return node;
}

global.self = { performance: { now: () => Date.now() } };
global.performance = global.self.performance;
global.document = {
  querySelector: () => null,
  querySelectorAll: () => [],
  getElementById: () => null,
  addEventListener: () => {},
  dispatchEvent: () => {},
  documentElement: { classList: { contains: () => false } },
  body: null,
  hidden: false,
};
global.window = {
  location: { pathname: "/" },
  addEventListener: () => {},
  HTMLTextAreaElement: { prototype: {} },
};
global.location = global.window.location;
global.CustomEvent = class { constructor(t) { this.type = t; } };
global.MutationObserver = class { observe() {} disconnect() {} };
global.getComputedStyle = () => ({});
global.requestAnimationFrame = (cb) => setTimeout(cb, 0);

const ZSChatGPT = new Function(
  fs.readFileSync(__dirname + "/providers/chatgpt.js", "utf8") + "; return ZSProvider;"
)();
const ZSQwen = new Function(
  fs.readFileSync(__dirname + "/providers/qwen.js", "utf8") + "; return ZSProvider;"
)();

const ok = (name, cond) => { console.log((cond ? "PASS" : "FAIL") + "  " + name); if (!cond) process.exitCode = 1; };

// ── Shared fixtures ─────────────────────────────────────────────────────────
const cmBlock = (lines, attrs) =>
  el("div", { class: "cm-content", attrs: attrs || {} },
     lines.map((l) => el("div", { class: "cm-line" }, l === "" ? [] : [l])));
const proseTree = () =>
  el("div", {}, [
    el("p", {}, ["Running the command now:"]),
    el("p", {}, ["Done ", el("strong", {}, ["with"]), " no gaps."]),
    el("blockquote", {}, [el("p", {}, ["quoted"])]),
  ]);
const brTree = () => el("p", {}, ["a", el("br", {}), "b", "c"]);
const qwenCodeTree = (code) =>
  el("div", { class: "qwen-markdown-code" }, [el("pre", {}, [code])]);

// ChatGPT twin vs real builder
ok("chatgpt: cm-lines tree", (() => {
  const t = cmBlock(["###LUA###", "return 1+1", "###END_LUA###"]);
  return ZSChatGPT.textWithout(t).length === ZSChatGPT.textLengthWithout(t);
})());
ok("chatgpt: blank lines survive equally", (() => {
  const t = cmBlock(["local a = 1", "", "return a", ""]);
  return ZSChatGPT.textWithout(t).length === ZSChatGPT.textLengthWithout(t);
})());
ok("chatgpt: data-zs-cm tap accounting", (() => {
  const full = '{"command":"multi_edit","params":{"edits":[{"old_string":"a","new_string":"' + "x".repeat(4000) + '"}]}}';
  const t = cmBlock(['{"command":"multi_edit","params":{"edits":[{"old_'], { "data-zs-cm": full });
  return ZSChatGPT.textWithout(t).length === ZSChatGPT.textLengthWithout(t);
})());
ok("chatgpt: empty tap accounting (no length, no crash)", (() => {
  const t = cmBlock(["stale"], { "data-zs-cm": "" });
  return ZSChatGPT.textWithout(t).length === ZSChatGPT.textLengthWithout(t);
})());
ok("chatgpt: prose tree", proseTreeLen());
function proseTreeLen() {
  return ZSChatGPT.textWithout(proseTree()).length === ZSChatGPT.textLengthWithout(proseTree());
}
ok("chatgpt: <br> accounting", ZSChatGPT.textWithout(brTree()).length === ZSChatGPT.textLengthWithout(brTree()));
ok("chatgpt: excludeSel skips identical subtrees", (() => {
  const t = el("div", {}, [
    el("p", {}, ["real"]),
    el("div", { class: "zs-chip" }, ["chip noise that must not count"]),
  ]);
  return ZSChatGPT.textWithout(t, ".zs-chip").length === ZSChatGPT.textLengthWithout(t, ".zs-chip");
})());

// Qwen twin vs real builder (DOM-fallback path; network tap is null here)
ok("qwen: codeWrap uses snapshot accounting equally", (() => {
  const t = qwenCodeTree("local x = 1\nreturn x");
  return ZSQwen.textWithout(t).length === ZSQwen.textLengthWithout(t);
})());
ok("qwen: prose tree", ZSQwen.textWithout(proseTree()).length === ZSQwen.textLengthWithout(proseTree()));
ok("qwen: excludeSel skips identical subtrees", (() => {
  const t = el("div", {}, [
    el("p", {}, ["real"]),
    el("div", { class: "zs-chip" }, ["chip noise that must not count"]),
  ]);
  return ZSQwen.textWithout(t, ".zs-chip").length === ZSQwen.textLengthWithout(t, ".zs-chip");
})());

console.log(process.exitCode ? "\nMETER FAILURES PRESENT" : "\nALL METER EQUIVALENCE TESTS PASS");

// ── Pass 2: arena.js / kimi.js twins ───────────────────────────────────────
const ZSArena = new Function(
  fs.readFileSync(__dirname + "/providers/arena.js", "utf8") + "; return ZSProvider;"
)();
const ZSKimi = new Function(
  fs.readFileSync(__dirname + "/providers/kimi.js", "utf8") + "; return ZSProvider;"
)();
ok("arena: prose tree accounting",
   ZSArena.textWithout(proseTree()).length === ZSArena.textLengthWithout(proseTree()));
ok("kimi: prose tree accounting",
   ZSKimi.textWithout(proseTree()).length === ZSKimi.textLengthWithout(proseTree()));
ok("kimi: <br> accounting",
   ZSKimi.textWithout(brTree()).length === ZSKimi.textLengthWithout(brTree()));

// ── Pass 2: meta.js twin (incl. pre/codeWrap branches) ─────────────────────
const ZSMeta = new Function(
  fs.readFileSync(__dirname + "/providers/meta.js", "utf8") + "; return ZSProvider;"
)();
ok("meta: prose tree accounting",
   ZSMeta.textWithout(proseTree()).length === ZSMeta.textLengthWithout(proseTree()));
ok("meta: <br>-free but block-heavy tree accounting", (() => {
  const t = el("div", {}, [
    el("p", {}, ["alpha ", "beta ", el("em", {}, ["gamma"])]),
    el("ul", {}, [el("li", {}, ["one"]), el("li", {}, ["two"])]),
  ]);
  return ZSMeta.textWithout(t).length === ZSMeta.textLengthWithout(t);
})());
ok("meta: <pre> block accounting", (() => {
  const t = el("div", {}, [
    el("pre", {}, [el("code", {}, [el("div", {}, ["line one"]), el("div", {}, ["line two"])])]),
  ]);
  return ZSMeta.textWithout(t).length === ZSMeta.textLengthWithout(t);
})());

// ── Pass 2: glm.js twin (cm-editor prefix/join accounting) ─────────────────
const ZSGlm = new Function(
  fs.readFileSync(__dirname + "/providers/glm.js", "utf8") + "; return ZSProvider;"
)();
const glmCm = (lines) =>
  el("div", { class: "cm-editor" },
     [el("div", { class: "cm-content" }, lines.map((l) => el("div", { class: "cm-line" }, l === "" ? [] : [l])))]);
ok("glm: cm-editor block accounting",
   ZSGlm.textWithout(glmCm(["###LUA###", "return 1+1", "###END_LUA###"])).length ===
   ZSGlm.textLengthWithout(glmCm(["###LUA###", "return 1+1", "###END_LUA###"])));
ok("glm: empty cm-lines accounting",
   ZSGlm.textWithout(glmCm(["a", "", "b"])).length === ZSGlm.textLengthWithout(glmCm(["a", "", "b"])));
ok("glm: prose tree accounting",
   ZSGlm.textWithout(proseTree()).length === ZSGlm.textLengthWithout(proseTree()));

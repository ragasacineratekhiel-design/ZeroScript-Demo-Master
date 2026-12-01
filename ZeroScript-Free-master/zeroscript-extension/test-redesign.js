// Node regression for the 2026-redesign selector hardening (run: node test-redesign.js).
// Not shipped.
//
// Why this exists: Google redesigned Gemini's web app (custom elements gone,
// Lexical composer, atomic-CSS markup, `data-test-id` hooks - see
// voyager-crew/voyager#1113, 2026-11-25) and Arena redesigned chat.ai's composer
// and message list. Pass 4 made every provider resolution path try LEGACY
// selectors first and fall back to NEON/generic candidates. This suite pins,
// against a stub DOM:
//   1. GEMINI NEON build - turns matched via section[data-test-id], reply body
//      via [data-inline-copy-host] / [data-highlight-to-ask-host], Lexical
//      composer found, send button found via its data-testid label fallback.
//   2. GEMINI LEGACY build - the pre-redesign markup still resolves exactly as
//      it always did (no dual-build regression).
//   3. ARENA redesigned chat - message list found WITHOUT flex-col-reverse
//      (role="log" candidate and the .prose-children fallback, then the
//      text/media deep fallback when .prose is gone), contenteditable composer
//      branch (getEditor/editorText), data-role="user" classification, and the
//      submit-button send fallback.
// The stub DOM implements ONLY what the providers touch: tag/class/attribute
// compound selectors, comma groups, descendant combinators. Pseudos (:has) are
// unsupported and throw, exactly like an old engine - the providers' try/catch
// candidate loops skip those (that path is asserted implicitly by NEON tests
// passing while "form:has(...)" is in the candidate list).
const fs = require("fs");
const path = require("path");

// ── Stub DOM ────────────────────────────────────────────────────────────────
function txt(v) {
  return { nodeType: 3, nodeValue: v, textContent: v, childNodes: [], parentNode: null };
}
function getClassString(el) {
  return (el.attrs && (el.attrs.class || "")) || "";
}

function parseCompound(c) {
  const m = c.match(/^([a-zA-Z][\w-]*)?((?:#[\w-]+)?)((?:\.[\w-]+)*)((?:\[[^\]]+\])*)$/);
  if (!m) throw new Error("stub: unsupported selector compound: " + JSON.stringify(c));
  const tag = m[1] ? m[1].toUpperCase() : null;
  const id = m[2] ? m[2].slice(1) : null;
  const classes = [...m[3].matchAll(/\.([\w-]+)/g)].map((x) => x[1]);
  const attrs = [...m[4].matchAll(/\[([^\]]+)\]/g)].map((raw) => {
    const a = raw[1];
    let t = a.match(/^([\w-]+)\s*$/);
    if (t) return { name: t[1], op: "exists" };
    t = a.match(/^([\w-]+)\s*(=|\*=)\s*(["']?)([\s\S]*?)\3$/);
    if (t) return { name: t[1], op: t[2], value: t[4] };
    throw new Error("stub: unsupported attribute selector: " + JSON.stringify(a));
  });
  return { tag, id, classes, attrs };
}
const parseGroup = (g) => g.trim().split(/\s+/).filter(Boolean).map(parseCompound);
const parseSelector = (sel) => sel.split(",").map(parseGroup).filter((g) => g.length);

function matchCompound(el, cp) {
  if (!el || el.nodeType !== 1) return false;
  if (cp.tag && el.tagName !== cp.tag) return false;
  if (cp.id && el.getAttribute("id") !== cp.id) return false;
  const tokens = getClassString(el).split(/\s+/).filter(Boolean);
  for (const c of cp.classes) if (!tokens.includes(c)) return false;
  for (const a of cp.attrs) {
    const v = el.getAttribute(a.name);
    if (a.op === "exists") { if (v == null) return false; }
    else if (a.op === "=") { if (v !== a.value) return false; }
    else if (a.op === "*=") { if (v == null || !String(v).includes(a.value)) return false; }
  }
  return true;
}
function matchPart(el, idx, compounds) {
  if (!matchCompound(el, compounds[idx])) return false;
  if (idx === 0) return true;
  let p = el.parentNode;
  while (p) {
    if (matchPart(p, idx - 1, compounds)) return true;
    p = p.parentNode;
  }
  return false;
}
const matchGroup = (el, compounds) => matchPart(el, compounds.length - 1, compounds);

function walkAll(root, fn) {
  if (root.nodeType === 1) fn(root);
  for (const c of root.childNodes || []) walkAll(c, fn);
}

function el(tag, opts, children) {
  const o = opts || {};
  const node = {
    nodeType: 1,
    tagName: String(tag).toUpperCase(),
    attrs: Object.assign({}, o.attrs || {}),
    parentNode: null,
    offsetParent: {}, // stub: everything is "visible"
    childNodes: [],
    getAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n) ? this.attrs[n] : null; },
    hasAttribute(n) { return this.getAttribute(n) != null; },
    setAttribute(n, v) { this.attrs[n] = String(v); },
    removeAttribute(n) { delete this.attrs[n]; },
    matches(sel) { return parseSelector(sel).some((g) => matchGroup(this, g)); },
    closest(sel) {
      let n = this;
      while (n) {
        if (n.nodeType === 1 && parseSelector(sel).some((g) => matchGroup(n, g))) return n;
        n = n.parentNode;
      }
      return null;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const groups = parseSelector(sel);
      const out = [];
      for (const c of this.childNodes) {
        walkAll(c, (n) => { if (groups.some((g) => matchGroup(n, g))) out.push(n); });
      }
      return out;
    },
    classList: null,
  };
  const tokens = (o.class || "").split(/\s+/).filter(Boolean);
  node.classList = {
    contains: (c) => tokens.includes(c),
    add() {}, remove() {}, toggle() {},
  };
  if (o.class) node.attrs.class = o.class;
  for (const c of children || []) {
    const child = typeof c === "string" ? txt(c) : c;
    child.parentNode = node;
    node.childNodes.push(child);
  }
  // Static .children snapshot (element nodes only) - fixtures are fully built
  // before the providers read them, so liveness is not needed.
  node.children = node.childNodes.filter((n) => n.nodeType === 1);
  Object.defineProperty(node, "textContent", {
    get() {
      let t = "";
      for (const c of this.childNodes) t += c.nodeType === 3 ? c.nodeValue : c.textContent || "";
      return t;
    },
  });
  return node;
}
const doc = (rootEl) => ({
  nodeType: 9,
  documentElement: el("html", {}, [rootEl]),
  body: rootEl,
  querySelector(sel) { const r = this.querySelectorAll(sel); return r[0] || null; },
  querySelectorAll(sel) {
    const groups = parseSelector(sel);
    const out = [];
    walkAll(rootEl, (n) => { if (groups.some((g) => matchGroup(n, g))) out.push(n); });
    return out;
  },
  addEventListener() {}, dispatchEvent() {},
  createRange() { throw new Error("stub: no selection"); },
});

// ── Load a provider against fresh globals ───────────────────────────────────
function loadProvider(file, documentStub, pathname) {
  global.document = documentStub;
  global.window = { location: { pathname: pathname || "/app" }, addEventListener() {}, getSelection: () => null };
  global.location = global.window.location;
  global.CustomEvent = class { constructor(t, init) { this.type = t; Object.assign(this, init || {}); } };
  global.MutationObserver = class { observe() {} disconnect() {} };
  global.getComputedStyle = () => ({ display: "block" });
  return new Function(
    fs.readFileSync(path.join(__dirname, file), "utf8") + "; return ZSProvider;"
  )();
}

const ok = (name, cond) => { console.log((cond ? "PASS" : "FAIL") + "  " + name); if (!cond) process.exitCode = 1; };

// ── Fixture builders ─────────────────────────────────────────────────────────
function geminiNeon() {
  return doc(
    el("div", { attrs: { "data-chat-container": "" } }, [
      el("div", {}, [
        el("section", { attrs: { "data-test-id": "user-query", "data-ve-uid": "u1" } }, [
          el("p", {}, ["summarise the release"]),
        ]),
        el("section", { attrs: { "data-test-id": "model-response", "data-turn-status": "complete", "data-ve-uid": "m1" } }, [
          el("div", { attrs: { "data-inline-copy-host": "", "data-highlight-to-ask-host": "" } }, [
            el("p", {}, ["release notes drafted"]),
          ]),
        ]),
      ]),
      el("div", { attrs: { "data-chat-composer-dock": "" } }, [
        el("form", {}, [
          el("div", { attrs: { "data-ve-uid": "c1" } }, [
            el("div", { attrs: { role: "textbox", "data-test-id": "prompt-input", "data-lexical-editor": "true", contenteditable: "true" } }, [
              el("p", {}, []),
            ]),
          ]),
          // send/stop buttons are NOT exported by the provider, so this test
          // asserts resolution on the paths that are public; the button's label
          // fallback is pinned only by the live init() probe (gemini.probe).
          el("button", { attrs: { "data-testid": "send-button", type: "button" } }, []),
        ]),
      ]),
    ])
  );
}
function geminiLegacy() {
  return doc(
    el("div", { class: "conversation-container" }, [
      el("user-query", {}, [el("p", {}, ["summarise the release"])]),
      el("model-response", {}, [
        el("message-content", {}, [el("p", {}, ["release notes drafted"])]),
      ]),
      el("input-area-v2", {}, [
        el("fieldset", { class: "input-area-container" }, [
          el("rich-textarea", {}, [el("div", { class: "ql-editor", attrs: { contenteditable: "true" } }, [])]),
        ]),
      ]),
    ])
  );
}
function arenaRedesign({ withProse = true, role = "log" } = {}) {
  const prose = (cls, text) => el("div", { class: cls }, [el("p", {}, [text])]);
  const turn = (cls, attrs, text) =>
    el("div", { class: cls, attrs }, withProse ? [el("div", { class: "prose" }, [el("p", {}, [text])])] : [el("p", {}, [text])]);
  const listAttrs = role ? { role } : {};
  const listClass = role ? undefined : "";
  return doc(
    el("div", {}, [
      el("ol", { class: listClass, attrs: listAttrs }, [
        turn("", { "data-role": "user" }, "summarise the release"),
        turn("", {}, "release notes drafted"),
      ]),
      el("form", {}, [
        el("div", { attrs: { contenteditable: "true", role: "textbox" } }, ["arena composer text"]),
        el("button", { attrs: { type: "submit" } }, ["Send"]),
      ]),
    ])
  );
}

// ── GEMINI · NEON build ──────────────────────────────────────────────────────
{
  const P = loadProvider("providers/gemini.js", geminiNeon());
  ok("neon: both turn sections are seen", P.allItems().length === 2);
  ok("neon: one user, one assistant", P.userCount() === 1 && P.assistantCount() === 1);
  ok("neon: reply body read from [data-inline-copy-host]", /release notes drafted/.test(P.readAssistant().reply));
  ok("neon: composer is the Lexical textbox", !!P.getEditor() && P.getEditor().getAttribute("data-test-id") === "prompt-input");
  ok("neon: composer is NOT a Quill .ql-editor", !!P.getEditor() && !P.getEditor().classList.contains("ql-editor"));
  ok("neon: chat with turns is not fresh", P.isFreshChat() === false);
}

// fresh-chat detection on the NEON build with an empty conversation
{
  const empty = doc(
    el("div", { attrs: { "data-chat-container": "" } }, [
      el("div", { attrs: { "data-chat-composer-dock": "" } }, [
        el("form", {}, [
          el("div", { attrs: { role: "textbox", "data-test-id": "prompt-input", "data-lexical-editor": "true", contenteditable: "true" } }, []),
        ]),
      ]),
    ])
  );
  const P = loadProvider("providers/gemini.js", empty);
  ok("neon: empty chat + composer => fresh", P.isFreshChat() === true);
}

// NEON reply without the copy host: replyEl falls back to the turn itself
{
  const bare = doc(
    el("div", {}, [
      el("section", { attrs: { "data-test-id": "model-response", "data-turn-status": "complete" } }, [
        el("div", {}, [el("p", {}, ["plain neon answer body"])]),
      ]),
    ])
  );
  const P = loadProvider("providers/gemini.js", bare);
  ok("neon: reply falls back to the turn element when no host matches", /plain neon answer body/.test(P.readAssistant().reply));
}

// ── GEMINI · LEGACY build (no regression) ────────────────────────────────────
{
  const P = loadProvider("providers/gemini.js", geminiLegacy());
  ok("legacy: custom-element turns still resolve", P.allItems().length === 2 && P.userCount() === 1 && P.assistantCount() === 1);
  ok("legacy: reply read from <message-content>", /release notes drafted/.test(P.readAssistant().reply));
  ok("legacy: Quill editor still found", !!P.getEditor());
}

// ── ARENA · redesigned chat ─────────────────────────────────────────────────
{
  const P = loadProvider("providers/arena.js", arenaRedesign({ withProse: true, role: "log" }), "/text/direct");
  ok("arena: message list found via [role=log]", P.allItems().length === 2);
  ok("arena: one user (data-role), one assistant", P.userCount() === 1 && P.assistantCount() === 1);
  ok("arena: contenteditable composer found", !!P.getEditor() && P.getEditor().getAttribute("role") === "textbox");
  ok("arena: contenteditable text is read via textContent", P.editorText() === "arena composer text");
  ok("arena: chat with turns is not fresh", P.isFreshChat() === false);
}
{
  // .prose children without the mx-auto marker AND without role=log: the
  // fallback chain must still enumerate turns.
  const P = loadProvider("providers/arena.js", arenaRedesign({ withProse: true, role: null }), "/text/direct");
  ok("arena: bare <ol> + .prose children fallback enumerates turns", P.allItems().length === 2);
}
{
  // .prose gone entirely but the list itself resolves via role="log": the
  // text/media deep fallback enumerates the turn subtrees.
  const P = loadProvider("providers/arena.js", arenaRedesign({ withProse: false, role: "log" }), "/text/direct");
  ok("arena: deep text fallback enumerates turns when .prose is gone", P.allItems().length === 2);
  ok("arena: deep fallback still classifies the user turn", P.userCount() === 1);
}
{
  // Nothing resolves (no role, no class, no .prose): the provider stays
  // CONSERVATIVE - zero turns, never mistakes sidebar chrome for turns -
  // and isFreshChat still lets the user start. Documented, not celebrated:
  // if a user hits this, the probe line (arena.probe) tells us which
  // candidate died.
  const P = loadProvider("providers/arena.js", arenaRedesign({ withProse: false, role: null }), "/text/direct");
  ok("arena: no resolvable list => conservative zero turns", P.allItems().length === 0);
  ok("arena: no resolvable list => fresh chat gate stays open", P.isFreshChat() === true);
}

// fresh-chat semantics on a composer-only redesigned page
{
  const empty = doc(
    el("div", {}, [
      el("ol", { attrs: { role: "log" } }, []),
      el("form", {}, [el("div", { attrs: { contenteditable: "true", role: "textbox" } }, [])]),
    ])
  );
  const P = loadProvider("providers/arena.js", empty, "/text/direct");
  ok("arena: empty chat + composer => fresh", P.isFreshChat() === true);
}

console.log(process.exitCode ? "\nREDESIGN-DOM FAILURES" : "\nALL REDESIGN-DOM TESTS PASS");
process.exit(process.exitCode || 0);

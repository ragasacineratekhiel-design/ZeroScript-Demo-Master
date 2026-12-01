// Build-drift probe test (run: node test-cm-drift.js). Not shipped.
// providers/chatgpt-cm.js is a MAIN-world tap whose success depends on an
// undocumented ChatGPT expando. If a ChatGPT rebuild removes it, long commands
// silently truncate - the exact bug the tap exists to fix. The probe MUST fire
// (once) when every block lacks the expando, and MUST NOT fire when syncs work.
const fs = require("fs");

const ok = (name, cond) => { console.log((cond ? "PASS" : "FAIL") + "  " + name); if (!cond) process.exitCode = 1; };

function harness({ blocks, docImpl }) {
  const listeners = [];
  const htmlAttrs = {};
  const warns = [];
  const contentNodes = blocks.map(() => {
    const el = {
      attrs: {},
      _len: null,
      hasAttribute(n) { return n in this.attrs; },
      getAttribute(n) { return n in this.attrs ? this.attrs[n] : null; },
      setAttribute(n, v) { this.attrs[n] = String(v); },
    };
    if (docImpl) el.cmTile = { view: { state: { doc: docImpl(el) } } };
    return el;
  });
  const document = {
    hidden: false,
    addEventListener(type, fn, capture) { if (type === "zs-cm-sync") listeners.push(fn); },
    querySelectorAll(sel) { return sel === ".cm-content" ? contentNodes : []; },
    documentElement: {
      setAttribute(n, v) { htmlAttrs[n] = String(v); },
      getAttribute(n) { return htmlAttrs[n] || null; },
    },
  };
  const console_ = { warn: (...a) => warns.push(a.join(" ")) };
  const window = {};
  new Function("window", "document", "console", "setInterval", "WeakMap",
    fs.readFileSync(__dirname + "/providers/chatgpt-cm.js", "utf8"))
    (window, document, console_, () => 0, WeakMap);
  return { listeners, htmlAttrs, warns, contentNodes };
}

// Case 1: blocks present, none carry cmTile (build drifted) -> probe fires.
{
  const h = harness({ blocks: [{}, {}], docImpl: null });
  for (const fn of h.listeners) fn();
  ok("drift attribute is set when expando is gone", h.htmlAttrs["data-zs-cm-drift"] === "cmTile-expando-missing");
  ok("exactly one console warning is emitted", h.warns.length === 1);
}

// Case 2: syncs work fine -> probe stays silent.
{
  const h = harness({
    blocks: [{}],
    docImpl: () => ({ length: 5, toString: () => "abcde" }),
  });
  for (const fn of h.listeners) fn();
  ok("no drift attribute when the tap works", h.htmlAttrs["data-zs-cm-drift"] === undefined);
  ok("no warning when the tap works", h.warns.length === 0);
  ok("attribute is written", h.contentNodes[0].attrs["data-zs-cm"] === "abcde");
}

// Case 3: drift is reported ONCE, not per sync pass.
{
  const h = harness({ blocks: [{}], docImpl: null });
  for (const fn of h.listeners) fn();
  for (const fn of h.listeners) fn();
  for (const fn of h.listeners) fn();
  ok("drift reported exactly once", h.warns.length === 1);
}

console.log(process.exitCode ? "\nCM-DRIFT FAILURES" : "\nALL CM-DRIFT TESTS PASS");

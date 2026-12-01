// SPDX-License-Identifier: GPL-3.0-or-later
// providers/chatgpt-cm.js - ChatGPT CodeMirror tap (runs in the MAIN world).
//
// WHY THIS EXISTS: ChatGPT renders fenced code blocks with CodeMirror, and the
// rendered DOM is NOT the document. Two separate defects stack up:
//
//  1. There is no "\n" text node anywhere - one <div class="cm-line"> per source
//     line - so textContent returns the whole script on ONE line. (Handled in
//     providers/chatgpt.js textWithout, which terminates every .cm-line.)
//  2. Long lines are rendered PARTIALLY. Measured live 2026-08 on this very
//     conversation: a block whose document is 10040 chars over 15 lines had all
//     15 .cm-line nodes present but only 2339 chars of text in them - 7701 chars
//     missing. A second block: 10077 chars of document, 2033 rendered, and the
//     rendered text stopped mid-JSON with no closing brace. Blocks under ~4000
//     chars came out whole, which is why short commands always worked and long
//     ones "cut off" - the user saw the chip's token counter climb to ~1000,
//     drop to ~500 and freeze there while ChatGPT was visibly still generating.
//     That ~500-token ceiling IS this ~2000-char rendering cap.
//     It is NOT caused by our camouflage: revealing the block (removing
//     .zs-tool-hide / .zs-cmd-mask) and re-measuring after a layout + 800ms gave
//     the exact same 2339 chars. CodeMirror simply does not put the whole
//     document in the DOM.
//
// The full text IS available - in CodeMirror's own state. ChatGPT's build hangs
// its view off a `cmTile` expando on the .cm-content node
// (content.cmTile.view.viewState.state.doc). An expando set by page JS is
// invisible from a content script's isolated world, hence this MAIN-world tap:
// it republishes each block's true document into a DOM attribute, which IS
// shared across worlds, so providers/chatgpt.js can read it.
//
// Protocol: the isolated world dispatches a "zs-cm-sync" CustomEvent on
// document; DOM event dispatch runs listeners SYNCHRONOUSLY across worlds, so by
// the time dispatchEvent() returns, every attribute is up to date and can be read
// in the same tick. If this script is not loaded, the attribute is simply absent
// and chatgpt.js falls back to joining .cm-line nodes (correct for short blocks).
(() => {
  "use strict";
  if (window.__zsChatgptCm) return;
  window.__zsChatgptCm = true;

  const ATTR = "data-zs-cm";
  const LEN = "data-zs-cm-len";

  // Republishing a 10k-char attribute on every sample would churn the DOM (the
  // core samples the stream ~8x/s). Only write when the document actually grew
  // or changed length, tracked per node so a re-render starts clean.
  const seen = new WeakMap();

  // The view can hang off the content node directly, or off its own dom's tile.
  function viewOf(content) {
    const t = content && content.cmTile;
    if (!t) return null;
    return t.view || (t.dom && t.dom.cmTile && t.dom.cmTile.view) || null;
  }


  // Returns: "ok" (attribute fresh), "tile" (element found but the cmTile expando
  // is gone - build drift), "error" (doc readable but toString/setAttribute threw).
  function syncOne(content) {
    const v = viewOf(content);
    if (!v) return "tile";
    const st = v.state || (v.viewState && v.viewState.state);
    const doc = st && st.doc;
    if (!doc) return "tile";
    const len = doc.length;
    if (seen.get(content) === len && content.hasAttribute(ATTR)) return "ok";
    let text;
    try { text = doc.toString(); } catch { return "error"; }
    try {
      content.setAttribute(ATTR, text);
      content.setAttribute(LEN, String(len));
      seen.set(content, len);
    } catch { return "error"; }
    return "ok";
  }

  // ── Build-drift self-diagnostics ──────────────────────────────────────────
  // The cmTile/viewState/state.doc path is an undocumented ChatGPT build
  // detail. When ChatGPT ships a rebuild without it, every sync fails and long
  // commands silently truncate again — the exact failure this tap exists to
  // kill, except invisible. Detect its signature (blocks present, none
  // syncable, all missing the expando) and say so ONCE, loudly: a console
  // warning for the user/dev console plus a data attribute on <html> that the
  // isolated world can read (attributes cross worlds; window does not).
  let driftReported = false;
  function checkDrift(blocksSeen, tileMissing, synced) {
    if (driftReported || blocksSeen === 0) return;
    if (tileMissing === blocksSeen && synced === 0) {
      driftReported = true;
      try { document.documentElement.setAttribute("data-zs-cm-drift", "cmTile-expando-missing"); } catch {}
      console.warn(
        "[zs-cm] ChatGPT's CodeMirror expando was not found on any .cm-content block — " +
        "the long-code-block tap is INACTIVE and long commands may truncate. " +
        "ChatGPT likely shipped a new build; please update ZeroScript."
      );
    }
  }

  function syncAll() {
    let n = 0, blocks = 0, tileMissing = 0;
    for (const c of document.querySelectorAll(".cm-content")) {
      blocks++;
      const r = syncOne(c);
      if (r === "ok") n++;
      else if (r === "tile") tileMissing++;
    }
    checkDrift(blocks, tileMissing, n);
    return n;
  }

  document.addEventListener("zs-cm-sync", () => { try { syncAll(); } catch {} }, true);

  // A streaming block changes without anyone asking, and the isolated world only
  // syncs when it reads. That is enough for correctness, but a cheap idle sync
  // keeps the attribute warm so the very first read of a finished block is
  // already current. Skip the pass entirely while the tab is hidden - nobody can
  // read the attributes there, and a background ChatGPT tab was otherwise doing a
  // full .cm-content scan + possible 10k-char attribute writes every second for
  // the lifetime of the page.
  const tick = () => { try { if (!document.hidden) syncAll(); } catch {} };
  setInterval(tick, 1000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) tick(); });
  tick();
})();

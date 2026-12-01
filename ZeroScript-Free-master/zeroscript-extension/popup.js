// SPDX-License-Identifier: GPL-3.0-or-later
const KOFI_URL = "https://ko-fi.com/sebattfg";
const SUPPORTED_HOSTS = [
  "chat.deepseek.com", "deepseek.com", "chatgpt.com", "chat.openai.com",
  "gemini.google.com", "www.kimi.ai", "kimi.ai",
  "chat.z.ai", "chat.qwen.ai", "arena.ai", "www.meta.ai", "meta.ai",
];
const DEFAULT_AI_URL = "https://chat.deepseek.com/";

// Exact-host matcher for a tab's URL. A substring test would let
// "https://chat.deepseek.com.evil.example/" pass as the real site and route the
// "open the ZeroScript panel" message to a page that is not ZeroScript's.
function tabHost(url) {
  try { return new URL(url).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; }
}
function isSupportedUrl(url) {
  const h = tabHost(url);
  if (!h) return false;
  return SUPPORTED_HOSTS.some((host) => h === host.replace(/^www\./, ""));
}

document.getElementById("ver").textContent = `v${chrome.runtime.getManifest().version}`;

function render(s) {
  const dot = document.getElementById("dot");
  const state = document.getElementById("state");
  const tools = document.getElementById("tools");
  const servers = document.getElementById("servers");
  const list = s.servers || [];
  const up = list.filter((x) => x.alive).length;
  const mcpOk = s.connected && (s.mcpAlive || up > 0 || s.tools > 0);
  const studioOff = mcpOk && s.studio === false; // MCP up but no Studio attached
  const ok = mcpOk && !studioOff;
  dot.className = "dot " + (s.connected ? (ok ? "on" : "warn") : "");
  state.textContent = s.connected
    ? (ok ? "Connected · Roblox Studio ready"
        : studioOff ? "Studio not connected · enable the MCP server in Studio"
        : "Bridge OK · open Roblox Studio")
    : "Bridge offline";
  tools.textContent = s.connected
    ? `${s.tools || 0} tools available${s.bridgeVersion ? ` · bridge v${s.bridgeVersion}` : ""}`
    : "Run bridge.py";
  servers.textContent = s.connected
    ? list.map((x) => `${x.alive ? "●" : "○"} ${x.id} (${x.alive ? x.tools + " tools" : "down"})`).join("\n")
    : "";
}

function refresh() {
  chrome.runtime.sendMessage({ type: "status" }, (s) => {
    // The background worker may be waking up or unreachable - read lastError
    // so the failure isn't logged as an unchecked error, and skip the render.
    if (chrome.runtime.lastError) return;
    if (s) render(s);
  });
}

document.getElementById("reconnect").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "reconnect" }, () => {
    void chrome.runtime.lastError;
    setTimeout(refresh, 600);
  });
});
document.getElementById("restart").addEventListener("click", (e) => {
  e.target.textContent = "Restarting…";
  chrome.runtime.sendMessage({ type: "restart_mcp" }, () => {
    void chrome.runtime.lastError;
    e.target.textContent = "⟳ Restart Roblox server";
    setTimeout(refresh, 600);
  });
});
// ── Diagnostics ───────────────────────────────────────────────────────────
// One-click snapshot for support: everything a maintainer needs to triage a
// "it doesn't connect / Studio shows 0 tools" report, copied as plain text.
// No network calls, no personal data beyond the UA string and MCP state.
function setDiagMsg(text) {
  const el = document.getElementById("diagmsg");
  el.textContent = text;
  el.style.opacity = "1";
  setTimeout(() => { el.style.opacity = "0"; }, 2500);
}
function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text);
  }
  // Fallback for contexts where the async Clipboard API is unavailable.
  return new Promise((resolve, reject) => {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch {}
    ta.remove();
    ok ? resolve() : reject(new Error("execCommand('copy') was refused"));
  });
}
document.getElementById("copydiag").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "status" }, (s) => {
    if (chrome.runtime.lastError) {
      setDiagMsg("Background unreachable - reload the extension.");
      return;
    }
    const m = chrome.runtime.getManifest();
    const lines = [
      "ZeroScript diagnostics @ " + new Date().toISOString(),
      "extension: " + m.name + " v" + m.version,
      "bridge: " + (s && s.bridgeVersion ? "v" + s.bridgeVersion : "unknown (bridge older than 1.5.6?)"),
      "connected: " + !!(s && s.connected),
      "mcpAlive: " + !!(s && s.mcpAlive),
      "studio: " + (!s || s.studio === null ? "unknown" : s.studio),
      "studioApp: " + ((s && s.studioApp) || "-"),
      "studioProc: " + ((s && s.studioProc) || "-"),
      "tools: " + ((s && s.tools) ?? 0),
      "servers: " + ((((s && s.servers) || [])
        .map((x) => x.id + ": alive=" + x.alive + " tools=" + x.tools).join(" | ")) || "-"),
      "userAgent: " + navigator.userAgent,
    ];
    copyText(lines.join("\n"))
      .then(() => setDiagMsg("Diagnostics copied - paste them anywhere."))
      .catch((e) => setDiagMsg("Copy failed: " + ((e && e.message) || e)));
  });
});

document.getElementById("kofi").addEventListener("click", () => {
  chrome.tabs.create({ url: KOFI_URL });
});
document.getElementById("settings").addEventListener("click", () => {
  // Same mechanism as the Ko-fi button (chrome.tabs), but tries the in-page
  // panel on an already-open supported AI tab first, so opening it doesn't
  // require a conversation to already be started there.
  chrome.tabs.query({}, (tabs) => {
    if (chrome.runtime.lastError || !Array.isArray(tabs)) {
      chrome.tabs.create({ url: DEFAULT_AI_URL });
      return;
    }
    const active = tabs.find((t) => t.active && isSupportedUrl(t.url));
    const anySupported = active || tabs.find((t) => isSupportedUrl(t.url));
    if (anySupported && anySupported.id != null) {
      // The tab may be on a page whose content script isn't ready (or was just
      // discarded) - swallow the resulting rejection instead of crashing the
      // popup handler.
      Promise.resolve(chrome.tabs.sendMessage(anySupported.id, { type: "zs-open-menu" })).catch(() => {});
      chrome.tabs.update(anySupported.id, { active: true });
    } else {
      chrome.tabs.create({ url: DEFAULT_AI_URL });
    }
  });
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "zs-status") render(msg);
});
refresh();
setInterval(refresh, 2000);

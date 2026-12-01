// Static consistency guard for the extension package (run: node test-manifest.js).
// Catches the drift class that breaks an install SILENTLY:
//   1. background.js tabs.query() uses PROVIDER_URLS, but without a "tabs"
//      permission those patterns only work when host_permissions covers them.
//   2. manifest-referenced files (service worker, content scripts, CSS, icons)
//      must exist on disk - a rename with no manifest update = bricked install.
const fs = require("fs");
const path = require("path");

const ok = (name, cond) => {
  console.log((cond ? "PASS" : "FAIL") + "  " + name);
  if (!cond) process.exitCode = 1;
};

const root = __dirname;
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const bgSource = fs.readFileSync(path.join(root, "background.js"), "utf8");

// 1. PROVIDER_URLS ⊆ host_permissions (exact strings, as Chrome matches patterns).
const m = bgSource.match(/const PROVIDER_URLS =\s*\[([^\]]*)\]/);
const providerUrls = m ? [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]) : null;
ok("PROVIDER_URLS parsed out of background.js", Array.isArray(providerUrls) && providerUrls.length > 0);
const hostPerms = new Set(manifest.host_permissions || []);
for (const url of providerUrls || []) {
  ok("host_permissions covers " + url, hostPerms.has(url));
}

// 2. Every file the manifest references exists on disk.
const referenced = [];
if (manifest.background && manifest.background.service_worker) referenced.push(manifest.background.service_worker);
for (const cs of manifest.content_scripts || []) {
  referenced.push(...(cs.js || []), ...(cs.css || []));
}
for (const iconPath of Object.values(manifest.icons || {})) referenced.push(iconPath);
for (const pageIcon of Object.values((manifest.action && manifest.action.default_icon) || {})) referenced.push(pageIcon);
if (manifest.action && manifest.action.default_popup) referenced.push(manifest.action.default_popup);
for (const f of referenced) {
  ok("exists: " + f, fs.existsSync(path.join(root, f)));
}

console.log(process.exitCode ? "\nFAILURES PRESENT" : "\nALL MANIFEST GUARDS PASS");

// Consistency guard (run: node test-docs.js). Not shipped.
// Pins the invariants that pass 1/pass 2 kept breaking by hand:
//   1. version: bridge.py BRIDGE_VERSION === manifest.json "version"
//   2. docs: README's lead "New in X.Y.Z" section === manifest version
//   3. npm test chain lists exactly the suite files that exist on disk
//   4. the extension README's Diagnostics table names every suite
//   5. CODE_REVIEW.html names every suite (the report cannot drift silently)
const fs = require("fs");
const path = require("path");
const read = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");
const root = path.join(__dirname, "..");

let failed = 0;
const ok = (name, cond) => { console.log((cond ? "PASS" : "FAIL") + "  " + name); if (!cond) failed++; };

// 1) version sync
const bridge = read(path.join("..", "bridge.py"));
const mBridge = bridge.match(/BRIDGE_VERSION\s*=\s*"([\d.]+)"/);
const manifest = JSON.parse(read("manifest.json"));
ok("bridge.py exposes BRIDGE_VERSION", !!mBridge);
ok("manifest version === bridge BRIDGE_VERSION", !!mBridge && mBridge[1] === manifest.version);

// 2) docs lead with the same version
const readme = read(path.join("..", "README.md"));
const mNew = readme.match(/## New in (\d+\.\d+\.\d+)/);
ok("README leads with a versioned 'New in' section", !!mNew);
ok("README lead version === manifest version", !!mNew && mNew[1] === manifest.version);
const extReadme = read("README.md");
ok("extension README documents the suite count/files", extReadme.includes("test-parser.js"));

// 3) npm test chain === the suite files present on disk
const pkg = JSON.parse(read("package.json"));
const chain = String(pkg.scripts.test || "").split("&&").map((s) => s.trim()).filter(Boolean)
  .map((s) => s.replace(/^node\s+/, ""));
const onDisk = fs.readdirSync(__dirname).filter((f) => /^test-.*\.js$/.test(f)).sort();
ok("npm test runs every test-*.js suite on disk", JSON.stringify(chain.slice().sort()) === JSON.stringify(onDisk));
ok("npm test chain has no duplicates", new Set(chain).size === chain.length);

// 4) extension README names every suite
for (const f of onDisk) ok(`extension README names ${f}`, extReadme.includes(f));

// 5) CODE_REVIEW.html names every suite
const review = read(path.join("..", "CODE_REVIEW.html"));
for (const f of onDisk) ok(`CODE_REVIEW.html names ${f}`, review.includes(f));

// 6) CHANGELOG documents the current version
const changelog = read(path.join("..", "CHANGELOG.md"));
ok("CHANGELOG has a section for the current version", changelog.includes(`[${manifest.version}]`));

console.log(failed ? `\n${failed} DOC-GUARD FAILURES` : "\nALL DOCS-CONSISTENCY GUARDS PASS");
process.exit(failed ? 1 : 0);

// Unit tests for core/config.js (run: node test-config.js). Not shipped.
const ZS = require("./core/config.js");
const ok = (name, cond) => { console.log((cond ? "PASS" : "FAIL") + "  " + name); if (!cond) process.exitCode = 1; };

// toolCategory: namespaced tool names are split on "/" and classified by the
// final segment (the bridge prefixes some entries with the server id).
ok("bare read tool", ZS.toolCategory("script_read") === "read");
ok("namespaced read tool", ZS.toolCategory("roblox/script_read") === "read");
ok("edit tool via set", ZS.toolCategory("multi_edit") === "edit");
ok("execute_luau is edit", ZS.toolCategory("execute_luau") === "edit");
ok("screen_capture is screen", ZS.toolCategory("screen_capture") === "screen");
ok("generate_ prefix is generate", ZS.toolCategory("generate_mesh") === "generate");
ok("roblox-ish heuristic", ZS.toolCategory("search_game_tree") === "read");
ok("unknown -> tool", ZS.toolCategory("some_random_tool") === "tool");
ok("non-string input does not throw", ZS.toolCategory(undefined) === "tool");
ok("list_commands is read", ZS.toolCategory("list_commands") === "read");

// buildSystemPrompt: must never throw on hostile option types (a crash here
// takes down the bootstrap turn, the exact failure the coercions fix).
ok("buildSystemPrompt survives garbage options", (() => {
  try {
    const p = ZS.buildSystemPrompt({ siteName: 42, customPrompt: {}, providerNotes: [] });
    return typeof p === "string" && p.includes(ZS.SYS_MARKER);
  } catch { return false; }
})());
ok("buildSystemPrompt includes the resend marker only in reminders", (() => {
  const p = ZS.buildSystemPrompt({});
  return p.includes(ZS.SYS_MARKER) && !p.includes(ZS.RESEND_MARKER);
})());
ok("buildSystemPrompt hammers negative user constraints", (() => {
  const p = ZS.buildSystemPrompt({});
  return p.includes("USER INSTRUCTIONS ARE ABSOLUTE") && p.includes("EXCEPT maps");
})());

// FEEDBACK strings: the model loops on these; every reason must resolve.
ok("parseError resolves all documented reasons", (() => {
  for (const r of ["malformed", "unclosed", "luaOpener", "envelope", "toolKey", "dsml", "no-such-reason"]) {
    const s = ZS.FEEDBACK.parseError(r);
    if (typeof s !== "string" || s.length < 20) return false;
  }
  return true;
})());
ok("parseError dsml never quotes the marker literally", !ZS.FEEDBACK.parseError("dsml").includes("<|DSML|>"));
ok("unknownTool interpolates the name and the valid list",
   ZS.FEEDBACK.unknownTool("nope_tool", ["a", "b"]).includes("nope_tool") && ZS.FEEDBACK.unknownTool("nope_tool", ["a", "b"]).includes("a, b"));

// compactTools: schema walk produces one line per tool with name(args).
ok("compactTools renders name and args", (() => {
  const s = ZS.compactTools([{ name: "t1", description: "one line desc\nmore", inputSchema: { properties: { a: {}, b: {} } } }]);
  return s.includes("t1(a, b)") && s.includes("one line desc") && !s.includes("more");
})());
ok("toolsReminder carries the reminder framing", ZS.toolsReminder([{ name: "x", description: "y" }]).includes("list_commands"));

console.log(process.exitCode ? "\nCONFIG FAILURES" : "\nALL CONFIG TESTS PASS");

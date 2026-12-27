// A crash or fire draft in a county that may auto-post must say why it isn't an auto-post (post_create's hold), and
// "location" is refused when the header prints a road (2026-12-22: posts naming a road were held over that road).
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
const W = (await import("./worker.mjs")).default;
const sq = new DatabaseSync(":memory:");
function stmt(sql, args = []) { return { bind: (...a) => stmt(sql, a), _sql: sql, _args: args,
  async first() { const s = sq.prepare(sql); return (/RETURNING|^\s*SELECT/i.test(sql) ? s.get(...args) : (s.run(...args), null)) ?? null; },
  async all() { return { results: sq.prepare(sql).all(...args) }; }, async run() { sq.prepare(sql).run(...args); return {}; } }; }
const DB = { prepare: (sql) => stmt(sql), async batch(list) { for (const s of list) sq.prepare(s._sql).run(...s._args); return []; } };
const kv = new Map();
const SEEN = { async get(k) { return kv.get(k) ?? null; }, async put(k, v) { kv.set(k, String(v)); }, async delete(k) { kv.delete(k); }, async list() { return { keys: [] }; } };
globalThis.fetch = async () => new Response("{}");
const env = { DB, SEEN, MCP_SECRET: "s", AUTO_POST: "on", AUTO_POST_COUNTIES: "Pike County, KY; Cabell County, WV", DUPLICATE_POST_MINUTES: "0" };
const create = async (args, e = env) => { const r = await W.fetch(new Request("https://x/mcp", { method: "POST", headers: { Authorization: "Bearer s" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "post_create", arguments: args } }) }), e, {}); const j = await r.json(); const t = j.result.content[0].text; return j.result.isError ? "ERR " + t : JSON.parse(t); };
const post = (label, loc, place = "Pikeville, Pike County, KY", body = "Pikeville FD is responding.") => `${label} · ${loc ? loc + " · " : ""}${place} · Dec 22, 2026, 12:28 PM\n\n${body}`;
const count = () => sq.prepare("SELECT COUNT(*) AS n FROM posts").get().n;
const CRASH = "🚗 Vehicle Crash with Injuries", FIRE = "🔥 Possible Structure Fire";
await create({ text: post("⚠️ Road Closed", "US 23") }); // creates the tables
const refused = async (args, re) => { const n = count(); const r = await create(args); assert.match(String(r), re, JSON.stringify(args)); assert.equal(count(), n, "a refusal saves nothing"); };
const saved = async (args, e) => { const r = await create(args, e); assert.equal(r.state, "draft", `${JSON.stringify(args)} -> ${JSON.stringify(r)}`); return r; };

// No reason, or one that isn't on the list.
for (const label of [CRASH, FIRE, "🚗 Pedestrian Struck", "🔥 Brush Fire"]) await refused({ text: post(label, "US 119 at Cassidy Boulevard") }, /ERR .*hold set to one of/);
await refused({ text: post(CRASH, "US 119"), hold: "road" }, /hold set to one of/);
// "location" with a road printed.
for (const loc of ["US 119 at Cassidy Boulevard", "5900 block of Kellysville Road", "KY 194", "I-64 eastbound, MM 155", "Township Road 1107", "Sue Terrace"])
  await refused({ text: post(CRASH, loc), hold: "location" }, /ERR .*its header prints/);
// A road doubt filed under another reason is still a road hold.
for (const note of ["web match of Buckleys Creek", "sound-alike road", "roadmatch POSSIBLE", "road not verified", "location garbled"])
  await refused({ text: post(CRASH, "US 119"), hold: "unclear", note }, /its header prints/);
// Real reasons are saved, with the reason in the history.
const a = await saved({ text: post(CRASH, "US 119"), hold: "not_confirmed", note: "EMS dispatch only" });
assert.match(sq.prepare("SELECT note FROM post_versions WHERE post_id = ?").get(a.id).note, /hold: not_confirmed · EMS dispatch only/);
for (const hold of ["sensitive", "category", "unclear"]) await saved({ text: post(CRASH, "US 119"), hold });
for (const loc of ["", "Walmart", "Hardy Mountain area"]) await saved({ text: post(FIRE, loc), hold: "location", note: "possibly Smith Fork Road, roadmatch POSSIBLE" });
// Never asked: other kinds of post, a dry run, a county that can't auto-post, wording the Worker holds, auto-posting off.
for (const label of ["⚠️ Tree Down", "🚨 Shots Fired", "🔥 Fire Alarm"]) await saved({ text: post(label, "US 119") });
await saved({ text: post(CRASH, "US 119"), note: "dry run: would auto-post (crash_injury: MVA)" });
await saved({ text: post(CRASH, "US 119", "Whitesburg, Letcher County, KY") });
await saved({ text: post(CRASH, "US 119", undefined, "The coroner has been called.") });
await saved({ text: post(CRASH, "US 119") }, { ...env, AUTO_POST: "off" });
// An auto-post is scheduled as before; one the Worker holds itself is saved with its own answer.
assert.equal((await create({ text: post(CRASH, "US 119"), auto_post_minutes: 10 })).state, "scheduled");
assert.match((await saved({ text: post(CRASH, "US 119", "Whitesburg, Letcher County, KY"), auto_post_minutes: 10 })).held, /AUTO_POST_COUNTIES/);
console.log("holds ok");

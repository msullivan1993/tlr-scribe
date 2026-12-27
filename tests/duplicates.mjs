// post_create refuses a second post for the same kind of call on the same road and county within 30 minutes, also when
// two overlapping runs save at the same moment (2026-12-26: both scheduled a post for one crash).
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
const W = (await import("./worker.mjs")).default;
const kv = new Map();
const SEEN = { async get(k) { return kv.get(k) ?? null; }, async put(k, v) { kv.set(k, String(v)); }, async delete(k) { kv.delete(k); }, async list() { return { keys: [] }; } };
globalThis.fetch = async () => new Response("{}");
const tick = () => new Promise((r) => setTimeout(r, 0));
const sq = new DatabaseSync(":memory:");
const stmt = (sql, args = []) => ({ bind: (...a) => stmt(sql, a), _sql: sql, _args: args,
  async first() { await tick(); const s = sq.prepare(sql); return (/RETURNING|^\s*SELECT/i.test(sql) ? s.get(...args) : (s.run(...args), null)) ?? null; },
  async all() { await tick(); return { results: sq.prepare(sql).all(...args) }; }, async run() { await tick(); sq.prepare(sql).run(...args); return {}; } });
const DB = { prepare: (sql) => stmt(sql), async batch(list) { for (const s of list) sq.prepare(s._sql).run(...s._args); return []; } };
const base = { DB, SEEN, MCP_SECRET: "s", AUTO_POST: "on" };
let env = base;
function fresh(extra = {}) { // the Worker creates its tables once, so each case empties them
  for (const t of ["posts", "post_versions", "incidents"]) sq.exec(`DELETE FROM ${t}; DELETE FROM sqlite_sequence WHERE name = '${t}'`);
  env = { ...base, ...extra };
}
const call = async (name, args) => { const r = await W.fetch(new Request("https://x/mcp", { method: "POST", headers: { Authorization: "Bearer s" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), env, {}); const j = await r.json(); const t = j.result.content[0].text; return j.result.isError ? "ERR " + t : JSON.parse(t); };
const post = (label, loc, place = "Cannonsburg, Boyd County, KY") => `${label} · ${loc ? loc + " · " : ""}${place} · Dec 26, 2026, 7:44 PM\n\nCannonsburg VFD is responding.`;
const count = () => sq.prepare("SELECT COUNT(*) AS n FROM posts").get().n;
const make = (text, more = {}) => call("post_create", { text, hold: "not_confirmed", ...more });
const CRASH = "🚗 Vehicle Crash";
await call("post_list", {}); // creates the tables
const pair = async (a, b, dup, extra) => {
  fresh(extra);
  const first = await make(a); assert.ok(first.id, JSON.stringify(first));
  const second = await make(b);
  if (dup) { assert.match(String(second), /^ERR error: Nothing was saved: post 1 \(draft\)/, `${a.split("\n")[0]} | ${b.split("\n")[0]} -> ${JSON.stringify(second)}`); assert.equal(count(), 1); }
  else assert.ok(second.id, `${a.split("\n")[0]} | ${b.split("\n")[0]} -> ${second}`);
};
const at = (loc, place, label = CRASH) => post(label, loc, place);
const US60 = at("7000 block of US 60");

// The same call, worded differently by the two runs.
for (const b of [US60, at("US 60 near KY 180"), at("US Route 60"), at("US 60", "Ashland, Boyd County, KY"), at("US 60", "Boyd County, KY"), at("US 60", undefined, "🚗 Rollover Crash with Injuries"), at("KY 180 at US 60")]) await pair(US60, b, true);
await pair(at("5900 block of State Route 7"), at("OH 7"), true);
await pair(at("Township Road 268 (Hog Back Road)"), at("Hog Back Road"), true);
await pair(at("North Mayo Trail in front of Cardinal Country Store"), at("3760 North Mayo Trail"), true);
await pair(at("I-64 eastbound, MM 155"), at("I-64 westbound, MM 156"), true);
await pair(at("Greenrock Fork and KY 825"), at("Greenrock Fork"), true);
await pair(at("Elm Road", undefined, "🔥 Possible Structure Fire"), at("200 block of Elm Road", undefined, "🔥 Working House Fire"), true);

// Not the same call, or not enough to tell.
for (const b of [at("US 23"), at("US 60", "Olive Hill, Carter County, KY"), at("US 60", undefined, "🔥 Structure Fire"), at("KY 60"), at(""), at("Walmart"), at("US 23 near KY 180")]) await pair(US60, b, false);
await pair(at("KY 180 at US 60"), at("US 23 at US 60"), false); // only the cross road is shared
await pair(at("I-64 eastbound, MM 155"), at("I-64 eastbound, MM 185"), false);
await pair(at("Main Street", "Pikeville, Pike County, KY"), at("Main Street", "Elkhorn City, Pike County, KY"), false);
await pair(at("Elm Road", undefined, "🔥 Vehicle Fire"), at("Elm Road", undefined, "🔥 Structure Fire"), false);
await pair(US60, US60, false, { DUPLICATE_POST_MINUTES: "0" });

// More than 30 minutes later, or the first post was retired: a new post is fine.
fresh(); await make(US60);
sq.prepare("UPDATE posts SET created_at = created_at - 31 * 60000").run();
assert.ok((await make(US60)).id);
fresh(); await make(US60);
sq.prepare("UPDATE posts SET state = 'superseded'").run();
assert.ok((await make(US60)).id);

// Two runs saving at the same moment: one post, and the loser is told which.
for (let i = 0; i < 10; i++) {
  fresh(); await make(at("US 23", "Louisa, Lawrence County, KY"));
  const got = await Promise.all([make(US60, { auto_post_minutes: 10 }), make(at("US 60 at a car dealership"), { auto_post_minutes: 10 })]);
  assert.equal(got.filter((x) => x.id).length, 1, JSON.stringify(got));
  assert.match(String(got.find((x) => !x.id)), /post 2 \(scheduled\)/);
}
// Two different calls at the same moment are both saved.
fresh(); await make(at("US 23", "Louisa, Lawrence County, KY"));
assert.ok((await Promise.all([make(US60), make(at("KY 3"))])).every((x) => x.id));

// A draft that now meets a condition is replaced by an auto-post with the same incident_id; nothing else is.
fresh();
const inc = await call("incident_save", { title: "US 60 crash", track: "x" });
assert.ok(inc.id, JSON.stringify(inc));
await make(US60, { incident_id: inc.id });
assert.match(String(await make(US60, { incident_id: inc.id })), /^ERR error: Nothing was saved/);
const auto = await make(US60, { incident_id: inc.id, auto_post_minutes: 10 });
assert.equal(auto.state, "scheduled", JSON.stringify(auto));
assert.match(String(await make(US60, { incident_id: inc.id, auto_post_minutes: 10 })), /^ERR error: Nothing was saved: post 2 \(scheduled/);
console.log("duplicates ok");

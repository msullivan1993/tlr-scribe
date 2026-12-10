// Run-log notices: "SERIOUS NEW: <post line>" and "LOCKED NEW: <post line>" send one urgent Pushover each;
// "SERIOUS NEW: none." / "LOCKED NEW: none" (the run saying there was nothing) send nothing.
import assert from "assert";
import { DatabaseSync } from "node:sqlite";
const W = (await import("./worker.mjs")).default;
const sq = new DatabaseSync(":memory:");
function stmt(sql, args = []) { return { bind: (...a) => stmt(sql, a), _sql: sql, _args: args,
  async first() { const s = sq.prepare(sql); return (/RETURNING|^\s*SELECT/i.test(sql) ? s.get(...args) : (s.run(...args), null)) ?? null; },
  async all() { return { results: sq.prepare(sql).all(...args) }; }, async run() { sq.prepare(sql).run(...args); return {}; } }; }
const DB = { prepare: (sql) => stmt(sql), async batch(list) { for (const s of list) sq.prepare(s._sql).run(...s._args); return []; } };
const kv = new Map();
const SEEN = { async get(k) { return kv.get(k) ?? null; }, async put(k, v) { kv.set(k, String(v)); }, async delete(k) { kv.delete(k); }, async list() { return { keys: [] }; } };
const pushes = [];
globalThis.fetch = async (u, init = {}) => {
  if (new URL(String(u)).host === "api.pushover.net") { const b = new URLSearchParams(String(init.body)); pushes.push([b.get("title"), b.get("message")]); return Response.json({ status: 1 }); }
  return new Response("{}", { status: 404 });
};
const env = { DB, SEEN, MCP_SECRET: "s", PUSHOVER_TOKEN: "p", PUSHOVER_USER: "u", WEATHER: "off" };
const cron = async () => { const p = []; W.scheduled({}, env, { waitUntil: (x) => p.push(x) }); await Promise.all(p); };
const mcp = async (name, args) => { const r = await W.fetch(new Request("https://x/mcp", { method: "POST", headers: { Authorization: "Bearer s" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), env, {}); return r.json(); };

await mcp("runlog_write", { run: "main", text: "📋 RUNLOG 4:21 PM\n\nNothing posted.\n- LOCKED NEW: none. SERIOUS NEW: none." });
await mcp("runlog_write", { run: "main", text: "📋 RUNLOG 4:31 PM\n\n- Nothing LOCKED NEW. SERIOUS NEW: n/a\n- SERIOUS NEW: Nothing new" });
await cron();
assert.deepEqual(pushes, [], "a 'none' line sends nothing");

await mcp("runlog_write", { run: "main", text: "📋 RUNLOG 4:41 PM\n\n- SERIOUS NEW: 🚗 Vehicle Crash with Entrapment · US 23 · Pikeville, Pike County, KY\n- LOCKED NEW: ⚠️ Search for Missing Person · Ashland, Boyd County, KY" });
await cron();
assert.equal(pushes.length, 2, JSON.stringify(pushes));
assert.match(pushes.map((p) => p.join(" ")).join("\n"), /SERIOUS incident 🚗 Vehicle Crash with Entrapment/);
assert.match(pushes.map((p) => p.join(" ")).join("\n"), /LOCKED: do not publish ⚠️ Search for Missing Person/);
console.log("runlognotice ok");

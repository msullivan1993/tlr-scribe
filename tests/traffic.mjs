// The traffic_search connector tool: look back through saved radio traffic for a locomotive or symbol.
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
const env = { SEEN, DB, MCP_SECRET: "mcp_SECRET" };
const mcp = async (name, args) => { const r = await W.fetch(new Request("https://x/mcp", { method: "POST", headers: { Authorization: "Bearer mcp_SECRET" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), env, {}); const j = await r.json(); const t = j.result.content[0].text; return j.result.isError ? "ERR " + t : JSON.parse(t); };
await mcp("recent_items", {}); // creates the tables
const line = (ch, ref, when, text) => `🎙️ ${ch} [${ref}] · 🕒 ${when}\n📻 "${text}"`;
const batch = (...l) => `📎 CONTEXT (radio traffic, not an alert)\n\n${l.join("\n\n")}`;
const now = Date.now();
const ins = (body, agoMin, kind = "context") => sq.prepare("INSERT INTO items (kind, created_at, body, status) VALUES (?, ?, ?, 'done')").run(kind, now - agoMin * 60000, body);
const D = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const at = (agoMin) => D.format(new Date(now - agoMin * 60000));
// 3 hours ago: the EC-1 names symbol and engine together (split the way transcripts split them).
ins(batch(
  line("Louisville Metro Railroads / AAR051 LIRC Disp", "21111/51", at(181), "ALL RIGHT EC 1 NUMBER 76213 DATE 120926 LOCATION QSL 110 5 TRAIN ID M 57409 ENGINE CSXT 72 76 OPERATE"),
  line("Louisville Metro Railroads / AAR051 LIRC Disp", "21111/51", at(180), "THAT IS CORRECT 76213 OKAY AT 2007"),
  line("Louisville Metro Railroads / AAR079 NS Road", "21111/79", at(180), "NS 7276 ON THE MAIN"),
  line("Richmond VA Railroads / AAR032 CSX (SCL) Road", "51087/32", at(180), "Q 409 SOUTH 2 CSX 7276"),
), 179);
// The same call again in an overlapping batch (counted once), and a later call with the engine only.
ins(batch(
  line("Louisville Metro Railroads / AAR051 LIRC Disp", "21111/51", at(181), "ALL RIGHT EC 1 NUMBER 76213 DATE 120926 LOCATION QSL 110 5 TRAIN ID M 57409 ENGINE CSXT 72 76 OPERATE"),
  line("Louisville Metro Railroads / AAR041 LIRC Road", "21111/41", at(60), "7276 REPORTING NORTH OF QSL 101 0 MAIN TRACK"),
  line("Louisville Metro Railroads / AAR041 LIRC Road", "21111/41", at(59), "J 12 A 09 WORKS BETWEEN 107 AND 108"),
), 58);
// Too old for the default 12 hours.
ins(batch(line("Louisville Metro Railroads / AAR051 LIRC Disp", "21111/51", at(900), "TRAIN ID M 68807 ENGINE CSXT 7276")), 899);

const r = await mcp("traffic_search", { terms: ["7276"], refs: ["21111/51", "21111/41"] });
assert.equal(r.searched.matching, 2, JSON.stringify(r, null, 1));
assert.ok(r.lines.some((l) => /TRAIN ID M 57409/.test(l.text) && l.match));
assert.ok(r.lines.some((l) => /THAT IS CORRECT/.test(l.text) && !l.match), "a neighbor on the same channel");
assert.ok(!r.lines.some((l) => /NS 7276/.test(l.text)), "other channels are left out");
assert.equal(r.symbol_candidates[0].symbol, "M574-09");
assert.ok(!r.symbol_candidates.some((s) => s.symbol === "M688-07"), "older than 12 hours");
// Whole systems, a longer window, and the term written with its mark.
const r2 = await mcp("traffic_search", { terms: ["CSX 7276"], refs: ["21111/*"], hours: 24 });
assert.equal(r2.searched.matching, 4, JSON.stringify(r2.lines)); // EC-1, NS 7276, the road call, the old EC-1
assert.ok(r2.symbol_candidates.some((s) => s.symbol === "M688-07"));
// No refs: every channel; "17276" never matches "7276".
ins(batch(line("X / Y", "1/2", at(10), "CAR 17276 IN TRACK 3")), 9);
const r3 = await mcp("traffic_search", { terms: ["7276"], around_minutes: 0 });
assert.equal(r3.searched.matching, 4);
// SYMBOL_PATTERN adds a short line's symbols.
env.SYMBOL_PATTERN = "\\bJ1[0-9]A[0-9]{0,2}\\b";
const r4 = await mcp("traffic_search", { terms: ["QSL 101"], refs: ["21111/41"] });
assert.ok(r4.symbol_candidates.some((s) => s.symbol === "J12A09"), JSON.stringify(r4.symbol_candidates));
assert.match(await mcp("traffic_search", { terms: [] }), /^ERR/);
console.log("traffic ok");

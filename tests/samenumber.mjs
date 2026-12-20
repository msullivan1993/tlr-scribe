// get_work's same_number_earlier: a new alert or batch whose dispatch address has a house number lists the
// earlier lines on the same system that said that number, skipped or not, so the clear page an earlier run
// read ("666 LEWIS SUBDIVISION ROAD") is read with the garbled one being drafted (Wayne WV brush fire, 2026-12-20).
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
const env = { SEEN, DB, MCP_SECRET: "mcp_SECRET", CONTEXT: "on" };
const mcp = async (name, args) => { const r = await W.fetch(new Request("https://x/mcp", { method: "POST", headers: { Authorization: "Bearer mcp_SECRET" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), env, {}); const j = await r.json(); const t = j.result.content[0].text; return j.result.isError ? "ERR " + t : JSON.parse(t); };
await mcp("recent_items", {}); // creates the tables
const now = Date.now();
const D = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const at = (agoMin) => D.format(new Date(now - agoMin * 60000));
const ins = (body, agoMin, kind = "alert", status = "done", outcome = null) => sq.prepare("INSERT INTO items (kind, created_at, body, status, outcome) VALUES (?, ?, ?, ?, ?)").run(kind, now - agoMin * 60000, body, status, outcome);
const alert = (ch, ref, ago, text) => `🚨 ${ch} [${ref}]\n📻 "${text}"\n🕒 ${at(ago)}`;
const line = (ch, ref, ago, text) => `🎙️ ${ch} [${ref}] · 🕒 ${at(ago)}\n📻 "${text}"`;
const K = "Wayne WV Public Safety / KENOVAFDF1A — Kenova FD 1";
ins(alert(K, "54099/9901", 30, "CONTROL STATION 11600 YOU HAVE A REQUEST FOR FIRE RESPONSE 666 LEWIS SUBDIVISION ROAD BRUSH FIRE 1506"), 29, "alert", "done", "skipped: burn");
ins(`📎 CONTEXT (radio traffic, not an alert)\n\n${line("Wayne WV Public Safety / KENOVAFDF1A", "54099/9901", 28, "COPY 666 LEWIS SUBDIVISION ROAD CALLER ADVISED HE WAS BURNING CARDBOARD")}`, 27, "context", "done", "skipped");
ins(alert(K, "54099/9901", 25, "666 LEWIS SUBDIVISION ROAD BRUSH FIRE THIRD AND FINAL"), 25); // same words as the first: listed once
ins(alert("Boyd KY Public Safety / BC FIRE", "21019/1900", 26, "RESPOND 666 LEWIS ROAD STRUCTURE FIRE"), 26); // other system: left out
ins(alert(K, "54099/9901", 26, "ENGINE 666 IS EN ROUTE"), 26); // a unit number: left out
ins(alert(K, "54099/9901", 200, "666 LEWIS SUBDIVISION ROAD OLD CALL"), 200); // too old
ins(alert(K, "54099/9901", 2, "CONTROL STATION 600 REQUEST FOR MAIN POWER REFERENCE TO BRUSH FIRE 666 LOUIS SPENCE AND VISION ROAD TIME NOW 1527"), 2, "alert", "new");
ins(alert(K, "54099/9901", 1, "54 YEAR OLD MALE GENERAL MEDICAL FALL"), 1, "alert", "new");
const g = await mcp("get_work", {});
const a = g.new_alerts.find((x) => /LOUIS SPENCE/.test(x.text));
assert.ok(a.same_number_earlier, JSON.stringify(a));
const texts = a.same_number_earlier.map((x) => x.text);
assert.ok(texts.some((t) => /^CONTROL STATION 11600 .*LEWIS SUBDIVISION/.test(t)), JSON.stringify(texts));
assert.ok(texts.some((t) => /^COPY 666 LEWIS SUBDIVISION/.test(t)), "batch lines count too");
assert.ok(!texts.some((t) => /LEWIS ROAD STRUCTURE/.test(t)), "other system left out");
assert.ok(!texts.some((t) => /OLD CALL/.test(t)), "outside the look-back");
assert.ok(!texts.some((t) => /ENGINE 666/.test(t)), "unit number left out");
assert.match(a.same_number_earlier[0].outcome, /burn/);
assert.ok(!g.new_alerts.find((x) => /54 YEAR OLD/.test(x.text)).same_number_earlier, "an age is not a house number");
env.SAME_NUMBER = "off";
assert.ok(!(await mcp("get_work", {})).new_alerts.some((x) => x.same_number_earlier));
console.log("samenumber ok");

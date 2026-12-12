// The wide read around an event: traffic_search with at (a time window), and get_work's nearby_alerts
// (a radio batch lists the alerts heard during it, so an alert read before its follow-up traffic is read
// again with the transmission that names its train).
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
const env = { SEEN, DB, MCP_SECRET: "mcp_SECRET", CONTEXT: "always" };
const mcp = async (name, args) => { const r = await W.fetch(new Request("https://x/mcp", { method: "POST", headers: { Authorization: "Bearer mcp_SECRET" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), env, {}); const j = await r.json(); const t = j.result.content[0].text; return j.result.isError ? "ERR " + t : JSON.parse(t); };
await mcp("recent_items", {}); // creates the tables
const line = (ch, ref, when, text) => `🎙️ ${ch} [${ref}] · 🕒 ${when}\n📻 "${text}"`;
const batch = (...l) => `📎 CONTEXT (radio traffic, not an alert)\n\n${l.join("\n\n")}`;
const now = Date.now();
const ins = (body, agoMin, kind = "context", status = "done", outcome = null) => sq.prepare("INSERT INTO items (kind, created_at, body, status, outcome) VALUES (?, ?, ?, ?, ?)").run(kind, now - agoMin * 60000, body, status, outcome);
const D = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const at = (agoMin) => D.format(new Date(now - agoMin * 60000));
const time = (agoMin) => at(agoMin).replace(/^[A-Z][a-z]{2} \d{1,2}, /, "");
const LIRC = "Louisville Metro Railroads / AAR041 LIRC Road";
// 45 min ago: M504 enters the LIRC. 30 min ago: the emergency call, an alert read on its own ("unconfirmed").
ins(batch(line(LIRC, "21111/41", at(45), "CSXM 504 11 ENGINE 817 ENTERING THE LRC PROPERTY 110 5")), 38);
ins(`🚨 Louisville Metro Railroads / AAR041 LIRC Road [21111/41]\n📻 "EMERGENCY EMERGENCY EMERGENCY"\n🕒 ${at(30)}`, 30, "alert", "done", "unconfirmed: 'EMERGENCY EMERGENCY EMERGENCY' alone");
ins(`🚨 Richmond VA Railroads / AAR032 CSX (SCL) Road [51087/32]\n📻 "WE ARE IN EMERGENCY"\n🕒 ${at(30)}`, 30, "alert", "done", "other system");

// Window: before the follow-up batch arrives, the window is not complete.
let w = await mcp("traffic_search", { at: time(30), refs: ["21111/*"] });
assert.equal(w.window.complete, false, JSON.stringify(w.window));
assert.ok(w.lines.some((l) => l.alert && /EMERGENCY/.test(l.text)), "the alert is in the window");
assert.ok(!w.lines.some((l) => /ENTERING/.test(l.text)), "45 min ago is outside 10 min before");

// The batch with the next transmissions arrives late, unhandled.
ins(batch(
  line(LIRC, "21111/41", at(31), "SOUTH RUNNER SWITCH LINED NORMAL"),
  line(LIRC, "21111/41", at(29), "M 504 11 WE ARE IN EMERGENCY AT QSL 99"),
  line(LIRC, "21111/41", at(10), "OKAY M504 GO AHEAD AND INSPECT"),
), 1, "context", "new");
w = await mcp("traffic_search", { at: time(30), refs: ["21111/41"], before_minutes: 15 });
assert.equal(w.window.complete, true, JSON.stringify(w.window));
assert.ok(w.lines.some((l) => /IN EMERGENCY AT QSL 99/.test(l.text)), "the next transmission is read");
assert.ok(!w.lines.some((l) => /INSPECT/.test(l.text)), "20 min after is outside 10 min after");
assert.equal(w.symbol_candidates[0].symbol, "M504-11", JSON.stringify(w.symbol_candidates));
const wt = await mcp("traffic_search", { at: time(30), terms: ["504"], refs: ["21111/*"], after_minutes: 25 });
assert.ok(wt.lines.some((l) => /INSPECT/.test(l.text) && l.match), "terms mark lines in the window");
assert.match(await mcp("traffic_search", { at: "noon-ish" }), /^ERR/);

// get_work: the late batch lists the emergency alert heard during it (same system only), with its outcome.
const g = await mcp("get_work", {});
const b = g.new_context[0];
assert.ok(b.nearby_alerts && b.nearby_alerts.length === 1, JSON.stringify(b.nearby_alerts));
assert.match(b.nearby_alerts[0].text, /EMERGENCY EMERGENCY/);
assert.match(b.nearby_alerts[0].outcome, /unconfirmed/);
// Off by setting, and off by default without CONTEXT=always.
env.NEARBY_ALERTS = "off";
assert.ok(!(await mcp("get_work", {})).new_context[0].nearby_alerts);
delete env.NEARBY_ALERTS; env.CONTEXT = "on";
assert.ok(!(await mcp("get_work", {})).new_context[0].nearby_alerts);
console.log("window ok");

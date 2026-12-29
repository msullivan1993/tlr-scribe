import { DatabaseSync } from "node:sqlite";
const W = (await import("./worker.mjs")).default;
const sq = new DatabaseSync(":memory:");
// Minimal D1 shim
function stmt(sql, args = []) {
  return {
    bind: (...a) => stmt(sql, a),
    _sql: sql, _args: args,
    async first() { const s = sq.prepare(sql); const r = /RETURNING|^\s*SELECT/i.test(sql) ? s.get(...args) : (s.run(...args), null); return r ?? null; },
    async all() { const s = sq.prepare(sql); return { results: s.all(...args) }; },
    async run() { sq.prepare(sql).run(...args); return { success: true }; },
  };
}
const DB = { prepare: (sql) => stmt(sql), async batch(list) { const out = []; for (const s of list) { if (/RETURNING|^\s*SELECT/i.test(s._sql)) out.push({ results: sq.prepare(s._sql).all(...s._args) }); else { sq.prepare(s._sql).run(...s._args); out.push({ success: true }); } } return out; } };
const kv = new Map();
const SEEN = { async list({prefix=""}={}) { return { keys: [...kv.keys()].filter(k=>k.startsWith(prefix)).map(name=>({name})), list_complete: true }; }, async get(k) { return kv.get(k) ?? null; }, async put(k, v) { kv.set(k, String(v)); }, async delete(k) { kv.delete(k); } };
// SHORT RUNS: get_work hands out at most RUN_MAX_ITEMS (urgent first), and a run log with work
// still waiting starts the next run at once.
import assert from "node:assert/strict";
const fired = [];
const env = { DB, SEEN, MCP_SECRET: "s3cret", TLR_SECRET: "t", STREETS: "off", RUN_MAX_ITEMS: "3", CLAUDE_FIRE_URL: "https://fire.example/x", CLAUDE_FIRE_TOKEN: "k" };
globalThis.fetch = async (u) => { if (String(u).startsWith("https://fire.example")) { fired.push(String(u)); return new Response("{}", { status: 200 }); } throw new Error("no network in test: " + u); };
const call = async (method, params, id = 1) => {
  const res = await W.fetch(new Request("https://x/mcp/s3cret", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) }), env, {});
  return res.status === 202 ? null : await res.json();
};
const tool = async (name, args) => { const r = await call("tools/call", { name, arguments: args }); const t = r.result.content[0].text; return r.result.isError ? t : JSON.parse(t); };
await call("initialize", { protocolVersion: "2025-06-18" });
await tool("get_work", {}); // creates tables
const now = Date.now();
for (let i = 0; i < 5; i++) sq.prepare("INSERT INTO items (kind, call_id, created_at, status, body, urgent) VALUES ('context', ?1, ?2, 'new', ?3, ?4)").run("c" + i, now + i, "📎 CONTEXT batch " + i, i === 4 ? 2 : 0);
const w = await tool("get_work", {});
const ids = w.new_context.map((c) => c.text.slice(-7));
assert.equal(ids.length, 3);
assert.ok(ids.includes("batch 4"), "a batch with an urgent line comes first even though it is newest");
assert.equal(w.more_waiting, true);
assert.deepEqual(ids, [...ids].sort(), "handed over in time order");
await tool("mark", { items: w.new_context.map((c) => ({ id: c.id, outcome: "context: done" })) });
kv.set("run:kind", "main"); kv.set("run:started", String(Date.now() - 60000));
await tool("runlog_write", { run: "main", text: "Did things." });
assert.ok(fired.length >= 1, "next run started right away because work is waiting");
// Tones-only alerts (unreadable transcript) ride along without counting toward RUN_MAX_ITEMS.
sq.prepare("UPDATE items SET status = 'done' WHERE status = 'new'").run();
const t0 = Date.now() + 100;
for (let i = 0; i < 4; i++) sq.prepare("INSERT INTO items (kind, call_id, created_at, status, body) VALUES ('alert', ?1, ?2, 'new', ?3)").run("t" + i, t0 + i, (i % 2 ? "🚨 Cabell / EMS\n📻 \"(tones were sent, but the transcript was unreadable: empty)\"" : "🚨 Cabell / EMS\n📻 \"(tones were sent; no transcript came through within 2 minutes)\""));
for (let i = 0; i < 4; i++) sq.prepare("INSERT INTO items (kind, call_id, created_at, status, body) VALUES ('alert', ?1, ?2, 'new', ?3)").run("a" + i, t0 + 10 + i, "🚨 Cabell / Fire\n📻 \"MVA WITH INJURY " + i + "\"");
const w2 = await tool("get_work", {});
assert.equal(w2.new_alerts.length, 7, "4 tones-only (both wordings) + 3 counted alerts");
assert.equal(w2.new_alerts.filter((x) => /MVA/.test(x.text)).length, 3);
assert.equal(w2.more_waiting, true, "the fourth real alert still waits");
const w3 = await tool("get_work", { max_items: 10 });
assert.equal(w3.new_alerts.length, 8);
assert.equal(w3.more_waiting, false);
// PAGES FIRST: a crash or fire page is read before batches that only have a keyword, whatever came in first, and
// before routine EMS pages; a channel named "Fire" does not make a page a fire page (Floyd KY crash 2026-12-21).
{
  sq.prepare("UPDATE items SET status = 'done'").run();
  const b = Date.now() + 5000;
  const add = (kind, key, body, urgent) => sq.prepare("INSERT INTO items (kind, call_id, created_at, status, body, urgent) VALUES (?1, ?2, ?3, 'new', ?4, ?5)").run(kind, key, b, body, urgent);
  add("context", "pf1", "📎 CONTEXT keyword one", 1);
  add("alert", "pf2", "🚨 Test / Fire\n📻 \"CHEST PAIN 200 MAIN STREET\"", 0);
  add("context", "pf3", "📎 CONTEXT keyword two", 1);
  add("alert", "pf4", "🚨 Test / Dispatch\n📻 \"REPORT OF A SINGLE VEHICLE 46 US 23 TRUCK HITS A GUARDRAIL\"", 0);
  add("alert", "pf5", "🚨 Test / Dispatch\n📻 \"MVA WITH INJURY STATE ROUTE 7\"", 0);
  add("context", "pf6", "📎 CONTEXT rollover", 2);
  add("alert", "pf7", "🚨 Test / Dispatch\n📻 \"WORKING FIRE\"", 1);
  const got = async (n) => { const g = await tool("get_work", { max_items: n }); return [...g.new_alerts, ...g.new_context].sort((x, y) => x.id - y.id).map((x) => x.text); };
  assert.deepEqual(await got(1), ["🚨 Test / Dispatch\n📻 \"WORKING FIRE\""]);
  const three = await got(3);
  assert.ok(three.some((t) => /VEHICLE 46/.test(t)) && three.some((t) => /MVA/.test(t)) && three.some((t) => /WORKING/.test(t)));
  assert.ok((await got(4)).some((t) => /rollover/.test(t)), "then the batch with an urgent line");
  const five = await got(5);
  assert.ok(five.some((t) => /keyword one/.test(t)) && !five.some((t) => /CHEST PAIN/.test(t)), "the rest in time order");
}
// CUSTODY FIRST: with a shooting open, a batch with a custody line on its county's channels, or a state police channel,
// is read first even behind a long backlog; other counties, earlier lines and other incident types change nothing.
{
  sq.prepare("UPDATE items SET status = 'done'").run();
  const at = (minAgo) => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).formatToParts(new Date(Date.now() - minAgo * 60000)).map((x) => [x.type, x.value])); return `${p.month} ${p.day}, ${p.hour}:${p.minute} ${p.dayPeriod}`; };
  const batch = (ch, minAgo, text) => `📎 CONTEXT (radio traffic, not an alert)\n\n🎙️ ${ch} [1/2] · 🕒 ${at(minAgo)}\n📻 "${text}"`;
  const add = (body, urgent = 0) => Number(sq.prepare("INSERT INTO items (kind, created_at, status, body, urgent) VALUES ('context', ?1, 'new', ?2, ?3)").run(Date.now(), body, urgent).lastInsertRowid);
  const open = (type) => Number(sq.prepare("INSERT INTO incidents (created_at, updated_at, title, track) VALUES (?1, ?1, ?2, 'Channels: SO44DSP')").run(Date.now() - 14 * 60000, `${type} · US 52 and County Road 144 · Fayette Township, Lawrence County, OH`).lastInsertRowid);
  for (let i = 0; i < 40; i++) add(batch("Lawrence OH Public Safety / SO44DSP", 12, "ROUTINE TRAFFIC NUMBER " + i), i < 5 ? 2 : 1);
  const other = add(batch("Pike OH Public Safety / SO66DISP", 3, "WE HAVE ONE IN CUSTODY"));
  const early = add(batch("Lawrence OH Public Safety / SO44DSP", 60, "ONE FEMALE IN CUSTODY"));
  const so = add(batch("Lawrence OH Public Safety / SO44DSP", 3, "DISREGARD THEY HAVE HIM IN CUSTODY NOW"));
  const osp = add(batch("Ohio State Highway Patrol / PORTSMTH", 4, "52 AND 141 FELONY STOP"));
  const got = async (n) => (await tool("get_work", { max_items: n })).new_context;
  assert.ok(!(await got(2)).some((c) => c.id >= other), "no shooting open: the usual order");
  const crash = open("Vehicle Crash");
  assert.ok(!(await got(2)).some((c) => c.id >= other), "an open crash does not move custody traffic");
  const inc = open("Shots Fired");
  const two = await got(2);
  assert.deepEqual(two.map((c) => c.id), [so, osp], "the county line and the trooper's stop come first");
  assert.equal(two[0].custody_lines[0].incident_id, inc);
  assert.match(two[0].custody_lines[0].text, /IN CUSTODY NOW/);
  const more = await got(10);
  assert.ok(!more.some((c) => c.id === other || c.id === early), "another county and a line from before the call wait their turn");
  assert.ok(more.filter((c) => !c.custody_lines).length === 8);
  sq.prepare("UPDATE incidents SET status = 'ended' WHERE id IN (?1, ?2)").run(inc, crash);
  assert.ok(!(await got(2)).some((c) => c.id === so), "back to the usual order once it ends");
}
console.log("shortruns ok");

// MODULE HINTS: items whose text needs modules/mile-markers.md carry hints ["mile marker"]; others carry none.
{
  const base = Date.now() + 1e6;
  const texts = {
    "64 EASTBOUND AT THE 181 TWO VEHICLES": true,
    "MVA I-64 WESTBOUND MILE MARKER 172": true,
    "CRASH ON THE 185 EXIT RAMP": true,
    "TREE DOWN ABOUT 2 MILES UP RITTER HOLLOW": true,
    "UNITS RESPOND ROUTE 23 MM 12": true,
    "181 YARD IN THE MEDIAN": true,
    "STRUCTURE FIRE 1200 WINCHESTER AVENUE": false,
    "CHEST PAIN AT THE 2 STORY HOUSE ON MAIN STREET": false,
  };
  sq.prepare("UPDATE items SET status = 'done'").run();
  let n = 0;
  for (const t of Object.keys(texts)) sq.prepare("INSERT INTO items (kind, call_id, created_at, status, body, urgent) VALUES ('alert', ?1, ?2, 'new', ?3, 0)").run("h" + n, base + n++, t);
  const wh = await tool("get_work", { max_items: 20 });
  assert.equal(wh.new_alerts.length, Object.keys(texts).length);
  for (const a of wh.new_alerts) assert.equal(!!(a.hints && a.hints.includes("mile marker")), texts[a.text], "hint for: " + a.text);
  assert.ok(!("hints" in wh.new_alerts.find((a) => a.text.startsWith("STRUCTURE"))), "no empty hints field");
}
console.log("module hints ok");

// CONTEXT=always: radio traffic is bundled with no alert at all (railroad profile);
// CONTEXT=on still needs an alert; CONTEXT_URGENT_WORDS replaces the urgent-context list.
import { DatabaseSync } from "node:sqlite";
const W = (await import("./worker.mjs")).default;
function setup() {
  const sq = new DatabaseSync(":memory:");
  function stmt(sql, args = []) { return { bind: (...a) => stmt(sql, a), _sql: sql, _args: args,
    async first() { const s = sq.prepare(sql); return (/RETURNING|^\s*SELECT/i.test(sql) ? s.get(...args) : (s.run(...args), null)) ?? null; },
    async all() { return { results: sq.prepare(sql).all(...args) }; }, async run() { sq.prepare(sql).run(...args); return {}; } }; }
  const DB = { prepare: (sql) => stmt(sql), async batch(list) { for (const s of list) sq.prepare(s._sql).run(...s._args); return []; } };
  const kv = new Map();
  const SEEN = { async get(k) { return kv.get(k) ?? null; }, async put(k, v) { kv.set(k, String(v)); }, async delete(k) { kv.delete(k); }, async list() { return { keys: [] }; } };
  return { sq, DB, SEEN, kv };
}
const now = Date.now();
const calls = [
  { callId: 11, timestamp: now - 3 * 60000, talkgroupLabel: "AAR096", talkgroupRef: 96, systemRef: 51087, systemLabel: "Richmond VA", transcript: "CSX Q four oh four departing Acca north end with eighty loads ten empties" },
  { callId: 12, timestamp: now - 2 * 60000, talkgroupLabel: "AAR032", talkgroupRef: 32, systemRef: 51087, systemLabel: "Richmond VA", transcript: "Dispatcher this is CSX three one oh five we are in emergency at milepost forty" },
];
globalThis.fetch = async (u) => {
  if (String(u).includes("/api/public/v1/transcripts")) return new Response(JSON.stringify({ results: calls }), { status: 200 });
  return new Response("no", { status: 500 });
};
const t = setup();
async function run(extra) {
  // One database for every case (the Worker creates its tables once per process); start each case empty.
  for (const tb of ["items", "ctx_calls"]) { try { t.sq.exec(`DELETE FROM ${tb}`); } catch {} }
  for (const k of [...t.kv.keys()]) t.kv.delete(k);
  const env = { DB: t.DB, SEEN: t.SEEN, MCP_SECRET: "s", TLR_SECRET: "t", TLR_HOST: "https://tlr", TLR_API_KEY: "k",
    POLL: "on", POLL_KEYWORDS: "derailment", CONTEXT_EVERY_MINUTES: "1", WEATHER: "off", ...extra };
  await new Promise((res) => { const p = []; W.scheduled({}, env, { waitUntil: (x) => p.push(x) }); Promise.all(p).then(res); });
  return t.sq.prepare("SELECT kind, urgent, body FROM items").all();
}
function check(ok, msg) { if (!ok) { console.error("FAIL:", msg); process.exit(1); } console.log("ok:", msg); }

const on = await run({ CONTEXT: "on" });
check(on.length === 0, "CONTEXT=on with no alert saves no radio traffic");

const always = await run({ CONTEXT: "always" });
check(always.length === 1 && always[0].kind === "context", "CONTEXT=always saves one radio batch with no alert");
check(/Q four oh four/.test(always[0].body) && /in emergency/.test(always[0].body), "both lines are in the batch");
check(/\[51087\/96\]/.test(always[0].body), "lines carry system/talkgroup refs");
check(!always[0].urgent, "railroad emergency is not urgent under the public-safety list");

const custom = await run({ CONTEXT: "always", CONTEXT_URGENT_WORDS: "\\b(IN EMERGENCY|DERAIL\\w*)\\b" });
check(custom.length === 1 && custom[0].urgent, "CONTEXT_URGENT_WORDS makes the emergency line urgent");

const bad = await run({ CONTEXT: "always", CONTEXT_URGENT_WORDS: "(" });
check(bad.length === 1, "a broken CONTEXT_URGENT_WORDS regex falls back to the built-in list");

// Talkgroup lists take "<system ref>/<talkgroup ref>" pairs and "<system ref>/*".
calls.push({ callId: 13, timestamp: now - 60000, talkgroupLabel: "AAR041 LIRC Road", talkgroupRef: 41, systemRef: 21111, systemLabel: "Louisville", transcript: "EC one number twelve proceed from QSL ninety eight to the South Louisville yard limit" });
const pair = await run({ CONTEXT: "always", CONTEXT_TALKGROUPS: "21111/41" });
check(pair.length === 1 && /QSL ninety eight/.test(pair[0].body) && !/Q four oh four/.test(pair[0].body), "CONTEXT_TALKGROUPS pair 21111/41 keeps only that channel");
const whole = await run({ CONTEXT: "always", CONTEXT_TALKGROUPS: "51087/*" });
check(whole.length === 1 && /Q four oh four/.test(whole[0].body) && !/QSL/.test(whole[0].body), "CONTEXT_TALKGROUPS 51087/* keeps that system only");

// Over CONTEXT_MAX_LINES: catch-up batches in the same minute (CONTEXT_CATCHUP_BATCHES, default 4).
const over = await run({ CONTEXT: "always", CONTEXT_MAX_LINES: "2" });
check(over.length === 2 && !t.kv.get("ctx:backlog"), "3 lines with 2 per batch: two batches at once, no backlog");
check(/Q four oh four/.test(over[0].body) && /QSL ninety eight/.test(over[1].body), "oldest lines in the first batch");
// More than CATCHUP x MAX: the rest waits, and the next minute bundles again.
const over1 = await run({ CONTEXT: "always", CONTEXT_MAX_LINES: "1", CONTEXT_CATCHUP_BATCHES: "2" });
check(over1.length === 2 && t.kv.get("ctx:backlog") === "1", "over CATCHUP x MAX sets the backlog flag");

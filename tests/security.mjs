// Safety limits the Worker enforces on its own: CSRF, AUTO_POST switch, minimum delay, caps, token fallback, signed images.
import assert from "assert";
import { DatabaseSync } from "node:sqlite";
import fs from "fs";
const W = (await import("./worker.mjs")).default;
const sq = new DatabaseSync(":memory:");
function stmt(sql, args = []) { return { bind: (...a) => stmt(sql, a), _sql: sql, _args: args,
  async first() { const s = sq.prepare(sql); return (/RETURNING|^\s*SELECT/i.test(sql) ? s.get(...args) : (s.run(...args), null)) ?? null; },
  async all() { return { results: sq.prepare(sql).all(...args) }; }, async run() { sq.prepare(sql).run(...args); return {}; } }; }
const DB = { prepare: (sql) => stmt(sql), async batch(list) { for (const s of list) sq.prepare(s._sql).run(...s._args); return []; } };
const kv = new Map();
const SEEN = { async get(k) { return kv.get(k) ?? null; }, async put(k, v) { kv.set(k, String(v)); }, async delete(k) { kv.delete(k); }, async list() { return { keys: [] }; } };
let photoUrl = null, published = 0;
globalThis.fetch = async (u, init = {}) => {
  u = String(u);
  if (u.startsWith("https://graph.facebook.com/")) {
    const params = new URLSearchParams(init.body || u.split("?")[1] || "");
    if (u.includes("/photos")) { photoUrl = params.get("url"); published++; return new Response(JSON.stringify({ id: "x", post_id: "P_" + published })); }
    if (u.includes("/feed")) { published++; return new Response(JSON.stringify({ id: "P_" + published })); }
    return new Response(JSON.stringify({ permalink_url: "https://fb/x", message: "" }));
  }
  return new Response("PNG");
};
const base = { DB, SEEN, MCP_SECRET: "s", DUPLICATE_POST_MINUTES: "0", FB_PAGE_ID: "PAGE", FB_PAGE_TOKEN: "tok", IMAGE_KEY: "imgkey", IMAGE_BASE: "https://img.example/map.png", REVIEW_TOKEN: "rt", TLR_SECRET: "t" };
let env = { ...base };
const mcp = async (name, args) => { const r = await W.fetch(new Request("https://x/mcp", { method: "POST", headers: { Authorization: "Bearer s" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), env, {}); const j = await r.json(); const t = j.result.content[0].text; return j.result.isError ? "ERR " + t : JSON.parse(t); };
const cron = () => new Promise((res) => { const p = []; W.scheduled({}, { ...env, POLL: "off" }, { waitUntil: (x) => p.push(x) }); Promise.all(p).then(res); });
const footer = "\n\nInformation is from live scanner transcriptions.\n🎧 Listen live ➜ scanner.example.com";
const T = (s) => `🔥 Structure Fire · ${s}\nMain Street · Nov 27, 2026, 3:00 AM\n\nCrews are responding.` + footer;

// 1. AUTO_POST off (default): a scheduled request becomes a draft
let c = await mcp("post_create", { text: T("A"), auto_post_minutes: 0.001 });
assert.equal(c.state, "draft");
// 2. AUTO_POST on: minimum delay is AUTO_POST_DELAY_MINUTES (5)
env = { ...base, AUTO_POST: "on" };
c = await mcp("post_create", { text: T("B"), auto_post_minutes: 0.001 });
assert.equal(c.state, "scheduled");
const at = sq.prepare("SELECT auto_post_at, created_at FROM posts WHERE id = ?").get(c.id);
assert.ok(at.auto_post_at - at.created_at >= 5 * 60000 - 10);
// 3. caps: 2 per hour; the third due auto-post becomes a draft
env = { ...base, AUTO_POST: "on", AUTO_POST_MAX_PER_HOUR: "2" };
const ids = [c.id, (await mcp("post_create", { text: T("C"), auto_post_minutes: 5, image: { e: "🔥", l1: "FIRE", mode: "town", q: "Ashland, KY" } })).id, (await mcp("post_create", { text: T("D"), auto_post_minutes: 5 })).id];
// Caps only: give every scheduled post a map point (the map requirement is tests/mapfill.mjs).
sq.prepare("UPDATE posts SET image = json_set(COALESCE(image, '{\"l1\":\"FIRE\"}'), '$.lat', '38.4', '$.lon', '-82.6') WHERE state = 'scheduled'").run();
sq.prepare("UPDATE posts SET auto_post_at = 0 WHERE state = 'scheduled'").run();
await cron();
const states = ids.map((id) => sq.prepare("SELECT state FROM posts WHERE id = ?").get(id).state);
assert.deepEqual(states.sort(), ["draft", "published", "published"]);
// 3b. an ACTIVE storm doubles the caps (4 an hour, 2 used); a tracker only "watching" does not.
for (const [status, want] of [["watching", ["draft", "draft"]], ["ACTIVE since 7:05 PM", ["published", "published"]]]) {
  await mcp("storm_save", { text: `🌩️ STORM · ${status}` });
  const more = [];
  for (const x of ["S1", "S2"]) more.push((await mcp("post_create", { text: T(x + status), auto_post_minutes: 5 })).id);
  sq.prepare("UPDATE posts SET auto_post_at = 0, image = json_set(COALESCE(image, '{\"l1\":\"FIRE\"}'), '$.lat', '38.4', '$.lon', '-82.6') WHERE state = 'scheduled'").run();
  await cron();
  assert.deepEqual(more.map((id) => sq.prepare("SELECT state FROM posts WHERE id = ?").get(id).state), want);
}
await mcp("storm_save", { text: "" });
// 4. signed image URL sent to Facebook: no key, has sig, and the image Worker accepts it
assert.ok(photoUrl && !photoUrl.includes("imgkey") && /[?&]sig=[0-9a-f]{40}/.test(photoUrl), photoUrl);
const iw = fs.readFileSync("../imageworker/src/index.js", "utf8");
const authSrc = iw.slice(iw.indexOf("async function authorized"), iw.indexOf("export default {"));
const { authorized } = await import("data:text/javascript," + encodeURIComponent(authSrc + "\nexport { authorized };"));
const pu = new URL(photoUrl);
assert.equal(await authorized(pu.searchParams, { IMAGE_KEY: "imgkey" }), true);
pu.searchParams.set("q", "somewhere else"); assert.equal(await authorized(pu.searchParams, { IMAGE_KEY: "imgkey" }), false);
assert.equal(await authorized(new URLSearchParams("key=imgkey&q=x"), { IMAGE_KEY: "imgkey", IMAGE_REQUIRE_SIG: "on" }), false);
// 5. CSRF: no X-Scribe header, wrong content type, or cross-site -> 403
const rv = (path, body, headers) => W.fetch(new Request("https://x/review/api/" + path, { method: body ? "POST" : "GET", headers: { Cookie: "scribe_review=rt", ...headers }, body: body ? JSON.stringify(body) : undefined }), env, {});
const draft = sq.prepare("SELECT id, version FROM posts WHERE state = 'draft' LIMIT 1").get();
assert.equal((await rv("publish", { id: draft.id, version: draft.version }, { "Content-Type": "text/plain" })).status, 403);
assert.equal((await rv("publish", { id: draft.id, version: draft.version }, { "Content-Type": "text/plain", "X-Scribe": "1" })).status, 403);
assert.equal((await rv("publish", { id: draft.id, version: draft.version }, { "Content-Type": "application/json", "X-Scribe": "1", "Sec-Fetch-Site": "cross-site" })).status, 403);
assert.equal((await rv("list", null, {})).status, 403);
assert.equal((await rv("list", null, { "X-Scribe": "1" })).status, 200);
// 6. REVIEW_TOKEN is ignored once Access is configured (unless REVIEW_TOKEN_FALLBACK=on)
env = { ...base, ACCESS_TEAM: "team", ACCESS_AUD: "aud" };
assert.notEqual((await rv("list", null, { "X-Scribe": "1" })).status, 200);
env = { ...base, ACCESS_TEAM: "team", ACCESS_AUD: "aud", REVIEW_TOKEN_FALLBACK: "on" };
assert.equal((await rv("list", null, { "X-Scribe": "1" })).status, 200);
// 7. talker-alias labels are sanitised
const src = fs.readFileSync("worker.mjs", "utf8");
assert.ok(src.includes('.replace(/[^A-Za-z0-9 .\\/-]/g, "")'));
// 8. live-edit size check: a relabel plus an UPDATE near the end is two small changes, not one big one
fs.writeFileSync("cle_w.mjs", src + "\nexport { checkLiveEdit };");
const { checkLiveEdit } = await import("./cle_w.mjs");
const body = "Units are responding to a crash with a possible entrapment. " + "The caller reported a vehicle off the road with one occupant who may be trapped. ".repeat(5);
const live = `🚗 Possible Entrapment · Dry Ridge Road, Boyd County, KY\n📍 Dry Ridge Road · 🕒 Nov 27, 2026, 12:30 PM\n\n${body}\n\n🔄 UPDATE 12:35 PM: Units on scene.` + footer;
checkLiveEdit({}, live, live.replace("Possible Entrapment", "Crash with Injuries").replace(footer, "\n🔄 UPDATE 12:55 PM: The driver was freed." + footer));
assert.throws(() => checkLiveEdit({}, live, "🚗 Other\n" + "x".repeat(1500) + footer));
fs.unlinkSync("cle_w.mjs");
// 9. auto-post content gate: death, LOCKED or phone wording, or a draft-only county, keeps it a draft (at create and when due)
env = { ...base, AUTO_POST: "on", AUTO_POST_DRAFT_ONLY_COUNTIES: "Raleigh County, WV; Adams County, OH" };
const C = (h, b) => `🚗 Vehicle Crash · Main Street · ${h} · Nov 30, 2026, 7:00 AM\n\n${b}` + footer;
assert.equal((await mcp("post_create", { text: C("Beaver, Raleigh County, WV", "Crews responded."), auto_post_minutes: 5 })).state, "draft");
assert.equal((await mcp("post_create", { text: C("Ashland, Boyd County, KY", "The coroner was requested."), auto_post_minutes: 5 })).state, "draft");
assert.equal((await mcp("post_create", { text: C("Ashland, Boyd County, KY", "Call 606-555-0100 for details."), auto_post_minutes: 5 })).state, "draft");
const ok = await mcp("post_create", { text: C("Ashland, Boyd County, KY", "Ashland FD responded to a crash at 13th Street."), auto_post_minutes: 5 });
assert.equal(ok.state, "scheduled");
sq.prepare("UPDATE posts SET text = ?, auto_post_at = 0 WHERE id = ?").run(C("Ashland, Boyd County, KY", "UPDATE 7:04 AM: One person is deceased."), ok.id);
await cron();
assert.equal(sq.prepare("SELECT state FROM posts WHERE id = ?").get(ok.id).state, "draft");
// 9a. AUTO_POST_COUNTIES: only listed counties may auto-post
env = { ...base, AUTO_POST: "on", AUTO_POST_COUNTIES: "Boyd County, KY; Scioto County, OH" };
assert.equal((await mcp("post_create", { text: C("Beaver, Raleigh County, WV", "Crews responded to a crash."), auto_post_minutes: 5 })).state, "draft");
assert.equal((await mcp("post_create", { text: C("Ashland, Boyd County, KY", "Crews responded to a crash on Winchester Avenue."), auto_post_minutes: 5 })).state, "scheduled");
// 9b. an old incident never auto-posts: a draft from 2 hours ago touched by new traffic stays a draft
env = { ...base, AUTO_POST: "on" };
const old = await mcp("post_create", { text: C("Ashland, Boyd County, KY", "Crews responded."), incident_id: 777, hold: "not_confirmed" });
sq.prepare("UPDATE posts SET created_at = ? WHERE id = ?").run(Date.now() - 2 * 3600000, old.id);
const again = await mcp("post_create", { text: C("Ashland, Boyd County, KY", "Crews responded. UPDATE: cleared."), incident_id: 777, auto_post_minutes: 5 });
assert.equal(again.state, "draft");
assert.ok(/older than 60/.test(again.held), JSON.stringify(again));
sq.prepare("INSERT INTO incidents (id, created_at, updated_at, title) VALUES (778, ?1, ?1, 'Fresh crash')").run(Date.now());
assert.equal((await mcp("post_create", { text: C("Ashland, Boyd County, KY", "Fresh crash."), incident_id: 778, auto_post_minutes: 5 })).state, "scheduled");
const ghost = await mcp("post_create", { text: C("Ashland, Boyd County, KY", "Another crash."), incident_id: 99999, auto_post_minutes: 5 });
assert.equal(ghost.state, "draft");
assert.ok(/not found/.test(ghost.held), JSON.stringify(ghost));
// 10. an auto-post's push is normal priority even when urgent, and links to the post so it can be held
let push = null;
const realFetch = globalThis.fetch;
globalThis.fetch = async (u, init = {}) => { if (String(u).includes("pushover")) { push = new URLSearchParams(init.body); return new Response("{}"); } return realFetch(u, init); };
env = { ...base, AUTO_POST: "on", PUSHOVER_TOKEN: "pt", PUSHOVER_USER: "pu", REVIEW_URL: "https://review.example" };
const ent = await mcp("post_create", { text: C("Ashland, Boyd County, KY", "Crews responded to a crash with entrapment.").replace("Vehicle Crash", "Vehicle Crash with Entrapment"), auto_post_minutes: 5 });
assert.equal(ent.state, "scheduled");
assert.ok(!push.get("priority") || push.get("priority") === "0", push.get("priority"));
assert.equal(push.get("url"), `https://review.example/review#post-${ent.id}`);
await mcp("post_create", { text: C("Ashland, Boyd County, KY", "Crews responded to a crash with entrapment.").replace("Vehicle Crash", "Vehicle Crash with Entrapment"), hold: "not_confirmed" });
assert.equal(push.get("priority"), "1");
globalThis.fetch = realFetch;
console.log("security ok");

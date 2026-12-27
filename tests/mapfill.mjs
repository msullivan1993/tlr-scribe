// Map image safety net: a post_create without an image (or with missing lines) gets one filled from the header;
// an auto-post with no saved map point becomes a draft when it comes due.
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
let found = true, seen = [], fb = [];
globalThis.fetch = async (u, init = {}) => {
  u = new URL(String(u));
  if (u.pathname === "/locate") {
    seen.push([u.searchParams.get("q"), u.searchParams.get("mode"), u.searchParams.get("l3")]);
    return Response.json(found ? { found: true, lat: 38.4, lon: -82.4, name: "x", source: "Mapbox", mode: u.searchParams.get("mode"), county: "Cabell County, WV", checked: true }
      : { found: false, area_only: true, lat: 38.4, lon: -82.4, name: "Huntington", mode: "town", county: "Cabell County, WV", checked: true });
  }
  if (u.host === "graph.facebook.com") { fb.push(u.pathname + " " + String(init.body || "")); return Response.json({ id: "P_1", post_id: "P_1" }); }
  return new Response("{}");
};
const env = { DB, SEEN, AUTO_POST: "on", MCP_SECRET: "s", DUPLICATE_POST_MINUTES: "0", REVIEW_TOKEN: "rt", TLR_SECRET: "t", IMAGE_KEY: "ik", IMAGE_BASE: "https://img.example/map.png", FB_PAGE_ID: "PAGE", FB_PAGE_TOKEN: "tok" };
const mcp = async (name, args) => { const r = await W.fetch(new Request("https://x/mcp", { method: "POST", headers: { Authorization: "Bearer s" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), env, {}); const j = await r.json(); const t = j.result.content[0].text; return j.result.isError ? "ERR " + t : JSON.parse(t); };
const img = (id) => JSON.parse(sq.prepare("SELECT image FROM posts WHERE id = ?").get(id).image || "null");
const foot = "\n\nUnits responding.\n\nInformation is from live scanner transcriptions and may not be complete or accurate.";
const cases = [
  ["🚗 Vehicle Crash · 5900 block of Kellysville Road · Kellysville, Mercer County, WV · Nov 30, 2026, 7:24 PM", { e: "🚗", l1: "VEHICLE CRASH", l2: "Kellysville Road", l3: "Kellysville, Mercer Co, WV", mode: "block", q: "5900 Kellysville Road, Kellysville, WV" }],
  ["🚗 Vehicle Crash with Injuries · 0-100 block of County Road 450 (Grandview Avenue) · Perry Township, Lawrence County, OH · Nov 30, 2026, 4:54 PM", { e: "🚗", l1: "VEHICLE CRASH", l2: "Injuries reported", l3: "Perry Twp, Lawrence Co, OH", mode: "block", q: "100 County Road 450, Lawrence County, OH" }],
  ["🚗 Pedestrian Struck · Cabell-Huntington Health Department, 703 7th Avenue · Huntington, Cabell County, WV · Nov 30, 2026, 1:50 PM", { e: "🚗", l1: "PEDESTRIAN STRUCK", l2: "7th Avenue", l3: "Huntington, Cabell Co, WV", mode: "pin", q: "703 7th Avenue, Huntington, WV" }],
  ["🚗 Vehicle Crash · Creig Road at WV 152 · Wayne, Wayne County, WV · Nov 30, 2026, 3:01 PM", { e: "🚗", l1: "VEHICLE CRASH", l2: "Creig Road and WV 152", l3: "Wayne, Wayne Co, WV", mode: "pin", q: "Creig Road and WV 152, Wayne, WV" }],
  ["🚗 Vehicle Crash · US 23 near McDonalds · Westwood, Boyd County, KY · Nov 30, 2026, 7:39 PM", { e: "🚗", l1: "VEHICLE CRASH", l2: "US 23", l3: "Westwood, Boyd Co, KY", mode: "road", q: "US 23, Westwood, KY" }],
  ["🚗 Vehicle Crash · I-64 eastbound, MM 155 · Olive Hill, Carter County, KY · Nov 30, 2026, 5:32 PM", { e: "🚗", l1: "VEHICLE CRASH", l2: "I-64 EB, MM 155", l3: "Olive Hill, Carter Co, KY", mode: "town", q: "Olive Hill, Carter County, KY" }],
  ["⚠️ Tree Down · Morgan Township, Scioto County, OH · Nov 30, 2026, 9:15 AM", { e: "⚠️", l1: "TREE DOWN", l3: "Morgan Twp, Scioto Co, OH", mode: "county", q: "Scioto County, OH" }],
];
for (const [h, want] of cases) {
  const c = await mcp("post_create", { text: h + foot, hold: "not_confirmed" });
  const got = img(c.id); delete got.lat; delete got.lon;
  assert.deepEqual(got, want, h);
  assert.match(c.image, /filled by the Worker/);
}
// Storm roundups and plain test headers get nothing.
const s = await mcp("post_create", { text: "🌩️ Storm Roundup · Boyd County, KY · Nov 30, 2026, 9:00 PM" + foot });
assert.equal(img(s.id), null);
// The scribe's own lines win; only the missing ones are filled.
const p = await mcp("post_create", { text: cases[0][0] + foot, hold: "not_confirmed", image: { l1: "VEHICLE CRASH", l2: "Possible entrapment", mode: "road", lat: "37.3", lon: "-80.9" } });
assert.deepEqual(img(p.id), { e: "🚗", l1: "VEHICLE CRASH", l2: "Possible entrapment", l3: "Kellysville, Mercer Co, WV", mode: "road", lat: "37.3", lon: "-80.9" });
// A draft created without an image (images off at the time) gets one on its next update.
sq.prepare("UPDATE posts SET image = NULL WHERE id = ?").run(s.id);
const d = await mcp("post_create", { text: cases[3][0] + foot, hold: "not_confirmed" });
sq.prepare("UPDATE posts SET image = NULL WHERE id = ?").run(d.id);
await mcp("post_update", { id: d.id, version: 1, text: cases[3][0] + foot + "\nUPDATE 3:10 PM: Crews on scene." });
assert.equal(img(d.id).q, "Creig Road and WV 152, Wayne, WV");
// Auto-post with a map point publishes; without one it is warned at create and held as a draft when due.
const a1 = await mcp("post_create", { text: cases[0][0] + foot, auto_post_minutes: 5 });
assert.equal(a1.state, "scheduled"); assert.equal(a1.map_warning, undefined);
found = false;
const a2 = await mcp("post_create", { text: cases[4][0] + foot, auto_post_minutes: 5 });
assert.equal(a2.state, "scheduled"); assert.match(a2.map_warning, /map point not found/);
sq.prepare("UPDATE posts SET auto_post_at = 0 WHERE id IN (?, ?)").run(a1.id, a2.id);
await new Promise((res) => { const q = []; W.scheduled({}, { ...env, POLL: "off" }, { waitUntil: (x) => q.push(x) }); Promise.all(q).then(res); });
const st = (id) => sq.prepare("SELECT state FROM posts WHERE id = ?").get(id).state;
assert.equal(st(a1.id), "published"); assert.equal(st(a2.id), "draft");
assert.ok(sq.prepare("SELECT note FROM post_versions WHERE post_id = ? ORDER BY version DESC").get(a2.id).note.includes("map point not found"));
// IMAGE_MAP=off: the photo URL Facebook fetches asks the image Worker for the text-only image; default keeps the map.
const photoOf = () => decodeURIComponent(fb.filter((x) => x.includes("/photos")).pop() || "");
assert.ok(photoOf().includes("map.png") && !photoOf().includes("map=off"), photoOf());
found = true;
const a3 = await mcp("post_create", { text: cases[0][0] + foot, auto_post_minutes: 5 });
sq.prepare("UPDATE posts SET auto_post_at = 0 WHERE id = ?").run(a3.id);
await new Promise((res) => { const q = []; W.scheduled({}, { ...env, POLL: "off", IMAGE_MAP: "off" }, { waitUntil: (x) => q.push(x) }); Promise.all(q).then(res); });
assert.equal(st(a3.id), "published");
assert.match(photoOf(), /map=off/); assert.ok(!photoOf().includes("shape="));
const a4 = await mcp("post_create", { text: cases[0][0] + foot, auto_post_minutes: 5 });
sq.prepare("UPDATE posts SET auto_post_at = 0 WHERE id = ?").run(a4.id);
await new Promise((res) => { const q = []; W.scheduled({}, { ...env, POLL: "off", IMAGE_SHAPE: "tall" }, { waitUntil: (x) => q.push(x) }); Promise.all(q).then(res); });
assert.match(photoOf(), /shape=tall/); assert.ok(!photoOf().includes("map=off"));
// IMAGE_MAP=none: text-only publish (feed, no photo), and a post with no map point is still held as a draft.
const none = { ...env, POLL: "off", IMAGE_MAP: "none" };
const a5 = await mcp("post_create", { text: cases[0][0] + foot, auto_post_minutes: 5 });
found = false;
const a6 = await mcp("post_create", { text: cases[0][0] + foot, auto_post_minutes: 5 });
assert.match(a6.map_warning, /map point not found/);
found = true;
sq.prepare("UPDATE posts SET auto_post_at = 0 WHERE id IN (?, ?)").run(a5.id, a6.id);
const nPhotos = fb.filter((x) => x.includes("/photos")).length, nFeed = fb.filter((x) => x.includes("/feed")).length;
await new Promise((res) => { const q = []; W.scheduled({}, none, { waitUntil: (x) => q.push(x) }); Promise.all(q).then(res); });
assert.equal(st(a5.id), "published"); assert.equal(st(a6.id), "draft");
assert.equal(fb.filter((x) => x.includes("/photos")).length, nPhotos);
assert.equal(fb.filter((x) => x.includes("/feed")).length, nFeed + 1);
const lst = await (await W.fetch(new Request("https://x/review/api/list", { headers: { cookie: "scribe_review=rt", "X-Scribe": "1" } }), none, {})).json();
assert.equal(lst.images, "none");
// Weather banner data: NWS watches the Worker saw, and the bot's storm tracker.
const wl0 = await (await W.fetch(new Request("https://x/review/api/list", { headers: { cookie: "scribe_review=rt", "X-Scribe": "1" } }), env, {})).json();
assert.equal(wl0.weather, null); assert.equal(wl0.storm, null);
kv.set("wx:latest", "Adams County, OH: level 1, Severe Thunderstorm Watch (until 2:00 AM)");
await mcp("storm_save", { text: "🌩️ STORM · watching\n4:22 PM | Ross County, OH | Glen Highway | tree down | open\n5:01 PM | Scioto County, OH | State Route 335 | rock in road | cleared" });
const wl = await (await W.fetch(new Request("https://x/review/api/list", { headers: { cookie: "scribe_review=rt", "X-Scribe": "1" } }), env, {})).json();
assert.match(wl.weather, /Severe Thunderstorm Watch/);
assert.equal(wl.storm.calls, 2); assert.match(wl.storm.status, /watching/);
console.log("mapfill ok");

// Traffic camera pictures (CAMERA_IMAGES=on): the Worker picks the ODOT camera next to an Ohio post's map point on the
// same road, saves it with the post, signs it into the image URL while fresh, and leaves it out otherwise.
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

const PIC = "https://itscameras.dot.state.oh.us/images/D09/US-52_Burlington.jpg";
const markers = { CameraMarkers: [
  { Id: "336", Latitude: 38.41215, Longitude: -82.53125, Location: "US-52 at Burlington-Macedonia Rd, D09-030", Cameras: [{ Direction: "View", SmallURL: PIC, LargeURL: PIC }] },
  { Id: "1233", Latitude: 38.41423, Longitude: -82.52212, Location: "US-52 at Walmart Way, D09-038", Cameras: [{ Direction: "View", SmallURL: "https://itscameras.dot.state.oh.us:443/images/D09/US-52_Walmart_Way.jpg", LargeURL: "https://itscameras.dot.state.oh.us:443/images/D09/US-52_Walmart_Way.jpg" }] },
  { Id: "1189", Latitude: 38.4428, Longitude: -82.4061, Location: "SR-7 at SR-243/Bradrick Rd, D09-033", Cameras: [{ Direction: "View", LargeURL: "https://itscameras.dot.state.oh.us/images/D09/SR-7_at_SR-243.jpg" }] },
  { Id: "9", Latitude: 38.4125, Longitude: -82.5313, Location: "Elsewhere cam", Cameras: [{ Direction: "View", LargeURL: "https://evil.example/x.jpg" }] },
] };
let listCalls = 0, picOk = true, picAge = 0, answer = null;
globalThis.fetch = async (u, init = {}) => {
  u = new URL(String(u));
  if (u.host === "api.ohgo.com") { listCalls++; return Response.json(markers); }
  if (u.host === "publicapi.ohgo.com") { listCalls++; assert.equal(init.headers.Authorization, "APIKEY k1"); return Response.json({ results: [{ latitude: 38.41215, longitude: -82.53125, location: "US-52 at Burlington-Macedonia Rd, D09-030", cameraViews: [{ direction: "View", largeUrl: PIC }] }] }); }
  if (u.host === "itscameras.dot.state.oh.us") return picOk ? new Response("jpg", { headers: { "Content-Type": "image/jpeg", "Last-Modified": new Date(Date.now() - picAge).toUTCString() } }) : new Response("no", { status: 404 });
  if (u.pathname === "/locate") return Response.json(answer);
  return new Response("{}");
};
const env = { DB, SEEN, MCP_SECRET: "s", DUPLICATE_POST_MINUTES: "0", REVIEW_TOKEN: "rt", TLR_SECRET: "t", IMAGE_KEY: "ik", IMAGE_BASE: "https://img.example/map.png", CAMERA_IMAGES: "on" };
const mcp = async (name, args, e = env) => { const r = await W.fetch(new Request("https://x/mcp", { method: "POST", headers: { Authorization: "Bearer s" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), e, {}); const j = await r.json(); const t = j.result.content[0].text; return j.result.isError ? "ERR " + t : JSON.parse(t); };
const img = (id) => JSON.parse(sq.prepare("SELECT image FROM posts WHERE id = ?").get(id).image);
const found = (lat, lon, mode = "pin") => ({ found: true, lat, lon, name: "x", source: "Census", mode, county: "Lawrence County, OH", checked: true });
const base = { e: "🚗", l1: "VEHICLE CRASH", l3: "Burlington, Lawrence Co, OH", mode: "pin", q: "US 52 and Burlington Macedonia Road, Burlington, OH" };

// At the intersection: the Burlington camera (same road), saved with its name, credit and pick time.
answer = found(38.4122, -82.5309);
const a = await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: base });
assert.equal(img(a.id).cam, PIC); assert.equal(img(a.id).camn, "US-52 at Burlington-Macedonia Rd, D09-030"); assert.equal(img(a.id).camc, "ODOT");
assert.match(a.image, /traffic camera: US-52 at Burlington-Macedonia Rd.*m from the map point, same road/);
assert.equal(listCalls, 1);
// The list is kept: a second post doesn't fetch it again. ":443" is dropped from picture URLs; a foreign host is never kept.
const list = JSON.parse(kv.get("cams:ohgo"));
assert.equal(list.length, 3); assert.ok(list.every((c) => !c[3].includes(":443") && c[3].startsWith("https://itscameras.")));

// The published image URL carries the camera (signed), not its name or time; the review route draws it too.
const { 0: row } = (await (await W.fetch(new Request("https://x/review/api/list", { headers: { Cookie: "scribe_review=rt", "X-Scribe": "1" } }), env, {})).json()).draft;
assert.equal(row.image.cam, PIC);
let seenImg = null;
const env2 = { ...env, IMAGE_WORKER: { fetch: async (req) => { seenImg = new URL(req.url); return new Response("png", { headers: { "Content-Type": "image/png" } }); } } };
await W.fetch(new Request("https://x/review/api/image?" + new URLSearchParams(img(a.id)), { headers: { Cookie: "scribe_review=rt" } }), env2, {});
assert.equal(seenImg.searchParams.get("cam"), PIC); assert.equal(seenImg.searchParams.get("camc"), "ODOT");
assert.equal(seenImg.searchParams.get("camn"), "US-52 at Burlington-Macedonia Rd"); assert.equal(seenImg.searchParams.get("camt"), null); assert.ok(seenImg.searchParams.get("sig"));
// Too old (past CAMERA_MAX_AGE_MINUTES), cameras off, or IMAGE_MAP=off: the URL has no camera (the map is drawn).
for (const [e, im] of [[env2, { ...img(a.id), camt: String(Math.floor(Date.now() / 60000) - 200) }], [{ ...env2, CAMERA_IMAGES: "off" }, img(a.id)], [{ ...env2, IMAGE_MAP: "off" }, img(a.id)]]) {
  await W.fetch(new Request("https://x/review/api/image?" + new URLSearchParams(im), { headers: { Cookie: "scribe_review=rt" } }), e, {});
  assert.equal(seenImg.searchParams.get("cam"), null);
}

// 200 m down US 52 from a camera, no cross street: same road, so the nearer camera on it.
answer = found(38.4138, -82.5243);
const b = await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: { ...base, q: "US 52, Burlington, OH" } });
assert.match(img(b.id).cam, /Walmart_Way/);
// The same spot on another road (a side street 200 m away): no camera.
const c = await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: { ...base, q: "100 Township Road 255, Burlington, OH" } });
assert.equal(img(c.id).cam, undefined); assert.doesNotMatch(c.image || "", /camera/);
// An exact point at the camera's corner on an unnamed road still takes it (under 100 m); a block does not.
answer = found(38.4126, -82.5306);
assert.equal(img((await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: { ...base, q: "Some Lane, Burlington, OH" } })).id).cam, PIC);
answer = found(38.4126, -82.5306, "block");
assert.equal(img((await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: { ...base, mode: "block", q: "100 block of Some Lane, Burlington, OH" } })).id).cam, undefined);
// Route forms: "State Route 7" matches "SR-7", "Route 243" too.
answer = found(38.4430, -82.4070);
assert.match(img((await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: { ...base, q: "State Route 7, Chesapeake, OH" } })).id).cam, /SR-7/);
// Road-only and town maps, a death, or another state: no camera.
answer = found(38.4122, -82.5309, "road");
assert.equal(img((await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: { ...base, mode: "road" } })).id).cam, undefined);
answer = found(38.4122, -82.5309);
assert.equal(img((await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: { ...base, l2: "Fatal crash" } })).id).cam, undefined);
assert.equal(img((await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: { ...base, l3: "Kenova, Wayne Co, WV" } })).id).cam, undefined);
// Camera down or frozen: the map, and the scribe is told why.
picOk = false;
const d = await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: base });
assert.equal(img(d.id).cam, undefined); assert.match(d.image, /traffic camera .* is not usable \(answered 404[^)]*\): the map is used/);
picOk = true; picAge = 2 * 3600000;
assert.match((await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: base })).image, /not updated since/);
picAge = 0;

// post_update: the same camera keeps its pick time; cam "off" keeps the map; a moved point drops the camera.
const t0 = img(a.id).camt;
const u1 = await mcp("post_update", { id: a.id, version: 1, text: "🚗 Vehicle Crash · X\nY\nZ", image: { l2: "Two vehicles" } });
assert.equal(img(a.id).camt, t0); assert.equal(img(a.id).cam, PIC);
await mcp("post_update", { id: a.id, version: u1.version, text: "🚗 Vehicle Crash · X\nY\nZZ", image: { cam: "off" } });
assert.equal(img(a.id).cam, "off");
const e2 = await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: base });
answer = found(38.5, -82.7);
await mcp("post_update", { id: e2.id, version: 1, text: "🚗 Vehicle Crash · X\nY\nZ", image: { q: "US 52 and Something Road, Ironton, OH" } });
assert.equal(img(e2.id).cam, undefined); assert.equal(img(e2.id).camt, undefined);

// Cameras off: nothing picked, the list never fetched. With OHGO_API_KEY the documented API is used.
const before = listCalls;
answer = found(38.4122, -82.5309);
assert.equal(img((await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: base }, { ...env, CAMERA_IMAGES: "off" })).id).cam, undefined);
assert.equal(listCalls, before);
kv.delete("cams:ohgo");
assert.equal(img((await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: base }, { ...env, OHGO_API_KEY: "k1" })).id).cam, PIC);
assert.equal(listCalls, before + 1);
// A road map found from a business address beside US 52 (post 1512, 2026-12-16): the header's "US 52" matches the
// Walmart Way camera 100 m away; the same road map from a road name alone gets none.
kv.delete("cams:ohgo");
answer = found(38.41335, -82.52246, "road");
const w = await mcp("post_create", { text: "🚗 Vehicle Crash · US 52 westbound near Wendy's · Fayette Township, Lawrence County, OH · Dec 16, 2026, 7:24 PM\nY", image: { ...base, mode: "road", q: "380 county road 410", l2: "Two vehicles, no injuries" } });
assert.match(img(w.id).cam, /Walmart_Way/);
assert.equal(img((await mcp("post_create", { text: "🚗 Vehicle Crash · US 52 westbound · Fayette Township, Lawrence County, OH · Dec 16, 2026, 7:24 PM\nY", image: { ...base, mode: "road", q: "US 52, Burlington, OH" } })).id).cam, undefined);
// A live post that went out with its camera picture (Fayette Township crash, 2026-12-18): the bot's image changes
// are skipped, so the photo on Facebook is never swapped for a newer frame or the map. Published past the max age
// (the map went out), the bot may change the image as before.
answer = found(38.4122, -82.5309);
const lp = await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: base });
const lpImg = sq.prepare("SELECT image FROM posts WHERE id = ?").get(lp.id).image;
sq.prepare("UPDATE posts SET state = 'published', published_at = ?, fb_id = '1_2' WHERE id = ?").run(Date.now(), lp.id);
const lu = await mcp("post_update", { id: lp.id, version: 1, text: "🚗 Vehicle Crash · X\nY", image: { l2: "Injuries", q: "US 52 and Something Road, Ironton, OH" } });
assert.match(lu.image, /image NOT changed: .*traffic camera picture/);
assert.equal(sq.prepare("SELECT image FROM posts WHERE id = ?").get(lp.id).image, lpImg);
const old = { ...JSON.parse(lpImg), camt: String(Math.floor(Date.now() / 60000) - 200) };
sq.prepare("UPDATE posts SET image = ? WHERE id = ?").run(JSON.stringify(old), lp.id);
const lu2 = await mcp("post_update", { id: lp.id, version: 1, text: "🚗 Vehicle Crash · X\nY", image: { l2: "Injuries" } });
assert.doesNotMatch(String(lu2.image || ""), /NOT changed/);
console.log("cameras ok");

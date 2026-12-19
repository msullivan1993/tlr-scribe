// Landmark cameras (CAMERA_LANDMARKS, 2026-12-19): a post naming a landmark (the Ashland-Coal Grove bridges) gets the
// named camera whatever the road rule. In the camera's own state it is used; from another state (a Kentucky call) it
// is only offered: the map goes out until the owner picks the camera on the review page.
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

const PIC = "https://itscameras.dot.state.oh.us/images/D09/US-52_Ashland_Bridge.jpg";
const markers = { CameraMarkers: [
  { Id: "1", Latitude: 38.4985, Longitude: -82.6440, Location: "US-52 at Ashland Bridge, D09-012", Cameras: [{ Direction: "View", LargeURL: PIC }] },
  { Id: "2", Latitude: 38.4122, Longitude: -82.5309, Location: "US-52 at Burlington-Macedonia Rd, D09-030", Cameras: [{ Direction: "View", LargeURL: "https://itscameras.dot.state.oh.us/images/D09/US-52_Burlington.jpg" }] },
] };
let answer = null;
globalThis.fetch = async (u) => {
  u = new URL(String(u));
  if (u.host === "api.ohgo.com") return Response.json(markers);
  if (u.host === "itscameras.dot.state.oh.us") return new Response(new Uint8Array(3000), { headers: { "Content-Type": "image/jpeg", "Last-Modified": new Date().toUTCString() } });
  if (u.pathname === "/locate") return Response.json(answer);
  return new Response("{}");
};
const LM = "12th Street Bridge; 13th Street Bridge; Simeon Willis; Ben Williamson => Ashland Bridge";
let seenImg = null;
const env = { DB, SEEN, MCP_SECRET: "s", REVIEW_TOKEN: "rt", TLR_SECRET: "t", IMAGE_KEY: "ik", IMAGE_BASE: "https://img.example/map.png", CAMERA_IMAGES: "on", CAMERA_LANDMARKS: LM,
  IMAGE_WORKER: { fetch: async (req) => { seenImg = new URL(req.url); if (seenImg.pathname === "/locate") return Response.json(answer); return new Response("png", { headers: { "Content-Type": "image/png" } }); } } };
const mcp = async (name, args, e = env) => { const r = await W.fetch(new Request("https://x/mcp", { method: "POST", headers: { Authorization: "Bearer s" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), e, {}); const j = await r.json(); const t = j.result.content[0].text; return j.result.isError ? "ERR " + t : JSON.parse(t); };
const rv = async (path, body, e = env) => { const r = await W.fetch(new Request("https://x/review/api/" + path, { method: body ? "POST" : "GET", headers: { Cookie: "scribe_review=rt", "X-Scribe": "1", "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), e, {}); return [r.status, await r.json().catch(() => null)]; };
const row = (id) => sq.prepare("SELECT * FROM posts WHERE id = ?").get(id);
const img = (id) => JSON.parse(row(id).image);
const drawn = async (id) => { seenImg = null; await W.fetch(new Request("https://x/review/api/image?" + new URLSearchParams(img(id)), { headers: { Cookie: "scribe_review=rt" } }), env, {}); return seenImg.searchParams.get("cam"); };
const found = (lat, lon, mode = "road", county = "Boyd County, KY") => ({ found: true, lat, lon, name: "x", source: "Census", mode, county, checked: true });
const ky = { e: "⚠️", l1: "PERSON ON BRIDGE", l3: "Ashland, Boyd Co, KY", mode: "road", q: "13th Street, Ashland, KY" };
const kyText = "⚠️ Police Activity · 13th St. bridge · Ashland, Boyd County, KY · Dec 19, 2026, 1:30 AM\n\nAshland police are on the 13th St. bridge for a man climbing on the bridge.";

// A Kentucky call on the 13th Street bridge (road-only map, not on US 52): the bridge camera is OFFERED, not used.
answer = found(38.4810, -82.6390);
const a = await mcp("post_create", { text: kyText, image: ky });
assert.equal(img(a.id).cam, PIC); assert.equal(img(a.id).camo, "1");
assert.match(a.image, /OFFERED to the owner/);
assert.equal(await drawn(a.id), null, "an offered camera is never drawn");
// The bot's next update keeps the offer as it is.
const u1 = await mcp("post_update", { id: a.id, version: 1, text: kyText + "\n\nUPDATE: Officers are talking with the man.", image: { l2: "Officers on scene" } });
assert.equal(img(a.id).camo, "1"); assert.equal(img(a.id).cam, PIC);
// The owner takes it up (Use live camera): drawn from now, and the bot's updates keep it used.
let [st, out] = await rv("camera", { id: a.id, version: row(a.id).version, action: "live" });
assert.equal(st, 200, JSON.stringify(out));
assert.equal(img(a.id).camo, undefined); assert.equal(await drawn(a.id), PIC);
await mcp("post_update", { id: a.id, version: row(a.id).version, text: kyText + "\n\nUPDATE: The man is off the bridge.", image: { l2: "Man off the bridge" } });
assert.equal(img(a.id).camo, undefined); assert.equal(await drawn(a.id), PIC);

// Grabbing a frame on an offered draft uses that frame (the offer is taken up).
const b = await mcp("post_create", { text: kyText, image: ky });
assert.equal(img(b.id).camo, "1");
[st, out] = await rv("camera", { id: b.id, version: row(b.id).version, action: "grab" });
assert.equal(st, 200, JSON.stringify(out)); assert.equal(img(b.id).camo, undefined); assert.equal(img(b.id).camf, out.grabbed);

// An Ohio call naming the bridge ("Twelfth Street Bridge", Coal Grove side): the camera's own state, so it is used.
answer = found(38.4975, -82.6450, "road", "Lawrence County, OH");
const c = await mcp("post_create", { text: "🚗 Vehicle Crash · Twelfth Street Bridge · Coal Grove, Lawrence County, OH · Dec 19, 2026, 1:30 AM\n\nCoal Grove FD is responding.", image: { e: "🚗", l1: "VEHICLE CRASH", l3: "Coal Grove, Lawrence Co, OH", mode: "road", q: "Park Avenue, Coal Grove, OH" } });
assert.equal(img(c.id).cam, PIC); assert.equal(img(c.id).camo, undefined);
// "=> option" offers it in every state.
const e2 = { ...env, CAMERA_LANDMARKS: LM + " => option" };
const c2 = await mcp("post_create", { text: "🚗 Vehicle Crash · 12th St Bridge · Coal Grove, Lawrence County, OH · Dec 19, 2026, 1:30 AM\n\nY", image: { e: "🚗", l1: "VEHICLE CRASH", l3: "Coal Grove, Lawrence Co, OH", mode: "road", q: "Park Avenue, Coal Grove, OH" } }, e2);
assert.equal(img(c2.id).camo, "1");

// No landmark named, a point far from the camera (another town's 12th Street), a death, or no setting: no camera.
answer = found(38.4810, -82.6390);
assert.equal(img((await mcp("post_create", { text: "⚠️ Police Activity · Winchester Avenue · Ashland, Boyd County, KY · Dec 19, 2026, 1:30 AM\n\nY", image: ky })).id).cam, undefined);
answer = found(38.4190, -82.4450, "road", "Cabell County, WV");
assert.equal(img((await mcp("post_create", { text: "⚠️ Police Activity · 12th Street Bridge · Huntington, Cabell County, WV · Dec 19, 2026, 1:30 AM\n\nY", image: { ...ky, l3: "Huntington, Cabell Co, WV" } })).id).cam, undefined);
answer = found(38.4810, -82.6390);
assert.equal(img((await mcp("post_create", { text: kyText, image: { ...ky, l2: "Coroner called" } })).id).cam, undefined);
assert.equal(img((await mcp("post_create", { text: kyText, image: ky }, { ...env, CAMERA_LANDMARKS: "" })).id).cam, undefined);

// A live post that went out with the map while the camera was only offered is not locked: the bot may change its image.
const lp = await mcp("post_create", { text: kyText, image: ky });
sq.prepare("UPDATE posts SET state = 'published', published_at = ?, fb_id = '1_2' WHERE id = ?").run(Date.now(), lp.id);
const lu = await mcp("post_update", { id: lp.id, version: 1, text: kyText + "\n\nZ", image: { l2: "Officers on scene" } });
assert.doesNotMatch(String(lu.image || ""), /NOT changed/);
console.log("landmarkcam ok");

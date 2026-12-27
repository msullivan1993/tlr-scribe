// Camera frame picker (review page): grab a frame, pick it, publish it as the exact picture (sent as the file, not a
// URL), and on a live post add a frame or the map as a second photo while the first stays (with a saved copy, and
// the copy put back when Facebook drops the first photo).
import assert from "assert";
import { DatabaseSync } from "node:sqlite";
const W = (await import("./worker.mjs")).default;
const sq = new DatabaseSync(":memory:");
function stmt(sql, args = []) { return { bind: (...a) => stmt(sql, a), _sql: sql, _args: args,
  async first() { const s = sq.prepare(sql); return (/RETURNING|^\s*SELECT/i.test(sql) ? s.get(...args) : (s.run(...args), null)) ?? null; },
  async all() { return { results: sq.prepare(sql).all(...args) }; }, async run() { sq.prepare(sql).run(...args); return {}; } }; }
const DB = { prepare: (sql) => stmt(sql), async batch(list) { for (const s of list) sq.prepare(s._sql).run(...s._args); return []; } };
// KV that keeps binary values like Cloudflare's (get(k, "arrayBuffer")).
const kv = new Map();
const SEEN = {
  async get(k, type) { const v = kv.get(k); if (v == null) return null; if (type === "arrayBuffer") return v instanceof ArrayBuffer ? v : new TextEncoder().encode(v).buffer; return v instanceof ArrayBuffer ? new TextDecoder().decode(v) : v; },
  async put(k, v) { kv.set(k, v instanceof ArrayBuffer ? v : String(v)); }, async delete(k) { kv.delete(k); }, async list() { return { keys: [] }; },
};
const PIC = "https://itscameras.dot.state.oh.us/images/D09/US-52_Sandusky_Rd.jpg";
const markers = { CameraMarkers: [{ Id: "1", Latitude: 38.41700, Longitude: -82.51140, Location: "US-52 at Sandusky Rd, D09-037", Cameras: [{ Direction: "View", LargeURL: PIC }] }] };
let frameN = 0;
const jpg = (n) => { const b = new Uint8Array(3000); b[0] = 0xff; b[1] = 0xd8; b[2] = n; return b.buffer; };
// Facebook: photos uploaded (by URL or as a file), what each post shows, and a switch that makes an edit drop photo 1.
const fbPhotos = {}; const fbShown = {}; let mediaN = 0, dropFirst = false; const fbLog = [];
let imgCalls = [];
globalThis.fetch = async (u, init = {}) => {
  const url = new URL(String(u));
  if (url.host === "api.ohgo.com") return Response.json(markers);
  if (url.host === "itscameras.dot.state.oh.us") return new Response(jpg(++frameN), { headers: { "Content-Type": "image/jpeg", "Last-Modified": new Date(Date.now() + frameN * 1000).toUTCString() } });
  if (url.host === "fbcdn.example") return new Response(jpg(200), { headers: { "Content-Type": "image/jpeg" } });
  if (url.host === "graph.facebook.com") {
    const path = url.pathname.split("/").slice(2).join("/");
    const form = init.body instanceof FormData ? init.body : null;
    const params = form ? null : new URLSearchParams(init.body || url.search.slice(1));
    const get = (k) => (form ? form.get(k) : params.get(k));
    const method = init.method || "GET";
    fbLog.push(`${method} ${path}${form ? " (file)" : ""}`);
    if (path.endsWith("/photos")) {
      const id = "M" + (++mediaN);
      fbPhotos[id] = form ? "file" : "url:" + get("url");
      return Response.json({ id });
    }
    if (path.endsWith("/feed")) { const id = "PAGE_" + (++mediaN); fbShown[id] = JSON.parse(get("attached_media")).map((x) => x.media_fbid); return Response.json({ id }); }
    if (method === "GET") {
      const f = get("fields") || "";
      if (f === "images") return Response.json({ images: [{ width: 2048, source: "https://fbcdn.example/p.jpg" }] });
      if (f.startsWith("attachments")) {
        const ids = fbShown[path] || [];
        return Response.json({ attachments: { data: ids.length > 1 ? [{ target: { id: "album" }, subattachments: { data: ids.map((id) => ({ target: { id } })) } }] : ids.length ? [{ target: { id: ids[0] } }] : [] } });
      }
      return Response.json({ permalink_url: "https://fb/x" });
    }
    if (get("attached_media")) { let ids = JSON.parse(get("attached_media")).map((x) => x.media_fbid); if (dropFirst && ids.length > 1) { ids = ids.slice(1); dropFirst = false; } fbShown[path] = ids; return Response.json({ success: true }); }
    return Response.json({ success: true });
  }
  return new Response("{}");
};
const imageWorker = { fetch: async (req) => {
  const q = new URL(req.url).searchParams;
  imgCalls.push({ method: req.method, camf: q.get("camf"), cam: q.get("cam"), bytes: req.method === "POST" ? (await req.arrayBuffer()).byteLength : 0 });
  if (q.get("q") && !q.get("lat")) return Response.json({ found: true, lat: 38.41704, lon: -82.5115, name: "x", source: "Census", mode: "pin", county: "Lawrence County, OH", checked: true });
  return new Response("PNG", { headers: { "Content-Type": "image/png" } });
} };
const env = { DB, SEEN, MCP_SECRET: "s", DUPLICATE_POST_MINUTES: "0", REVIEW_TOKEN: "rt", TLR_SECRET: "t", IMAGE_KEY: "ik", IMAGE_BASE: "https://img.example/map.png", IMAGE_WORKER: imageWorker, CAMERA_IMAGES: "on", FB_PAGE_ID: "PAGE", FB_PAGE_TOKEN: "tok" };
const mcp = async (name, args) => { const r = await W.fetch(new Request("https://x/mcp", { method: "POST", headers: { Authorization: "Bearer s" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), env, {}); const j = await r.json(); const t = j.result.content[0].text; return j.result.isError ? "ERR " + t : JSON.parse(t); };
const rv = async (path, body) => { const r = await W.fetch(new Request("https://x/review/api/" + path, { method: body ? "POST" : "GET", headers: { Cookie: "scribe_review=rt", "X-Scribe": "1", "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), env, {}); const ct = r.headers.get("Content-Type") || ""; return [r.status, ct.includes("json") ? await r.json() : await r.arrayBuffer()]; };
const row = (id) => sq.prepare("SELECT * FROM posts WHERE id = ?").get(id);
const img = (id) => JSON.parse(row(id).image);

// A draft at the camera: grab two frames, the newest is used; picking the first switches to it.
const text = "🚗 Vehicle Crash · US 52 and County Road 276 (Sandusky Road) · Fayette Township, Lawrence County, OH · Dec 18, 2026, 5:23 PM\n\nFayette Township FD is responding.";
const d = await mcp("post_create", { text, image: { e: "🚗", l1: "VEHICLE CRASH", l2: "No injuries", l3: "Fayette Twp, Lawrence Co, OH", mode: "pin", lat: "38.41704", lon: "-82.51150" } });
assert.equal(img(d.id).cam, PIC);
const n1 = frameN + 1;
let [st, out] = await rv("camera", { id: d.id, version: row(d.id).version, action: "grab" });
assert.equal(st, 200, JSON.stringify(out)); const k1 = out.grabbed; assert.equal(img(d.id).camf, k1);
await new Promise((r) => setTimeout(r, 5));
[st, out] = await rv("camera", { id: d.id, version: row(d.id).version, action: "grab" });
const k2 = out.grabbed; assert.notEqual(k1, k2); assert.equal(img(d.id).camf, k2);
[st, out] = await rv("post?id=" + d.id);
assert.deepEqual(out.grabs.map((g) => g.k), [k1, k2]);
[st, out] = await rv("camera", { id: d.id, version: row(d.id).version, action: "pick", k: k1 });
assert.equal(img(d.id).camf, k1);
// The thumbnail is the frame as grabbed; the preview is drawn from it (a POST carrying the frame, no camera URL).
[st, out] = await rv("camgrab?k=" + k1); assert.equal(st, 200); assert.equal(new Uint8Array(out)[2], n1);
// The page loads thumbnails through <img>, which sends no X-Scribe header (Mike's broken thumbnail, 2026-12-18).
const plain = await W.fetch(new Request("https://x/review/api/camgrab?k=" + k1, { headers: { Cookie: "scribe_review=rt" } }), env, {});
assert.equal(plain.status, 200);
assert.equal((await W.fetch(new Request("https://x/review/api/camera", { method: "POST", headers: { Cookie: "scribe_review=rt", "Content-Type": "application/json" }, body: "{}" }), env, {})).status, 403);
imgCalls = [];
await rv("image?" + new URLSearchParams(img(d.id)));
assert.equal(imgCalls[0].method, "POST"); assert.equal(imgCalls[0].camf, "1"); assert.equal(imgCalls[0].cam, null); assert.equal(imgCalls[0].bytes, 3000);
// A grabbed frame never expires to the map.
const old = { ...img(d.id), camt: String(Math.floor(Date.now() / 60000) - 999) };
imgCalls = []; await rv("image?" + new URLSearchParams(old)); assert.equal(imgCalls[0].method, "POST");
// A bot update keeps the picked frame.
const bu = await mcp("post_update", { id: d.id, version: row(d.id).version, text: text + "\n\nUPDATE: more.", image: { l2: "No injuries" } });
assert.equal(img(d.id).camf, k1, JSON.stringify(bu));

// Publish: Facebook gets the drawn picture as a file (the image Worker can only draw the frame when sent it).
fbLog.length = 0;
[st, out] = await rv("publish", { id: d.id, version: row(d.id).version, text: row(d.id).text });
assert.equal(st, 200, JSON.stringify(out));
assert.ok(fbLog.includes("POST PAGE/photos (file)"), fbLog.join("|"));
const fbId = row(d.id).fb_id; assert.deepEqual(fbShown[fbId], ["M" + (mediaN - 1)]);
const first = fbShown[fbId][0];

// Live: a grab only lists the frame (the photo stays); "live" is refused; the bot can't change the image.
[st, out] = await rv("camera", { id: d.id, version: row(d.id).version, action: "grab" });
const k3 = out.grabbed; assert.equal(img(d.id).camf, k1); assert.deepEqual(fbShown[fbId], [first]);
assert.equal((await rv("camera", { id: d.id, version: row(d.id).version, action: "live" }))[0], 400);
assert.match((await mcp("post_update", { id: d.id, version: row(d.id).version, text: row(d.id).text, image: { l2: "Injuries" } })).image, /NOT changed/);

// Add the new frame as photo 2: the first stays, a copy of it is saved, the record lists both.
[st, out] = await rv("camera", { id: d.id, version: row(d.id).version, action: "add", k: k3 });
assert.equal(st, 200); assert.match(out.image, /photo added on Facebook/);
assert.equal(fbShown[fbId].length, 2); assert.equal(fbShown[fbId][0], first);
assert.equal(sq.prepare("SELECT media_id FROM fb_photo_posts WHERE fb_id = ?").get(fbId).media_id, fbShown[fbId].join(","));
[st, out] = await rv("post?id=" + d.id); assert.equal(out.photo_copy, true);
[st, out] = await rv("fbphoto?id=" + d.id); assert.equal(st, 200); assert.equal(new Uint8Array(out)[2], 200);
assert.equal(img(d.id).camf, k1); // the post's own image is unchanged

// Facebook drops the first photo on the next add: the saved copy is uploaded again and put back first.
dropFirst = true;
[st, out] = await rv("camera", { id: d.id, version: row(d.id).version, action: "add" });
assert.match(out.image, /saved copy was put back and the new photo is second/);
const shown = fbShown[fbId]; assert.equal(fbPhotos[shown[0]], "file"); assert.equal(shown.length, 2);

// Too many: a fourth photo is the limit.
await rv("camera", { id: d.id, version: row(d.id).version, action: "add", k: k2 });
await rv("camera", { id: d.id, version: row(d.id).version, action: "add", k: k2 });
assert.equal(fbShown[fbId].length, 4);
[st, out] = await rv("camera", { id: d.id, version: row(d.id).version, action: "add", k: k2 });
assert.match(out.image, /already has 4 photos/);

// What Facebook has now: the post's photos as Facebook serves them.
[st, out] = await rv("fbphotos?id=" + d.id);
assert.equal(out.photos.length, 4); assert.ok(out.photos.every((u) => u === "https://fbcdn.example/p.jpg"));

// Auto grabs from the cron: a new camera post gets a frame, not again until CAMERA_GRAB_EVERY_MINUTES has passed,
// and not when the camera's picture hasn't changed (same Last-Modified); CAMERA_GRAB_EVERY_MINUTES=0 turns it off.
const a2 = await mcp("post_create", { text, image: { e: "🚗", l1: "VEHICLE CRASH", l2: "No injuries", l3: "Fayette Twp, Lawrence Co, OH", mode: "pin", lat: "38.41704", lon: "-82.51150" } });
const cron = async (e = env) => { const waits = []; await W.scheduled({ cron: "* * * * *", scheduledTime: Date.now() }, e, { waitUntil: (p) => waits.push(p) }); await Promise.all(waits); };
const grabsOf = (id) => sq.prepare("SELECT k, auto FROM cam_grabs WHERE post_id = ?").all(id);
await cron({ ...env, CAMERA_GRAB_EVERY_MINUTES: "0" });
assert.equal(grabsOf(a2.id).length, 0);
await cron();
assert.equal(grabsOf(a2.id).length, 1); assert.equal(grabsOf(a2.id)[0].auto, 1);
await cron();
assert.equal(grabsOf(a2.id).length, 1); // not due yet
sq.prepare("UPDATE cam_grabs SET at = at - 180000 WHERE post_id = ?").run(a2.id);
await cron();
assert.equal(grabsOf(a2.id).length, 2);
[st, out] = await rv("post?id=" + a2.id); assert.equal(out.grabs[0].auto, true);
// The camera's picture unchanged since the last grab: skipped.
const stuck = sq.prepare("SELECT lm FROM cam_grabs WHERE post_id = ? ORDER BY at DESC LIMIT 1").get(a2.id).lm; const realFetch = globalThis.fetch;
globalThis.fetch = async (u, init) => (new URL(String(u)).host === "itscameras.dot.state.oh.us" ? new Response(jpg(1), { headers: { "Content-Type": "image/jpeg", "Last-Modified": new Date(stuck).toUTCString() } }) : realFetch(u, init));
sq.prepare("UPDATE cam_grabs SET at = at - 180000 WHERE post_id = ?").run(a2.id);
await cron(); assert.equal(grabsOf(a2.id).length, 2);
globalThis.fetch = realFetch;
// The thumbnail of a D1 grab is the frame as the camera sent it.
[st, out] = await rv("camgrab?k=" + grabsOf(a2.id)[0].k); assert.equal(st, 200); assert.equal(out.byteLength, 3000);
// An ended incident stops the grabs.
const inc = await mcp("incident_save", { title: "Crash US 52", track: "x" });
sq.prepare("UPDATE posts SET incident_id = ? WHERE id = ?").run(inc.id, a2.id);
sq.prepare("UPDATE incidents SET status = 'ended' WHERE id = ?").run(inc.id);
sq.prepare("UPDATE cam_grabs SET at = at - 180000 WHERE post_id = ?").run(a2.id);
await cron(); assert.equal(grabsOf(a2.id).length, 2);
sq.prepare("UPDATE incidents SET status = 'open' WHERE id = ?").run(inc.id);
await cron(); assert.equal(grabsOf(a2.id).length, 3);
// An old post is no longer grabbed.
sq.prepare("UPDATE posts SET created_at = created_at - 7200000 WHERE id = ?").run(a2.id);
sq.prepare("UPDATE cam_grabs SET at = at - 180000 WHERE post_id = ?").run(a2.id);
await cron(); assert.equal(grabsOf(a2.id).length, 3);
// Cleanup: frames no post uses go after 3 days; the frame a post uses stays.
const inUse = img(d.id).camf;
sq.prepare("UPDATE cam_grabs SET at = at - 4 * 86400000").run();
kv.delete("d1clean:last");
const waits2 = [];
await W.scheduled({ cron: "* * * * *", scheduledTime: Date.now() }, { ...env, CAMERA_GRAB_EVERY_MINUTES: "0", CLEANUP_MINUTE: "0" }, { waitUntil: (p) => waits2.push(p) });
await Promise.all(waits2);
assert.deepEqual(sq.prepare("SELECT k FROM cam_grabs").all().map((x) => x.k), [inUse]);
console.log("camgrab ok");

// Main Worker: post_create / post_update / review save look the map point up once through the image Worker's
// /locate, save lat/lon with the post, and tell the scribe where the map landed or that it was not found.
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
let answer = null, seen = [];
globalThis.fetch = async (u) => {
  u = new URL(String(u));
  if (u.pathname === "/locate") {
    seen.push(u.searchParams.get("q"));
    assert.ok(u.searchParams.get("sig"));
    if (answer === "old") return new Response("not found\n", { status: 404 });
    return Response.json(answer);
  }
  return new Response("{}");
};
const env = { DB, SEEN, MCP_SECRET: "s", REVIEW_TOKEN: "rt", TLR_SECRET: "t", IMAGE_KEY: "ik", IMAGE_BASE: "https://img.example/map.png" };
const mcp = async (name, args) => { const r = await W.fetch(new Request("https://x/mcp", { method: "POST", headers: { Authorization: "Bearer s" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), env, {}); const j = await r.json(); const t = j.result.content[0].text; return j.result.isError ? "ERR " + t : JSON.parse(t); };
const rv = async (path, body) => { const r = await W.fetch(new Request("https://x/review/api/" + path, { method: body ? "POST" : "GET", headers: { Cookie: "scribe_review=rt", "X-Scribe": "1", "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), env, {}); return [r.status, await r.json()]; };
const img = (id) => JSON.parse(sq.prepare("SELECT image FROM posts WHERE id = ?").get(id).image);
const base = { e: "🚗", l1: "VEHICLE CRASH", l3: "Coal Grove, Lawrence Co, OH", mode: "block", q: "100 High Street, Coal Grove, OH" };

// Found: the point is saved (5 decimals), q kept, the answer says where.
answer = { found: true, lat: 38.5031234, lon: -82.6471234, name: "100 High St, Coal Grove, OH", source: "Census", mode: "block", county: "Lawrence County, OH", checked: true };
const c1 = await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: base });
assert.match(c1.image, /^map: 100 High St.*\[Census\], in Lawrence County, OH$/);
assert.deepEqual([img(c1.id).lat, img(c1.id).lon, img(c1.id).q], ["38.50312", "-82.64712", base.q]);
// The map's town comes back for a post whose place has no town.
answer = { ...answer, town: "Coal Grove" };
const c1t = await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: base });
assert.match(c1t.image, /town on the map: Coal Grove .*"Coal Grove, Lawrence County, OH"/);

// CITY LIMITS (2027-01-01): an address mailed as the next town is flagged; the same town, or a street alone, is not.
answer = { ...answer, exact: true, incorporated: "Newville" };
assert.match((await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: base })).image, /town on the map: Newville .*WRONG TOWN\? .*city limits of Newville, not Coal Grove/);
answer = { ...answer, incorporated: "Coal Grove" };
assert.doesNotMatch((await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: base })).image, /WRONG TOWN/);
answer = { ...answer, exact: false, incorporated: "Newville" };
assert.doesNotMatch((await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: base })).image, /WRONG TOWN|Newville/);

// Street only: saved as a road area, and the scribe is told the house number was not matched.
answer = { found: true, lat: 38.5, lon: -82.6, name: "High Street", source: "Mapbox", mode: "road", street_only: true, county: "Lawrence County, OH", checked: true };
const c2 = await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: base });
assert.equal(img(c2.id).mode, "road"); assert.match(c2.image, /street only/);

// Not found in the county: nothing saved, the scribe gets NOT FOUND and how to fix it.
answer = { found: false, area_only: true, lat: 38.5, lon: -82.6, name: "Coal Grove", mode: "town", county: "Lawrence County, OH", checked: true };
const c3 = await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: base });
assert.match(c3.image, /^map NOT FOUND/); assert.match(c3.image, /ROAD POINTS/); assert.equal(img(c3.id).lat, undefined);

// ... unless the address is in the next county: the scribe is told which one, and the image is left for it to fix.
answer = { ...answer, neighbor: { county: "Gallia County, OH", lat: 38.7, lon: -82.45, name: "100 High St, Coal Grove, OH", town: "Coal Grove" } };
const c3n = await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: base });
assert.match(c3n.image, /^map NOT FOUND in Lawrence County, OH, but .* is in Gallia County, OH/); assert.equal(img(c3n.id).lat, undefined);

// lat/lon given instead of q: no search, but what is at the point (its town) is looked up; with an old image
// Worker (404) the post is saved as before and quietly gets no note.
seen = []; answer = "old";
const c4 = await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: { ...base, q: undefined, lat: "38.1", lon: "-82.1" } });
assert.equal(seen.length, 1); assert.equal(seen[0], null); assert.equal(c4.image, undefined);
seen = [];
const c5 = await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: base });
assert.equal(seen.length, 1); assert.match(c5.image, /map check unavailable.*404: not found/); assert.equal(img(c5.id).lat, undefined);

// The point's town: inside a village; a township and community outside one; a point in another county is flagged.
const pt = { ...base, q: undefined, lat: "38.55", lon: "-82.64", mode: "mile" };
answer = { found: true, reverse: true, lat: 38.55, lon: -82.64, community: "Coal Grove", incorporated: "Coal Grove", township: "Upper Township", county: "Lawrence County", st: "OH", in_county: true };
let r4 = await mcp("post_create", { text: "🚗 Vehicle Crash · State Route 93, MM 7 · Lawrence County, OH · Dec 5, 2026, 1:00 AM\nY", image: pt });
assert.match(r4.image, /inside the city or village of Coal Grove; Upper Township\. Use it when/);
assert.match(r4.checks.join(), /place has no town/);
answer = { ...answer, incorporated: "", community: "Kitts Hill", township: "Decatur Township" };
r4 = await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: pt });
assert.match(r4.image, /community on the map: Kitts Hill; Decatur Township \(not inside a city or village\)/);
answer = { ...answer, county: "Scioto County", in_county: false };
r4 = await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: pt });
assert.match(r4.image, /WARNING: the point is in Scioto County/);
answer = { found: true, reverse: true, community: "", incorporated: "", township: "" };
r4 = await mcp("post_create", { text: "🚗 Vehicle Crash · X\nY", image: pt });
assert.equal(r4.image, undefined, "nothing at the point: no note");

// Header checks: format slips come back as advice; a correct header gets none.
answer = { found: false, checked: true };
const hc = async (h) => (await mcp("post_create", { text: h + "\nY" })).checks || [];
assert.equal((await hc("🚗 Vehicle Crash · 1200 block of Winchester Avenue · Ashland, Boyd County, KY · Nov 23, 2026, 6:15 PM")).length, 0);
assert.equal((await hc("🚗 Vehicle Crash · St. Marys Medical Center, 2900 1st Avenue · Huntington, Cabell County, WV · Dec 3, 2026, 6:25 AM")).length, 0);
const bad = (await hc("🚗 Vehicle Crash · 8500 block State Route 122 & Miller Fork Rd · Floyd County, KY · Dec 4, 2026, 8:36 PM")).join(" | ");
for (const w of ["no town", '"State Route" is Ohio']) assert.ok(bad.includes(w), w + " in " + bad);
assert.match((await hc("🚗 Vehicle Crash · 160 block of Petticoat Lane · Ashland, Boyd County, KY · Dec 4, 2026, 4:37 PM")).join(), /ends in 00/);
assert.equal((await hc("🚗 Vehicle Crash · US-60 near Walmart · Morehead, Rowan County, KY · Dec 4, 2026, 4:37 PM")).length, 0); // tidied, not flagged

// post_update: a partial image keeps the saved point; a new q is looked up again.
answer = { found: true, lat: 38.4, lon: -82.5, name: "200 Main St", source: "Mapbox", mode: "block", county: "Lawrence County, OH", checked: true };
seen = [];
let u = await mcp("post_update", { id: c1.id, version: 1, text: "🚗 Vehicle Crash · X\nY\nUPDATE", image: { l2: "No injuries" } });
assert.equal(seen.length, 0); assert.equal(img(c1.id).lat, "38.50312"); assert.equal(img(c1.id).l2, "No injuries");
u = await mcp("post_update", { id: c1.id, version: u.version, text: "🚗 Vehicle Crash · X\nY\nUPDATE", image: { q: "200 Main Street, Coal Grove, OH" } });
assert.equal(seen.length, 1); assert.equal(img(c1.id).lat, "38.40000"); assert.match(u.image, /200 Main St/);

// Review page save with a new q (no coordinates): looked up and saved too.
const [st] = await rv("save", { id: c3.id, version: 1, text: "🚗 Vehicle Crash · X\nY", image: { ...base, q: "200 Main Street, Coal Grove, OH" }, image_set: true });
assert.equal(st, 200); assert.equal(img(c3.id).lat, "38.40000");
console.log("locate ok");

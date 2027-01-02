// A crash or fire draft in a county that may auto-post must say why it isn't an auto-post (post_create's hold), and
// "location" is refused when the header prints a road (2026-12-22: posts naming a road were held over that road).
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
const env = { DB, SEEN, MCP_SECRET: "s", AUTO_POST: "on", AUTO_POST_COUNTIES: "Pike County, KY; Cabell County, WV", DUPLICATE_POST_MINUTES: "0" };
const create = async (args, e = env) => { const r = await W.fetch(new Request("https://x/mcp", { method: "POST", headers: { Authorization: "Bearer s" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "post_create", arguments: args } }) }), e, {}); const j = await r.json(); const t = j.result.content[0].text; return j.result.isError ? "ERR " + t : JSON.parse(t); };
const post = (label, loc, place = "Pikeville, Pike County, KY", body = "Pikeville FD is responding.") => `${label} · ${loc ? loc + " · " : ""}${place} · Dec 22, 2026, 12:28 PM\n\n${body}`;
const count = () => sq.prepare("SELECT COUNT(*) AS n FROM posts").get().n;
const CRASH = "🚗 Vehicle Crash with Injuries", FIRE = "🔥 Possible Structure Fire";
await create({ text: post("⚠️ Road Closed", "US 23") }); // creates the tables
const refused = async (args, re) => { const n = count(); const r = await create(args); assert.match(String(r), re, JSON.stringify(args)); assert.equal(count(), n, "a refusal saves nothing"); };
const saved = async (args, e) => { const r = await create(args, e); assert.equal(r.state, "draft", `${JSON.stringify(args)} -> ${JSON.stringify(r)}`); return r; };

// No reason, or one that isn't on the list.
for (const label of [CRASH, FIRE, "🚗 Pedestrian Struck", "🔥 Brush Fire"]) await refused({ text: post(label, "US 119 at Cassidy Boulevard") }, /ERR .*hold set to one of/);
await refused({ text: post(CRASH, "US 119"), hold: "road" }, /hold set to one of/);
// "location" with a road printed.
for (const loc of ["US 119 at Cassidy Boulevard", "5900 block of Kellysville Road", "KY 194", "I-64 eastbound, MM 155", "Township Road 1107", "Sue Terrace"])
  await refused({ text: post(CRASH, loc), hold: "location" }, /ERR .*its header prints/);
// A road doubt filed under another reason is still a road hold.
for (const note of ["web match of Buckleys Creek", "sound-alike road", "roadmatch POSSIBLE", "road not verified", "location garbled"])
  await refused({ text: post(CRASH, "US 119"), hold: "unclear", note }, /its header prints/);
// Real reasons are saved, with the reason in the history.
const a = await saved({ text: post(CRASH, "US 119"), hold: "not_confirmed", note: "EMS dispatch only" });
assert.match(sq.prepare("SELECT note FROM post_versions WHERE post_id = ?").get(a.id).note, /hold: not_confirmed · EMS dispatch only/);
for (const hold of ["sensitive", "category", "unclear"]) await saved({ text: post(CRASH, "US 119"), hold });
for (const loc of ["", "Walmart", "Hardy Mountain area"]) await saved({ text: post(FIRE, loc), hold: "location", note: "possibly Smith Fork Road, roadmatch POSSIBLE" });
// Never asked: other kinds of post, a dry run, a county that can't auto-post, wording the Worker holds, auto-posting off.
for (const label of ["⚠️ Tree Down", "🚨 Shots Fired", "🔥 Fire Alarm"]) await saved({ text: post(label, "US 119") });
await saved({ text: post(CRASH, "US 119"), note: "dry run: would auto-post (crash_injury: MVA)" });
await saved({ text: post(CRASH, "US 119", "Whitesburg, Letcher County, KY") });
await saved({ text: post(CRASH, "US 119", undefined, "The coroner has been called.") });
await saved({ text: post(CRASH, "US 119") }, { ...env, AUTO_POST: "off" });
// An auto-post is scheduled as before; one the Worker holds itself is saved with its own answer.
assert.equal((await create({ text: post(CRASH, "US 119"), auto_post_minutes: 10 })).state, "scheduled");
assert.match((await saved({ text: post(CRASH, "US 119", "Whitesburg, Letcher County, KY"), auto_post_minutes: 10 })).held, /AUTO_POST_COUNTIES/);

// THE MAP BEFORE A LOCATION HOLD (2026-12-27): with map images set up, a crash or fire with no road needs heard, and a
// heard address the map has refuses the hold. Made-up roads.
let maps = {}, asked = [];
globalThis.fetch = async (u) => {
  u = new URL(String(u));
  if (u.pathname !== "/locate") return new Response("{}");
  const q = u.searchParams.get("q") || ""; asked.push(q);
  const hit = Object.entries(maps).find(([k]) => q.toUpperCase().startsWith(k));
  return Response.json(hit ? { found: true, lat: 38.1, lon: -82.1, exact: true, street_only: false, checked: true, county: "Pike County, KY", mode: u.searchParams.get("mode"), source: "Mapbox", ...hit[1] } : { found: false, area_only: true, lat: 37.5, lon: -82.5, name: "Pike County", mode: "county", county: "Pike County, KY", checked: true });
};
const menv = { ...env, IMAGE_KEY: "ik", IMAGE_BASE: "https://img.example/map.png" };
const heardOn = (body, ago = 5) => sq.prepare("INSERT INTO items (kind, created_at, body, status) VALUES ('alert', ?, ?, 'done')").run(Date.now() - ago * 60000, body);
heardOn('📻 "HOUSE FIRE 259 UPPER TESTER CREEK, 259 UPPER TESTER CREEK, FOR A HOUSE FIRE"');
maps = { "259 UPPER TESTER CREEK": { name: "259 Upper Tester Crk, Mapletown, Kentucky 41500, United States", town: "Mapletown" } };
const bare = (over = {}) => ({ text: post(FIRE, "", "Pike County, KY"), hold: "location", note: "road not in file", ...over });
const no = async (args, re) => { const n = count(); const r = await create(args, menv); assert.match(String(r), re, JSON.stringify(args)); assert.equal(count(), n); };
await no(bare({ note: "" }), /send it again with heard/);
await no(bare({ heard: "259 UPPER TESTER CREEK, 259 UPPER TESTER CREEK FOR A HOUSE FIRE" }), /location "200 block of Upper Tester Creek", town Mapletown .*mode "block" with lat 38\.10000 and lon -82\.10000/);
await no(bare({ hold: "unclear", heard: "none", note: "259 UPPER TESTER CREEK garbled location" }), /The map has the address/);
await no(bare({ hold: undefined, auto_post_minutes: 10, heard: "259 UPPER TESTER CREEK" }), /The map has the address/);
// Two places in the county, then the answer that settles it.
maps["259 UPPER TESTER CREEK"].also = ["259 Upper Tester Crk, Oaktown, Kentucky"];
await no(bare({ heard: "259 UPPER TESTER CREEK" }), /more than one place .*Oaktown/);
await saved(bare({ heard: "259 UPPER TESTER CREEK", note: "address in two places" }), menv);
delete maps["259 UPPER TESTER CREEK"].also;
await saved(bare({ heard: "259 UPPER TESTER CREEK", note: "map point outside the area" }), menv);
// Saved: no address heard; one nobody said; not on the map; the map answers with another road; heard too long ago.
await saved(bare({ heard: "none" }), menv);
await saved(bare({ heard: "777 NOBODY SAID ROAD" }), menv);
heardOn("RESPOND TO 12 MISSING HOLLOW AND 300 TESTER CREEK");
heardOn("RESPOND TO 88 OLDCALL ROAD", 600);
maps = { ...maps, "300 TESTER CREEK": { name: "300 Upper Tester Crk, Mapletown, KY" }, "88 OLDCALL ROAD": { name: "88 Oldcall Rd, Mapletown, KY" } };
await saved(bare({ heard: "12 MISSING HOLLOW; 300 TESTER CREEK; 88 OLDCALL ROAD" }), menv);
// A name the radio splits and the map joins, all-capitals Census answer (2026-12-27, Martin KY).
heardOn("EN ROUTE TO THE AREA 2722 LITTLE SAMPLE CASTLE ROAD AGAIN THATS THE AREA 2722 LITTLE SAMPLE CASTLE ROAD");
maps["2722 LITTLE SAMPLE CASTLE ROAD"] = { name: "2722 LITTLE SAMPLECASTLE RD, MAPLETOWN, KY, 41500", town: "MAPLETOWN" };
await no(bare({ heard: "2722 LITTLE SAMPLE CASTLE ROAD" }), /location "2700 block of Little Samplecastle Road", town Mapletown /);
// Another road word counts only in the town that was given.
heardOn("STRUCTURE FIRE 455 SAMPLE AVENUE MAPLETOWN");
maps["455 SAMPLE AVENUE"] = { name: "455 SAMPLE RD, MAPLETOWN, KY, 41500", town: "Mapletown" };
await saved(bare({ heard: "455 SAMPLE AVENUE" }), menv);
await no(bare({ heard: "455 SAMPLE AVENUE, MAPLETOWN" }), /400 block of Sample Road/);
// A crash held for another reason that already has its location is not asked; sensitive never is.
await saved({ text: post(CRASH, "US 119"), hold: "not_confirmed", image: { e: "🚗", l1: "CRASH", l3: "Pikeville, Pike Co, KY", mode: "town", q: "Pikeville, KY" } }, menv);
await saved(bare({ hold: "sensitive", note: "" }), menv);
// A header with an address on a town map: the Worker uses the address's own point.
const imgOf = (id) => JSON.parse(sq.prepare("SELECT image FROM posts WHERE id = ?").get(id).image);
maps["200 UPPER TESTER CREEK"] = { name: "200 Upper Tester Crk, Mapletown, KY", town: "Mapletown" };
const town = { e: "🔥", l1: "FIRE", l3: "Mapletown, Pike Co, KY", mode: "town", q: "Mapletown, Pike County, KY" };
const up = await saved({ text: post(FIRE, "200 block of Upper Tester Creek", "Mapletown, Pike County, KY"), hold: "not_confirmed", image: town }, menv);
assert.deepEqual([imgOf(up.id).mode, imgOf(up.id).lat], ["block", "38.10000"]);
const same = await saved({ text: post(FIRE, "US 119", "Mapletown, Pike County, KY"), hold: "not_confirmed", image: town }, menv);
assert.equal(imgOf(same.id).mode, "town");
// map_address: a name said with no road word gets the map's only with that house number (2026-12-29: "3100 BLOCK OF
// LOUISA" was written Louisa Road; it is Louisa Street); a numbered street and two roads that meet are looked up.
const look = async (address, town = "Mapletown") => { const r = await W.fetch(new Request("https://x/mcp", { method: "POST", headers: { Authorization: "Bearer s" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "map_address", arguments: { address, county: "Pike County, KY", town } } }) }), menv, {}); const j = await r.json(); return j.result.isError ? "ERR " + j.result.content[0].text : JSON.parse(j.result.content[0].text); };
maps = { "3100 LORETTA": { name: "3100 Loretta St, Mapletown, KY", town: "Mapletown" }, "28TH STREET AND LORETTA": { name: "28TH ST & LORETTA ST, MAPLETOWN, KY, 41500", town: "MAPLETOWN" },
  "28TH STREET AND US 23": { name: "28th Street, Mapletown, KY", town: "Mapletown" }, "28TH STREET, ": { name: "28th Street, Mapletown, KY", town: "Mapletown", exact: false } };
for (const said of ["3100 LORETTA", "THE 3100 BLOCK OF LORETTA", "3100 LORETTA ROAD"]) assert.equal((await look(said)).location, "3100 block of Loretta Street", said);
assert.deepEqual([(await look("28TH STREET")).location, (await look("28TH STREET")).mode], ["28th Street", "road"]);
for (const said of ["28TH STREET AND LORETTA", "28TH STREET & LORETTA STREET", "THE MOUTH OF 28TH STREET AT LORETTA STREET"]) {
  const x = await look(said);
  assert.deepEqual([x.found, x.location, x.town, x.mode, x.lat], [true, "28th Street and Loretta Street", "Mapletown", "pin", "38.10000"], said + JSON.stringify(x));
}
// The town whose limits the address is in, not its mailing town or the town that was asked for.
maps["3728 SAMPLE AVENUE"] = { name: "3728 Sample Avenue, Mapletown, KY", town: "Mapletown", incorporated: "Newville" };
{ const x = await look("3728 SAMPLE AVENUE"); assert.deepEqual([x.town, x.exact_number], ["Newville", true]); assert.match(x.town_note, /city limits of Newville, not Mapletown/); }
maps["3728 SAMPLE AVENUE"].incorporated = "Mapletown";
assert.equal((await look("3728 SAMPLE AVENUE")).town_note, undefined);
const miss = await look("28TH STREET AND US 23"); // the map answers with one street only: not the crossing
assert.equal(miss.found, false); assert.match(miss.next, /INTERSECTIONS/);
assert.match(await look("GARBLED"), /^ERR .*address needs/);
// ONE ROAD OF A CROSSING (2026-12-30, Cabell WV): the map lacks the crossing but has one road by itself, in either order.
maps["SAMPLEBRIER LANE"] = { name: "Samplebrier Ln, Mapletown, KY", town: "Mapletown", exact: false };
delete maps["28TH STREET, "];
for (const said of ["SAMPLEBRIER LANE AND LONG RIVER ROAD", "LONG RIVER ROAD AND SAMPLEBRIER LANE"]) {
  maps[said] = { found: false };
  const x = await look(said);
  assert.deepEqual([x.found, x.roads_found.map((f) => [f.location, f.lat])], [false, [["Samplebrier Lane", "38.10000"]]], said);
  assert.match(x.next, /never drop it/);
}
assert.equal((await look("LONG RIVER ROAD AND US 23")).roads_found, undefined);
// An auto-post with a road but only a county map must say what was heard; the road it left out is found and refuses it.
heardOn("STATION 4 SAMPLEBRIER LANE AND LONG RIVER ROAD FOR A CRASH");
const wide = (over = {}) => ({ text: post(CRASH, "Long River Road", "Pike County, KY"), auto_post_minutes: 10, image: { e: "🚗", l1: "CRASH", l3: "Pike Co, KY", mode: "county", q: "Pike County, KY" }, ...over });
await no(wide(), /only a county map.*send it again with heard/);
for (const heard of ["SAMPLEBRIER LANE AND LONG RIVER ROAD", "LONG RIVER ROAD AND SAMPLEBRIER LANE, MAPLETOWN"]) await no(wide({ heard }), /"SAMPLEBRIER LANE" = Samplebrier Ln.*lat 38\.10000.*roadpoint/);
assert.equal((await create(wide({ heard: "LONG RIVER ROAD" }), menv)).state, "scheduled");
assert.equal((await create(wide({ heard: "SAMPLEBRIER LANE AND LONG RIVER ROAD", note: "map point outside the area" }), menv)).state, "scheduled");
assert.equal((await create(wide({ text: post(CRASH, "Long River Road and Samplebrier Lane", "Mapletown, Pike County, KY"), image: { e: "🚗", l1: "CRASH", l3: "Mapletown, Pike Co, KY", mode: "pin", lat: "38.1", lon: "-82.1" } }), menv)).state, "scheduled");
// THE COUNTY NEXT DOOR (2026-12-30): the answer names the other county; a hold is refused with it; a header that prints
// the paged department's county never takes the other county's point by itself; without a neighbor nothing changes.
heardOn("ENGINE 1 1540 SAMPLE VALLEY DRIVE FOR A STRUCTURE FIRE");
const next = { found: false, neighbor: { county: "Floyd County, KY", lat: 37.6, lon: -82.6, name: "1540 SAMPLE VALLEY DR, MAPLETOWN, KY, 41500", town: "MAPLETOWN" } };
maps["1540 SAMPLE VALLEY DRIVE"] = next;
const over = await look("1540 SAMPLE VALLEY DRIVE");
assert.deepEqual([over.found, over.other_county, over.location, over.town, over.lat, over.mode], [true, "Floyd County, KY", "1500 block of Sample Valley Drive", "Mapletown", "37.60000", "block"]);
await no(bare({ heard: "1540 SAMPLE VALLEY DRIVE, MAPLETOWN" }), /county Floyd County, KY \(the address is over the county line/);
maps["1500 SAMPLE VALLEY DRIVE"] = next;
const kept = await saved({ text: post(FIRE, "1500 block of Sample Valley Drive", "Mapletown, Pike County, KY"), hold: "not_confirmed", image: town }, menv);
assert.equal(imgOf(kept.id).mode, "town");
maps["1540 SAMPLE VALLEY DRIVE"] = { found: false };
assert.equal((await look("1540 SAMPLE VALLEY DRIVE")).found, false);
console.log("holds ok");

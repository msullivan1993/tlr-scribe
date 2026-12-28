// Storm roundup images: one map with a mark per call (mode pins, pts), the county map when no points were sent,
// and the header naming the county the calls are in.
import assert from "assert";
import { DatabaseSync } from "node:sqlite";
import { buildSvg, parsePoints, fitPoints, projectPoint, WIDTH, MAP_HEIGHT } from "../imageworker/src/render.js";
const W = (await import("./worker.mjs")).default;
const sq = new DatabaseSync(":memory:");
function stmt(sql, args = []) { return { bind: (...a) => stmt(sql, a), _sql: sql, _args: args,
  async first() { const s = sq.prepare(sql); return (/RETURNING|^\s*SELECT/i.test(sql) ? s.get(...args) : (s.run(...args), null)) ?? null; },
  async all() { return { results: sq.prepare(sql).all(...args) }; }, async run() { sq.prepare(sql).run(...args); return {}; } }; }
const DB = { prepare: (sql) => stmt(sql), async batch(list) { for (const s of list) sq.prepare(s._sql).run(...s._args); return []; } };
const SEEN = { async get() { return null; }, async put() {}, async delete() {}, async list() { return { keys: [] }; } };
let looked = [], drawn = [];
globalThis.fetch = async (u) => {
  u = new URL(String(u));
  if (u.pathname === "/locate") { looked.push(u.searchParams.get("q")); if (/^Green Valley/.test(looked.at(-1))) return Response.json({ found: true, lat: 37.309, lon: -81.143, mode: "town" }); if (/^Nowhere/.test(looked.at(-1))) return Response.json({ found: false, area_only: true, lat: 37.4, lon: -81.1, mode: "county" }); return Response.json({ found: true, lat: 37.4, lon: -81.1, name: "Mercer County", source: "Mapbox", mode: "county", county: "Mercer County, WV", checked: true }); }
  if (u.pathname === "/map.png") { drawn.push(u.searchParams); return new Response("png", { headers: { "Content-Type": "image/png" } }); }
  return new Response("{}");
};
const env = { DB, SEEN, AUTO_POST: "on", MCP_SECRET: "s", REVIEW_TOKEN: "rt", TLR_SECRET: "t", IMAGE_KEY: "ik", IMAGE_BASE: "https://img.example/map.png" };
const mcp = async (name, args) => { const r = await W.fetch(new Request("https://x/mcp", { method: "POST", headers: { Authorization: "Bearer s" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), env, {}); const j = await r.json(); const t = j.result.content[0].text; return j.result.isError ? "ERR " + t : JSON.parse(t); };
const img = (id) => JSON.parse(sq.prepare("SELECT image FROM posts WHERE id = ?").get(id).image || "null");
const post = (area) => `⚠️ Storm Damage Calls · Multiple locations · ${area} · Dec 23, 2026, 1:30 PM\n\nCrews are responding to multiple calls for trees down.\n\nInformation is from live scanner transcriptions and may not be complete or accurate.`;
const lines = { e: "⚠️", l1: "STORM DAMAGE", l2: "Trees and power lines down", l3: "Mercer Co, WV" };

// Points are kept, rounded, never looked up; a repeated or impossible one is dropped.
const a = await mcp("post_create", { text: post("Mercer County, WV"), image: { ...lines, mode: "pins", pts: "37.31451,-81.25812~; 37.25593,-81.20044;37.25593,-81.20044;999,1;nonsense" } });
assert.deepEqual(img(a.id), { ...lines, mode: "pins", pts: "37.315,-81.258~;37.256,-81.200" });
assert.match(a.image, /2 points marked$/);
assert.equal(looked.length, 0);
assert.equal(a.checks, undefined); // "place has no town" is not a slip on a roundup
// More than 200 characters of points survive (other image fields are cut there).
const many = Array.from({ length: 30 }, (_, i) => `37.${300 + i},-81.${200 + i}`).join(";");
const b = await mcp("post_update", { id: a.id, version: 1, text: post("Mercer County, WV"), image: { pts: many } });
assert.equal(img(a.id).pts.split(";").length, 30); assert.equal(img(a.id).l2, lines.l2);
// Up to 120 points: a long night has more than 40 calls.
{
  const night = Array.from({ length: 130 }, (_, i) => `37.${300 + i},-81.${200 + i}`).join(";");
  const z = await mcp("post_create", { text: post("Mercer County, WV"), image: { ...lines, mode: "pins", pts: night } });
  assert.equal(img(z.id).pts.split(";").length, 120); assert.equal(parsePoints(night).length, 120);
}
// A point far from the rest is pointed out.
const far = await mcp("post_update", { id: a.id, version: b.version, text: post("Mercer County, WV"), image: { pts: "37.31,-81.25;37.25,-81.20;39.31,-81.25" } });
assert.match(far.image, /WARNING: 39\.310,-81\.250/);
// Communities by name are looked up in their county; one not found is left off and named; none left = the county map.
const g = await mcp("post_create", { text: post("Mercer County, WV"), image: { ...lines, mode: "pins", pts: "37.256,-81.200;Green Valley, Mercer County, WV~;Nowhere, Mercer County, WV~" } });
assert.equal(img(g.id).pts, "37.256,-81.200;37.309,-81.143~"); assert.match(g.image, /2 points marked; not found, left off the map: Nowhere/);
const h = await mcp("post_create", { text: post("Mercer County, WV"), image: { ...lines, pts: "Nowhere, Mercer County, WV~" } });
assert.deepEqual(img(h.id), { ...lines, mode: "county" }); assert.match(h.image, /no points/);
// The county map in place of the points, and back again.
const c = await mcp("post_update", { id: a.id, version: far.version, text: post("Mercer County, WV"), image: { mode: "county", q: "Mercer County, WV" } });
assert.equal(img(a.id).pts, undefined); assert.equal(img(a.id).mode, "county"); assert.equal(img(a.id).lat, "37.40000");
await mcp("post_update", { id: a.id, version: c.version, text: post("Mercer County, WV"), image: { pts: "37.31,-81.25;37.25,-81.20" } });
assert.deepEqual(img(a.id), { ...lines, mode: "pins", pts: "37.310,-81.250;37.250,-81.200" });
// No image sent: one county gets its map; a region has no one place, so it gets none.
const d = await mcp("post_create", { text: post("Mercer County, WV") });
assert.deepEqual(img(d.id), { e: "⚠️", l1: "STORM DAMAGE", l2: "Multiple locations", l3: "Mercer Co, WV", mode: "county", q: "Mercer County, WV", lat: "37.40000", lon: "-81.10000" });
const e = await mcp("post_create", { text: post("Example Area") });
assert.equal(img(e.id), null);
const f = await mcp("post_create", { text: post("Mercer County, WV and Raleigh County, WV") });
assert.equal(img(f.id), null);
// LIVE: each new call redraws the map without using up text edits; a roundup that gained a call with no new map is told so.
sq.prepare("UPDATE posts SET state = 'published', fb_id = 'publer:1', published_at = ? WHERE id = ?").run(Date.now() - 1000, a.id);
sq.prepare("UPDATE post_versions SET at = 0").run();
Object.assign(env, { PUBLISHER: "publer", PUBLER_KEY: "k", PUBLER_WORKSPACE: "w", PUBLER_ACCOUNTS: "1", LIVE_EDIT_MAX_PER_HOUR: "2" });
const ver = () => sq.prepare("SELECT version, text FROM posts WHERE id = ?").get(a.id);
const add = (t, ...b) => t.replace("\n\nInformation", `\n${b.map((x) => `• ${x}: tree down (1:10 PM)`).join("\n")}\n\nInformation`);
const live = async (text, pts) => mcp("post_update", { id: a.id, version: ver().version, text, ...(pts ? { image: { pts } } : {}) });
let L = await live(add(ver().text, "Oak Road"), "37.31,-81.25;37.25,-81.20;37.30,-81.22");
assert.equal(L.checks, undefined); assert.match(L.image, /3 points marked/);
L = await live(add(ver().text, "Elm Road", "Ash Road"));
assert.match(L.checks.join(), /not redrawn for the new calls \(Elm Road; Ash Road\)/); // 2 text edits: the redraw between them didn't count
// A roundup gets three times the edits an hour (2 set, so 6), text and redraws each.
for (const r of ["Pine Road", "Beech Road", "Birch Road", "Cedar Road"]) assert.equal((await live(add(ver().text, r))).state, "published");
assert.match(await live(add(ver().text, "Fir Road")), /^ERR error: refused: post \d+ is live and was already edited 6 times/);
assert.match((await live(ver().text, "37.31,-81.25;37.25,-81.20;37.30,-81.22;37.28,-81.21")).image, /4 points marked/); // the redraw still goes through
for (let i = 1; i <= 4; i++) assert.match((await live(ver().text, `37.31,-81.25;37.25,-81.2${i}`)).image, /2 points marked/);
assert.match(await live(ver().text, "37.31,-81.25;37.25,-81.20"), /^ERR error: refused: the image of live post \d+ was already edited 6 times/); // with its own limit
for (const k of ["PUBLISHER", "PUBLER_KEY", "PUBLER_WORKSPACE", "PUBLER_ACCOUNTS", "LIVE_EDIT_MAX_PER_HOUR"]) delete env[k];
// AUTO-POSTING A ROUNDUP: scheduled with pins (no single lat/lon), published when due; a county that may not auto-post,
// in the header or only above the bullets, keeps it a draft and can't join it later.
{
  Object.assign(env, { AUTO_POST_COUNTIES: "Mercer County, WV; Raleigh County, WV", STORM_AUTO_POST: "winter", IMAGES: "on" });
  const winter = (area, lines, kind = "Winter Weather") => `⚠️ ${kind} Calls · Multiple locations · ${area} · Dec 27, 2026, 7:05 PM\n\nCrews are responding to slide-offs.\n\n${lines.map((c) => `${c}\n• Oak Road: stuck vehicle (7:10 PM)`).join("\n\n")}\n\nInformation is from live scanner transcriptions and may not be complete or accurate.`;
  const M = "Mercer County, WV", R = "Raleigh County, WV", G = "Greenbrier County, WV";
  const image = { ...lines, l1: "WINTER WEATHER", mode: "pins", pts: "37.31,-81.25;37.25,-81.20" };
  sq.prepare("UPDATE posts SET created_at = 1").run(); // the roundups above are another storm's
  const make = (text) => mcp("post_create", { text, image, auto_post_minutes: 10 });
  assert.match((await make(winter(`${M} and ${G}`, [M, G]))).held, /may not auto-post: Greenbrier County, WV;/);
  assert.match((await make(winter("Example Area", [M, G]))).held, /Greenbrier/);
  assert.match((await make(winter("Example Area", []))).held, /names no county/);
  assert.match((await make(winter(M, [M], "Storm Damage"))).held, /STORM_AUTO_POST is winter/);
  env.STORM_AUTO_POST = "off"; assert.match((await make(winter(M, [M]))).held, /is off/); env.STORM_AUTO_POST = "winter";
  const ok = await make(winter(`${M} and ${R}`, [M, R]));
  assert.equal(ok.state, "scheduled"); assert.equal(ok.held, undefined); assert.equal(ok.map_warning, undefined);
  assert.match(await make(winter(M, [M])), /roundup post \d+ \(scheduled\) is already open/); // an overlapping run
  const joined = winter(`${M}, ${R} and ${G}`, [M, R, G]);
  assert.match(await mcp("post_update", { id: ok.id, version: 1, text: joined }), /may not auto-post/);
  sq.prepare("UPDATE posts SET state = 'published', published_by = 'worker' WHERE id = ?").run(ok.id);
  assert.match(await mcp("post_update", { id: ok.id, version: 1, text: joined }), /may not auto-post/);
  // Due: the cron's own checks let a pins map through.
  sq.prepare("UPDATE posts SET state = 'scheduled', published_by = NULL, auto_post_at = 1 WHERE id = ?").run(ok.id);
  Object.assign(env, { PUBLISHER: "publer", PUBLER_KEY: "k", PUBLER_WORKSPACE: "w", PUBLER_ACCOUNTS: "1" });
  const jobs = []; await W.scheduled({ cron: "* * * * *" }, env, { waitUntil: (p) => jobs.push(p) }); await Promise.allSettled(jobs);
  const after = sq.prepare("SELECT state, note FROM posts WHERE id = ?").get(ok.id);
  assert.ok(!/^held/.test(after.note || "") && after.state !== "draft", JSON.stringify(after));
  // One the owner published takes any county, and a roundup has room to grow.
  sq.prepare("UPDATE posts SET state = 'published', fb_id = 'publer:9', published_by = 'owner', published_at = 1 WHERE id = ?").run(ok.id);
  const v = sq.prepare("SELECT version FROM posts WHERE id = ?").get(ok.id).version;
  assert.equal((await mcp("post_update", { id: ok.id, version: v, text: joined })).state, "published");
  // Twice the size limits of a single-incident post: about 1,000 characters out in one edit goes through, a wipe does not.
  const bullets = (n) => Array.from({ length: n }, (_, i) => `• Oak Road ${"x".repeat(60)}${i}: stuck vehicle (7:10 PM)`).join("\n");
  const long = joined.replace("• Oak Road: stuck vehicle (7:10 PM)", bullets(30));
  sq.prepare("UPDATE posts SET text = ?, version = version + 1 WHERE id = ?").run(long, ok.id);
  const lv = sq.prepare("SELECT version FROM posts WHERE id = ?").get(ok.id).version;
  sq.prepare("INSERT INTO post_versions (post_id, version, by, text, note, at) VALUES (?, ?, 'owner', ?, '', 1)").run(ok.id, lv, long);
  assert.match(await mcp("post_update", { id: ok.id, version: lv, text: long.replace(bullets(30), bullets(5)) }), /^ERR error: refused: .* removes? \d+ characters/);
  const some = await mcp("post_update", { id: ok.id, version: lv, text: long.replace(bullets(30), bullets(18)) });
  assert.equal(some.state, "published", JSON.stringify(some));
  // Over a whole storm there is no total on what is replaced: the next small edit is not refused for the ones before it.
  sq.prepare("UPDATE post_versions SET at = 1").run();
  let last = some;
  for (const n of [11, 5, 2]) {
    last = await mcp("post_update", { id: ok.id, version: last.version, text: long.replace(bullets(30), bullets(n)) });
    assert.equal(last.state, "published", JSON.stringify(last));
  }
  // Nor on what is added: a storm that runs all night never uses up a total. Only Facebook's own length limit holds.
  const row = () => sq.prepare("SELECT * FROM posts WHERE id = ?").get(ok.id);
  const county = row().text.split("\n").find((l) => / County, WV$/.test(l) && !l.includes("·"));
  for (let i = 0; i < 20; i++) {
    sq.prepare("UPDATE post_versions SET at = 1").run();
    last = await mcp("post_update", { id: ok.id, version: row().version, lines: { add: Array.from({ length: 10 }, (_, j) => ({ under: county, line: `Elm Road ${"y".repeat(80)}${i}-${j}: vehicle in the ditch (2:32 AM)` })) } });
    assert.equal(last.state, "published", JSON.stringify(last));
  }
  assert.ok(row().text.length > 20000);
  // LINES: one bullet in, one changed, one out, a new county before the footer; everything else stays as it was.
  const was = row().text, foot = was.split("\n").at(-1);
  sq.prepare("UPDATE post_versions SET at = 1").run();
  last = await mcp("post_update", { id: ok.id, version: row().version, lines: JSON.stringify({ add: [{ under: county, line: "• Ash Road: tree down (3:01 AM)" }, { under: "Summers County, WV", line: "Beach Road: tree down (3:09 AM)" }], replace: [{ find: `Elm Road ${"y".repeat(80)}0-1:`, line: "Elm Road: cleared (3:02 AM)" }, { find: `Elm Road ${"y".repeat(80)}0-2:`, line: "" }] }) });
  assert.equal(last.state, "published", JSON.stringify(last));
  const got = row().text.split("\n");
  assert.ok(got.indexOf("• Ash Road: tree down (3:01 AM)") > got.indexOf(county));
  assert.equal(got[got.indexOf("Summers County, WV") + 1], "• Beach Road: tree down (3:09 AM)");
  assert.ok(row().text.endsWith("\n• Beach Road: tree down (3:09 AM)\n\n" + foot), row().text.slice(-400));
  assert.ok(got.includes("• Elm Road: cleared (3:02 AM)") && !row().text.includes("y0-2:"));
  const kept = new Set(got); assert.equal(was.split("\n").filter((l) => !kept.has(l)).length, 2);
  const now = row();
  for (const [args, why] of [[{ lines: { replace: [{ find: "Elm Road", line: "" }] } }, /starts \d+ lines of the post/], [{ lines: { add: [{ under: "Mercer", line: "x" }] } }, /each add needs under/], [{ lines: {} }, /lines needs/], [{ lines: { add: [{ under: county, line: "x" }] }, text: "y" }, /not both/], [{ lines: { replace: [{ find: county, line: "" }] } }, /starts \d+ lines|only a bullet/]])
    assert.match(await mcp("post_update", { id: ok.id, version: now.version, ...args }), why);
  assert.equal(row().text, now.text);
  sq.prepare("UPDATE posts SET text = ? WHERE id = ?").run(now.text.replace("• Ash Road", "• " + "z".repeat(60000) + "\n• Ash Road"), ok.id);
  assert.match(await mcp("post_update", { id: ok.id, version: now.version, lines: { add: [{ under: county, line: "x (3:10 AM)" }] } }), /limit 60000/);
  sq.prepare("UPDATE posts SET text = ? WHERE id = ?").run(now.text, ok.id);
  // add_pts joins the points the image has.
  sq.prepare("UPDATE posts SET state = 'draft', image = ? WHERE id = ?").run(JSON.stringify({ e: "⚠️", l1: "WINTER WEATHER", l3: "Mercer Co, WV", mode: "pins", pts: "37.400,-81.100;37.500,-81.000~" }), ok.id);
  await mcp("post_update", { id: ok.id, version: row().version, lines: { add: [{ under: county, line: "Fir Road: tree down (3:11 AM)" }] }, image: { add_pts: "37.600,-80.900;37.400,-81.100" } });
  assert.equal(JSON.parse(row().image).pts, "37.400,-81.100;37.500,-81.000~;37.600,-80.900");
  const same = row().text; // the image alone, with no text
  assert.equal((await mcp("post_update", { id: ok.id, version: row().version, image: { add_pts: "37.700,-80.800" } })).state, "draft");
  assert.equal(JSON.parse(row().image).pts.split(";").length, 4); assert.equal(row().text, same);
  for (const k of ["PUBLISHER", "PUBLER_KEY", "PUBLER_WORKSPACE", "PUBLER_ACCOUNTS", "AUTO_POST_COUNTIES", "STORM_AUTO_POST", "IMAGES"]) delete env[k];
}
// THE STORM TRACKER is changed line by line; a long one is kept whole, and nothing is ever cut without a word.
{
  const tracker = async () => (await mcp("get_work", {})).storm_tracker?.text ?? null;
  await mcp("storm_save", { text: "" });
  assert.equal((await mcp("storm_save", { status: "🌩️ STORM · ACTIVE since 7:05 PM", add: ["7:01 PM | A | hill | stuck | open", "7:02 PM | B | bridge | ditch | open"] })).lines, 3);
  await mcp("storm_save", { add: ["7:09 PM | A | dip |\n stuck | open"], replace: [{ find: "7:01 PM | A", line: "7:01 PM | A | hill | stuck | cleared" }, { find: "7:02 PM", line: "" }] });
  assert.equal(await tracker(), "🌩️ STORM · ACTIVE since 7:05 PM\n7:01 PM | A | hill | stuck | cleared\n7:09 PM | A | dip | stuck | open");
  assert.equal((await mcp("storm_save", { add: ["7:09 PM | A | dip | stuck | open"] })).lines, 3); // a retry adds nothing
  assert.equal((await mcp("storm_save", { add: '["7:11 PM | A | ridge | stuck | open"]', replace: '[{"find":"7:09 PM","line":""}]' })).lines, 3); // lists sent as text
  assert.ok((await tracker()).endsWith("\n7:11 PM | A | ridge | stuck | open"));
  // One status line, always the first, also when it comes without its emoji or an older run left copies behind.
  await mcp("storm_save", { text: "🌩️ STORM · watching\nACTIVE since 7:05 PM · Roundup: post 1\nACTIVE since 7:05 PM · Roundup: post 1\n7:09 PM | A | dip | stuck | open\n7:11 PM | A | ridge | stuck | open" });
  await mcp("storm_save", { status: "ACTIVE since 7:05 PM · Roundup: post 1" });
  assert.equal(await tracker(), "🌩️ STORM · ACTIVE since 7:05 PM · Roundup: post 1\n7:09 PM | A | dip | stuck | open\n7:11 PM | A | ridge | stuck | open");
  // A run log that leaves storm calls for the next run comes back once, only while the storm is active.
  const left = "Skipped two medical calls.\nNOT DONE: storm calls from 3:41 are not in the roundup or the storm tracker. Next run should add them.";
  assert.match(await mcp("runlog_write", { run: "main", text: left }), /not saved yet: it leaves storm calls/);
  assert.equal((await mcp("runlog_write", { run: "main", text: left })).saved, true);
  assert.equal((await mcp("runlog_write", { run: "light", text: "STORM: 2 storm calls added to the roundup and tracker.\nTimeouts left for the next run." })).saved, true);
  const before = await tracker();
  for (const [args, why] of [[{ add: ["x"], replace: [{ find: "7:", line: "" }] }, /starts 2 tracker lines/], [{ replace: [{ find: "", line: "" }] }, /starts 0/], [{}, /nothing to save/], [{ text: "a", add: ["b"] }, /not both/]])
    assert.match(await mcp("storm_save", args), why);
  assert.equal(await tracker(), before);
  const big = Array.from({ length: 200 }, (_, i) => `8:00 PM | Mercer County, WV | road number ${i} | several vehicles in the ditch, tow truck called | open`);
  await mcp("storm_save", { add: big });
  assert.ok((await tracker()).length > 15000); assert.ok((await tracker()).endsWith(big.at(-1)));
  assert.match(await mcp("storm_save", { text: "x".repeat(60001) }), /limit 60000/);
  assert.ok((await tracker()).endsWith(big.at(-1)));
  await mcp("storm_save", { text: "" }); assert.equal(await tracker(), null);
}
// The review page's preview passes the points on to the image Worker.
await W.fetch(new Request("https://x/review/api/image?mode=pins&l1=X&pts=" + encodeURIComponent("37.31,-81.25;37.25,-81.20~"), { headers: { Cookie: "scribe_review=rt" } }), env, {});
assert.equal(drawn[0].get("pts"), "37.310,-81.250;37.250,-81.200~");

// Drawing: every mark is inside the map, however spread out, and the view never gets closer than 11.5.
for (const pts of ["37.31451,-81.25812~;37.25593,-81.20044;37.30493,-81.24257;37.33272,-81.2252;37.34031,-81.1355~", "37.3,-81.2", "37.3,-81.2;39.1,-83.4;38.4,-82.6", "37.2,-81.2;37.9,-81.21"]) {
  const list = parsePoints(pts), v = fitPoints(list);
  assert.ok(v.zoom <= 11.5);
  for (const p of list) { const { x, y } = projectPoint(p, v, v.zoom); assert.ok(x >= 100 && x <= WIDTH - 100 && y >= 120 && y <= MAP_HEIGHT - 70, `${pts}: ${x},${y}`); }
  const svg = buildSvg({ line1: "a", line2: "b", line3: "c", accent: "f2c94c", points: { list, center: v, zoom: v.zoom } });
  assert.equal((svg.match(/<g transform/g) || []).length, list.filter((p) => !p.area).length);
}
assert.ok(!buildSvg({ line1: "a", accent: "f2c94c" }).includes("<g transform"));
console.log("stormmap ok");

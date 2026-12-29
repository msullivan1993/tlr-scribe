// get_work's outcome_lines: each open incident lists the lines heard in its county since its dispatch that sound like
// how it ended, until the bot settles them (outcomes_checked); before that it can't be timed out or ended. The lines
// are real traffic from the crash posts that never got an update (2026-12-19 to 12-21 review), without personal data.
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
const env = { SEEN, DB, MCP_SECRET: "mcp_SECRET", CONTEXT: "on" };
const mcp = async (name, args) => { const r = await W.fetch(new Request("https://x/mcp", { method: "POST", headers: { Authorization: "Bearer mcp_SECRET" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), env, {}); const j = await r.json(); const t = j.result.content[0].text; return j.result.isError ? "ERR " + t : JSON.parse(t); };
await mcp("post_list", {}); // creates the tables
const now = Date.now();
const fmt = (o) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", ...o });
const at = (ago) => fmt({}).format(new Date(now - ago * 60000));
const dated = (ago) => fmt({ year: "numeric" }).format(new Date(now - ago * 60000));
const batch = (label, lines, status = "done") => sq.prepare("INSERT INTO items (kind, created_at, body, status, outcome) VALUES ('context', ?, ?, ?, 'read')")
  .run(now - 60000, "📎 CONTEXT (radio traffic, not an alert)\n\n" + lines.map(([ago, tg, text, radio]) => `🎙️ ${label} Public Safety / ${tg} [1/2] · 🕒 ${at(ago)}${radio ? ` · 🆔 ${radio}` : ""}\n📻 "${text}"`).join("\n\n"), status);
const addIncident = (title, place, track, ago = 90) => Number(sq.prepare("INSERT INTO incidents (created_at, updated_at, title, track) VALUES (?, ?, ?, ?)")
  .run(now - (ago - 6) * 60000, now, `${title} · ${place} · ${dated(ago)}`, track).lastInsertRowid);
const open = async (id) => (await mcp("get_work", {})).open_incidents.find((x) => x.id === id);

// [title, place, channel label, track, lines that must be listed, lines that must not]
const CASES = [
  ["🚗 Vehicle Crash", "6200 block of KY 321 · Auxier, Floyd County, KY", "Floyd KY", "Stations: Auxier VFD (Sta. 500)\nUnits: ",
    ["104 SHOW ME 97 ON THIS 45 DO YOU HAVE LAW ENFORCEMENT EN ROUTE", "SHOW OFF IN THE EAST 98 TO THE 45 ON 321", "ITS GOING TO BE 45 ALL OCCUPANTS REFUSING EMS", "SIGNAL 8 ON LZ ITS 45"],
    ["I HAVE 5 STARTING WITH THE CALLER", "ENGINE 2 BACK OUT AT 3 104 1043", "MAKING CONTACT AT THE HOUSE WITH THE CALLER", "EN ROUTE TO THE FUNERAL HOME"]],
  ["🚗 Vehicle Crash", "400 block of Ohio River Road · Lloyd, Greenup County, KY", "Greenup KY", "Stations: Lloyd FD (Sta. 60)\nUnits: Medic 2, deputy SO 5",
    ["WERE GOING TO HAVE THIS SECTION OF OHIO RIVER ROAD SHUT DOWN FOR A ROADWAY DEBRIS", "ALL 6 UNITS CLEAR OF SCENE BACK IN ROUTE TO STATION", "ROADWAY IS OPEN SCENE CLEAR", "MEDICS WILL BE CLEAR SCENE AND THE REAR VEHICLE IS OFF"],
    ["CAN YOU START TOWARDS BRIDGES THEYVE GOT AN INDIVIDUAL THERE", "IM BACK IN THE CAR", "ILL BE UP THERE SOON AGAIN", "DISPATCH TO MEDIC 4 SIGNAL 6"]],
  ["🚗 Vehicle Crash", "Marcum Trucking Drive · Verdunville, Logan County, WV", "Logan WV", "Stations: Verdunville VFD (Sta. 900), Cora VFD (Sta. 700)\nUnits: Medic 30",
    ["YEAH SINGLE VEHICLE EVERYBODY IS OUT OF THE VEHICLE WALKING ONE LANE", "FIRE COMPANY 900 FOR UNITS ON SCENE YOU CAN CANCEL 830", "WE WILL BE CLEAR WITH THE REFUSAL", "THE FIRE DEPARTMENT IS WANTING TO KNOW IF THEY CAN HOOK TO THIS VEHICLE THEY GOT A PATIENT REFUSAL", "YOU CAN GO AHEAD AND LET THE TRAFFIC FLOW DOWN THIS WAY"],
    ["EVERYTHING IS 104 HERE THEYVE GOT A NEW DOOR MECHANISM INSTALLED", "GO AHEAD AND LEAVE THE LOG AT CASTLE", "WHERE YOU AT"]],
  ["🚗 Vehicle Crash with Injuries", "US 35 westbound · Gallia County, OH", "Gallia OH", "Units: Medic 96, Medic 94",
    ["FEMALE PASSENGER MVC AIRBAG DEPLOYMENT RIGHT SHOULDER RIGHT ARM PAIN", "FEMALE RESTRAINED DRIVER SIDE SWIPE ACCIDENT COMPLAINING OF LEFT RIB PAIN"],
    ["WHAT IS YOUR 39", "ILL BE 37 AT QUAIL CREEK DRIVE", "122 IS ON THE SCENE", "IVE LOOKED FOR THAT VEHICLE NEGATIVE CONTACT"]],
  ["🚗 Vehicle Crash, Possible Entrapment", "State Route 335 and State Route 776 · Madison Township, Scioto County, OH", "Scioto OH", "Stations: Stockdale VFD (Sta. 1200)\nUnits: Squad 3",
    ["SQUAD 3 STOP JUST ADVISING EVERYONE IS OUT OF THE VEHICLE", "103 YOU CAN DISREGARD EVERY VAC", "WE ARE GOING TO BE CLEAR SCENE AND RETURNING ON TWO PATIENT REFUSALS", "YOU CAN MARK ALL OUR UNITS CLEAR 335776 ENROUTE BACK TO STATION"],
    ["WHERE THOSE CONES ARE IS A BIG HOLE IN THE ROAD NOTHING BUT GRAVEL", "YEAH WERE 37 AND HES NOT HERE"]],
  ["🚗 Vehicle Crash", "West Emmitt Avenue · Waverly, Pike County, OH", "Pike OH", "Units: ",
    ["SQUADRONS CLEAR SCENE NEGATIVE TRANSPORT"], ["CAN YOU GIVE ME A 19"]],
  ["🚗 Vehicle Crash, No Injuries", "300 block of North Kanawha Street · Beckley, Raleigh County, WV", "Raleigh WV", "Units: Engine 1",
    ["ALL VEHICLES EN ROUTE TO THE ROADWAY EXPECT THE FIRE IS CLEAR SCENE CANAL 3", "THE VEHICLES ARE OUT OF THE ROADWAY AND ALL PATIENTS ARE WITH EMS ALL FIRE DEPARTMENTS ARE CLEAR", "WE ARE CLEAR OF THAT SCENE AMA ON FILE AVAILABLE"],
    ["YOU CAN SHOW ME CLEAR SNR", "WHO IS OUT ON THE WRECK AT NORTH KANAWHA", "YOU CAN GO AHEAD AND CLEAR THAT I DONT SEE THE VEHICLE ANYWHERE"]],
  ["🚗 Vehicle Crash", "US 35 eastbound, MM 4 · Concord Township, Ross County, OH", "Ross OH", "Stations: Concord Twp (Sta. 600)\nUnits: 616",
    ["CLEAR 35 WITH A REFUSAL"], ["COPY THAT YOURE OUT 165 IN SERVICE", "EN ROUTE TO YOUR FACILITY CHIEF COMPLAINT NAUSEA AND ABDOMINAL PAIN"]],
  ["🚗 Vehicle Crash, Possible Entrapment", "I-64 westbound, MM 167 · Gregoryville, Carter County, KY", "Carter KY", "Stations: Grayson FD (Sta. 1)\nUnits: ",
    ["101 DISPATCH 101 IM ON SCENE I 64 ONE PATIENT HAND INJURY OTHER DAYS OKAY ONE VEHICLE VERSUS DEER COPY THAT 16", "FIRE DEPARTMENT ON SCENE ADVISING ITS GOING TO BE A SINGLE VEHICLE ONE PATIENT WITH A HAND INJURY", "KSP SHOULD BE HEADED THAT DIRECTION ITS JUST GOING TO BE VEHICLE VERSUS DEER"],
    ["AC 10 SHOW ME ON SCENE", "YOU WANT ME TO BRING AN ENGINE"]],
];
const ids = [];
for (const [title, place, label, track, yes, no] of CASES) {
  const id = addIncident(title, place, track);
  ids.push(id);
  batch(label, [[95, "DISP", "OLD CALL TWO PATIENT REFUSALS"], ...yes.map((t, i) => [60 - i * 5, "DISP", t]), ...no.map((t, i) => [30 - i * 4, "OTHER", t])]);
}
for (const [i, [title, place, , , yes, no]] of CASES.entries()) {
  const got = ((await open(ids[i])).outcome_lines || []).map((x) => x.text);
  for (const t of yes) assert.ok(got.includes(t), `${place}: missed "${t}"`);
  for (const t of no) assert.ok(!got.includes(t), `${place}: should not list "${t}"`);
  assert.ok(!got.some((t) => /OLD CALL/.test(t)), "before the dispatch: left out");
}
// A line another county said is never listed, and the unit tie is marked.
const gallia = (await open(ids[3])).outcome_lines;
assert.ok(gallia.every((x) => /^Gallia OH/.test(x.channel)), JSON.stringify(gallia));

// A tied unit's or radio's plain status counts; the same words from an unknown unit don't.
const m = addIncident("🚗 Vehicle Crash", "US 23 · Pikeville, Pike County, KY", "Units: Medic 96\nRadios: 7391078");
batch("Pike KY", [[50, "EMS", "96 IS TRANSPORTING ONE FEMALE"], [45, "FIRE", "WELL BE CLEAR AND RETURNING", "7391078"], [40, "EMS", "44 IS TRANSPORTING ONE MALE"], [35, "FIRE", "WELL BE CLEAR AND AVAILABLE", "5555555"]]);
const tied = (await open(m)).outcome_lines;
assert.deepEqual(tied.map((x) => [x.kind, x.same_unit]), [["transported", true], ["clear", true]], JSON.stringify(tied));

// Fire words count for a fire, not for a crash; a crash code says nothing about a fire.
const f = addIncident("🔥 Working Structure Fire", "Main Street · Grayson, Carter County, KY", "Units: Engine 1");
batch("Carter KY", [[50, "FIRE", "THE FIRE IS OUT CHECKING FOR EXTENSION"], [45, "LAW", "ILL BE OUT ON A 45 ON US 60"]]);
assert.deepEqual((await open(f)).outcome_lines.map((x) => x.kind), ["result"]);
// Copies of one call on two channels are listed once. Rail records (no county in the title) get nothing.
const d = addIncident("🚗 Vehicle Crash", "US 60 · Ashland, Boyd County, KY", "Units: ");
batch("Boyd KY", [[50, "BCFIREF1", "COMMAND TERMINATED ALL UNITS CLEAR"], [49, "BCLAWF1", "COMMAND TERMINATED ALL UNITS CLEAR"]]);
assert.equal((await open(d)).outcome_lines.length, 1);
sq.prepare("INSERT INTO incidents (created_at, updated_at, title, track) VALUES (?, ?, 'Q303 northbound', '')").run(now - 3600000, now);
assert.ok(!(await mcp("get_work", {})).open_incidents.find((x) => x.title === "Q303 northbound").outcome_lines);

// Kind "location" (2026-12-29, Catlettsburg): a road call whose title has only a range lists a unit's cross road, heard on
// the record's channel soon after the page. Not from another channel, not late, not once the title is exact, not for a house.
{
  const place = (loc) => `${loc} · Catlettsburg, Boyd County, KY`;
  const track = "Units: \nChannels: CFD Fire F11 (21019/1926)";
  const mouth = "I AM GOING TO BE LAYING HERE AT THE MOUTH OF 28TH STREET WE HAVE A CAR PULLING OFF COPY I AM BEING 28TH STREET";
  const a = addIncident("🚗🔥 Vehicle Fire", place("US 23 between the 3100 block of Louisa and 25th Street"), track, 80);
  const b = addIncident("🚗🔥 Vehicle Fire", place("US 23 near 28th Street"), track, 80);
  const c = addIncident("🔥 Structure Fire", place("3100 block of Sample Street"), track, 80);
  batch("Boyd KY", [[79, "CFD Fire F11", mouth], [78, "CFD Fire F11", "GO AHEAD I WILL BE ON SCENE WITH THEM"], [77, "BCSO", "OUT WITH ONE AT 30TH STREET"], [40, "CFD Fire F11", "WE ARE AT 36TH STREET"]]);
  const loc = async (id) => ((await open(id)).outcome_lines || []).filter((x) => x.kind === "location").map((x) => x.text);
  assert.deepEqual(await loc(a), [mouth]);
  assert.deepEqual([await loc(b), await loc(c)], [[], []]);
}

// Until every listed line is settled the post can't time out and the record can't end.
const id = ids[5]; // Waverly
const text = `${sq.prepare("SELECT title FROM incidents WHERE id = ?").get(id).title}\n\nPike County EMS is responding to a single-vehicle crash on West Emmitt Avenue.`;
const post = await mcp("post_create", { text, incident_id: id });
assert.ok(post.id, JSON.stringify(post));
const cur = (await mcp("post_list", {})).posts.find((p) => p.id === post.id);
const past = cur.text.replace("is responding", "responded");
let r = await mcp("post_update", { id: post.id, version: cur.version, text: past });
assert.match(String(r), /not ready to time out.*NEGATIVE TRANSPORT/s);
assert.match(String(await mcp("incident_end", { id })), /not ready to end/);
const key = (await open(id)).outcome_lines[0].key;
const before = sq.prepare("SELECT title, track FROM incidents WHERE id = ?").get(id);
assert.deepEqual(await mcp("incident_save", { id, outcomes_checked: [key] }), { id, outcomes_checked: 1 });
assert.deepEqual({ ...sq.prepare("SELECT title, track FROM incidents WHERE id = ?").get(id) }, { ...before }, "settling lines leaves the record alone");
assert.ok(!(await open(id)).outcome_lines);
r = await mcp("post_update", { id: post.id, version: cur.version, text: past });
assert.ok(r.version > cur.version, JSON.stringify(r));
assert.ok((await mcp("incident_end", { id })).ended);
// A line heard after the end still reaches the next run, on recently_ended.
batch("Pike OH", [[1, "FIRE", "ALL UNITS ARE CLEAR OF THE SCENE"]]);
assert.equal((await mcp("get_work", {})).recently_ended.find((x) => x.id === id).outcome_lines.length, 1);
// An update with a real UPDATE line is never blocked, and a record whose post is gone ends freely.
const g = await mcp("post_create", { text: `${sq.prepare("SELECT title FROM incidents WHERE id = ?").get(ids[7]).title}\n\nConcord Township Fire/EMS is responding to a crash on US 35.`, incident_id: ids[7] });
const gc = (await mcp("post_list", {})).posts.find((p) => p.id === g.id);
const lines = gc.text.split("\n"); lines[2] = "Concord Township Fire/EMS responded to a crash on US 35."; lines.splice(3, 0, "", "UPDATE 8:09 AM: One person declined treatment. Concord Township Fire/EMS has cleared the scene.");
assert.ok((await mcp("post_update", { id: g.id, version: gc.version, text: lines.join("\n") })).version > gc.version);
assert.ok((await mcp("incident_end", { id: ids[4] })).ended, "no post: ends freely");
assert.ok((await mcp("incident_end", { id: m, outcomes_checked: tied.map((x) => x.key) })).ended);
env.OUTCOME_LINES = "off";
assert.ok(!(await mcp("get_work", {})).open_incidents.some((x) => x.outcome_lines));
assert.ok((await mcp("incident_end", { id: ids[7] })).ended);
console.log("outcomes ok");

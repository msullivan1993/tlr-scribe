// Power outages (OUTAGE_MAPS): Kubra and Touchstone maps read into the "outages" note, covered counties only,
// a significant-outage notice once, quiet failure when a map breaks, and get_work's power_outages.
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

let floydOut = 1277, bigSandyDown = false, kubraBroken = false, pushes = [], cfgReads = 0;
const SC = "23dcd38e-2573-4e20-a463-959b11cae011", VIEW = "60f31606-5702-4a1e-a74c-08d866b7a6fa", DEP = "d9bd6335-81e2-4f29-9909-8056874f0143";
globalThis.fetch = async (u, init = {}) => {
  const url = new URL(String(u));
  if (url.host === "kubra.io" && url.pathname.includes("/fe-sc/")) { // FirstEnergy: no county report, a county map layer
    if (url.pathname.endsWith("/currentState")) return Response.json({ stormcenterDeploymentId: "fe-dep", data: { interval_generation_data: "data/fe-1" } });
    if (url.pathname.includes("/configuration/")) return Response.json({ config: { layers: { data: { interval_generation_data: [{ type: "THEMATIC", areaType: "county", source: ["public/thematic-8/thematic_areas.json"] }] } } } });
  }
  if (url.host === "kubra.io" && url.pathname === "/data/fe-1/public/thematic-8/thematic_areas.json") return Response.json({ file_data: [
    { id: "WV|WEST VIRGINIA|FAYETTE|county", title: "FAYETTE", desc: { name: "FAYETTE", n_out: 2, cust_s: 9000, cust_a: { val: 120 }, etr: null } },
    { id: "MD|MARYLAND|WASHINGTON|county", title: "WASHINGTON", desc: { name: "WASHINGTON", n_out: 1, cust_s: 54585, cust_a: { val: 19 } } }] });
  if (url.host === "kubra.io") {
    if (kubraBroken) return new Response("<html>", { status: 503 });
    if (url.pathname.endsWith("/currentState")) return Response.json({ stormcenterDeploymentId: DEP, data: { interval_generation_data: "data/abc-123" } });
    if (url.pathname.includes("/configuration/")) { cfgReads++; return Response.json({ version: 1, config: JSON.stringify({ reports: { data: { interval_generation_data: [
      { reportName: "z", source: "public/reports/zip_report.json", areaType: "zip" },
      { reportName: "c", source: "public/reports/county_report.json", areaType: "county" }] } } }) }); }
    if (url.pathname === "/data/abc-123/public/reports/county_report.json") return Response.json({ file_data: { areas: [
      { key: "county", name: "Floyd", state: "KY", cust_a: { val: floydOut }, cust_s: 14166, n_out: 3, etr: "2026-12-10T17:30:00Z" },
      { key: "county", name: "Pike", state: "KY", cust_a: { val: 4 }, cust_s: 31145, n_out: 1, etr: null },
      { key: "county", name: "Rowan", state: "KY", cust_a: { val: 900 }, cust_s: 1111, n_out: 2, etr: null }] } });
  }
  if (url.host === "outagemap.bigsandyrecc.com") {
    if (bigSandyDown) throw new Error("connect timeout");
    if (url.pathname === "/data/boundaries.json") return Response.json([{ name: "Counties2", boundaries: [
      { name: "FLOYD", customersOutNow: 40, customersServed: 5526 }, { name: "JOHNSON", customersOutNow: 0, customersServed: 5278 }] }]);
  }
  if (url.host === "outagemap-data.cloud.coop" && url.pathname === "/buckeyerec/Hosted_Outage_Map/summary.json") return Response.json({ totalServed: 18925, regionDataSets: [
    { id: "Counties", description: "Counties", regions: [{ id: "Lawrence County", numberOut: 60, numberServed: 5501 }, { id: "Gallia County", numberOut: 300, numberServed: 5753 }] }] });
  if (url.host === "api.pushover.net") { pushes.push(String(init.body)); return Response.json({ status: 1 }); }
  return new Response("{}", { status: 404 });
};
const env = { DB, SEEN, MCP_SECRET: "s", PUSHOVER_TOKEN: "p", PUSHOVER_USER: "u", WEATHER: "off",
  COVERAGE_COUNTIES: "Floyd County, KY; Pike County, KY; Johnson County, KY; Lawrence County, OH; Fayette County, WV",
  OUTAGE_MAPS: `Kentucky Power=kubra:${SC}/${VIEW}; Big Sandy RECC=touchstone:KY:https://outagemap.bigsandyrecc.com; Buckeye Rural=coop:OH:https://buckeyerec.outagemap.coop/; Mon Power=kubra:fe-sc/fe-view` };
const cron = async () => { kv.delete("out:at"); const p = []; W.scheduled({}, env, { waitUntil: (x) => p.push(x) }); await Promise.all(p); };
const note = () => (sq.prepare("SELECT text FROM notes WHERE key = 'outages'").get() || {}).text || "";
const mcp = async (name, args) => { const r = await W.fetch(new Request("https://x/mcp", { method: "POST", headers: { Authorization: "Bearer s" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), env, {}); const j = await r.json(); return JSON.parse(j.result.content[0].text); };

// First read sets each county's baseline: no jump yet, even at 1,317 out.
floydOut = 0; await cron();
let n = note();
assert.doesNotMatch(n, /JUMP since/, n);
floydOut = 1277; await cron(); // a sudden rise of 1,277 of 19,692 (6.5%) over the usual 40
n = note();
assert.match(n, /Floyd County, KY: 1,317 of 19,692 customers out \(6\.7%\) · Kentucky Power 1,277 \(3 outages, restore estimate \d{1,2}:30 [AP]M\) · Big Sandy RECC 40 · JUMP since \d{1,2}:\d\d [AP]M, from about 40 usually out/, n);
assert.match(n, /Lawrence County, OH: 60 of 5,501 customers out \(1\.1%\) · Buckeye Rural 60\n/, n);
assert.doesNotMatch(n, /Lawrence County, OH[^\n]*JUMP/, "steady counts are not jumps");
assert.match(n, /Fayette County, WV: 120 of 9,000 customers out \(1\.3%\) · Mon Power 120 \(2 outages\)/, n);
assert.doesNotMatch(n, /Rowan|Gallia|Washington/, "only covered counties");
assert.doesNotMatch(n, /Pike County/, "under 25 out is left off");
assert.equal(pushes.length, 0, "no notices from outages");

await cron(); // still in the jump; the county report address is cached
assert.match(note(), /Floyd[^\n]*JUMP since/);
assert.equal(cfgReads, 1);

const gw = await mcp("get_work", {});
assert.match(gw.power_outages.text, /Floyd County, KY: 1,317/);

bigSandyDown = true; await cron(); // one map failing: the rest still read, said so; the jump holds
n = note();
assert.match(n, /Floyd County, KY: 1,277 of 14,166[^\n]*JUMP/);
assert.match(n, /Not read this time: Big Sandy RECC\./);
bigSandyDown = false;

floydOut = 0; await cron(); // power back
n = note();
assert.match(n, /Jump over: Floyd County, KY\./, n);
await cron();
assert.doesNotMatch(note(), /JUMP since/);

// A slow rise (a storm building over hours) never becomes a jump: the baseline follows it.
for (const v of [100, 200, 300, 400, 500, 600, 700, 800]) { floydOut = v; for (let k = 0; k < 6; k++) await cron(); }
assert.match(note(), /Floyd County, KY: 840/);
assert.doesNotMatch(note(), /JUMP since/, note());
// Off when empty; a bad entry is skipped without throwing.
const before = note();
env.OUTAGE_MAPS = "Bogus=somethingelse:x"; await cron();
assert.equal(note(), before);
console.log("outages ok");

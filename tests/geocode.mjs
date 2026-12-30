// Image Worker geocoding: searches stay inside the incident's county, results outside it are not used, Census
// backs up Mapbox for addresses, other spellings and the street alone are tried before the area view.
import assert from "assert";
import fs from "fs";
let src = fs.readFileSync("../imageworker/src/index.js", "utf8");
src = src.replace(/^import .*$/mg, "").replace(/^const FONTS.*$/m, "").replace(/^const LOGO_B64.*$/m, "").replace("export default {", "const W = {") + "\nexport { expectedCounty, locate, normQuery, routeVariants, streetOnly, neighborAddress, W };";
fs.writeFileSync("geo_w.mjs", src);
const { expectedCounty, locate, normQuery, routeVariants, streetOnly, neighborAddress, W: IW } = await import("./geo_w.mjs");

// Fake Mapbox: the county lookup answers with Lawrence County OH; place searches answer from `mb`
// (q -> [county, type]); the Census answers from `cen` (q -> county).
let mb = {}, cen = {}, calls = [], cenAt = [-82.601, 38.501];
const feat = (county, type, name, extra = {}) => ({ geometry: { coordinates: [-82.6, 38.5] }, properties: { full_address: name, name, feature_type: type, context: county ? { district: { name: county }, region: { region_code: "OH" } } : { region: { region_code: "OH" } }, ...extra } });
globalThis.fetch = async (u) => {
  u = new URL(String(u));
  if (u.hostname === "api.mapbox.com") {
    const q = u.searchParams.get("q"), types = u.searchParams.get("types");
    calls.push(`${types}|${q}|${u.searchParams.get("bbox") ? "box" : ""}`);
    if (types === "district") return new Response(JSON.stringify({ features: [feat(null, "district", "Lawrence County", { full_address: "Lawrence County, Ohio, United States", bbox: [-82.9, 38.4, -82.4, 38.8] })] }));
    const hits = mb[q] || [];
    return new Response(JSON.stringify({ features: hits.map(([c, t, x]) => { const f = feat(c, t, (x && x.name) || q); if (x && x.at) f.geometry.coordinates = x.at; if (x && x.ctx) Object.assign(f.properties.context, x.ctx); return f; }) }));
  }
  if (u.hostname === "geocoding.geo.census.gov") {
    const q = u.searchParams.get("address"); calls.push(`census|${q}`);
    const c = cen[q];
    return new Response(JSON.stringify({ result: { addressMatches: c ? [{ coordinates: { x: cenAt[0], y: cenAt[1] }, matchedAddress: q.toUpperCase(), geographies: { Counties: [{ NAME: c }] }, addressComponents: { state: "OH" } }] : [] } }));
  }
  return new Response("{}");
};
const L3 = "Coal Grove, Lawrence Co, OH";
assert.deepEqual(expectedCounty(L3), { county: "lawrence", st: "OH", name: "Lawrence" });
assert.deepEqual(expectedCounty("Windsor Twp, Lawrence Co, OH"), { county: "lawrence", st: "OH", name: "Lawrence" });
assert.equal(expectedCounty("Van Lear, KY"), null);

// Query clean-up
assert.equal(normQuery("1200 block of Winchester Avenue, Ashland, KY"), "1200 Winchester Avenue, Ashland, KY");
assert.equal(normQuery("0-100 block Hitchcock Loop, Van Lear, KY"), "100 Hitchcock Loop, Van Lear, KY");
assert.equal(normQuery("KY 773 & Campbell Hollow Road, Carter County, KY"), "KY 773 and Campbell Hollow Road, Carter County, KY");
assert.deepEqual(routeVariants("12000 State Route 775, Scottown, OH", "OH"), ["12000 OH 775, Scottown, OH", "12000 State Route 775, Scottown, OH"]);
assert.deepEqual(routeVariants("9500 US Highway 60, Olive Hill, KY", "KY"), []);
assert.deepEqual(routeVariants("900 County Road 171, Lawrence County, OH", "OH"), []);
assert.deepEqual(streetOnly("1200 Winchester Ave, Ashland, KY"), ["Winchester Ave, Ashland, KY"]);
assert.deepEqual(streetOnly("KY 773 and Campbell Hollow Road, Carter County, KY"), ["KY 773, Carter County, KY", "Campbell Hollow Road, Carter County, KY"]);

// Mapbox wrong county, Census right: Census wins; the search is not boxed (a box makes Mapbox offer a similar street).
mb = { "100 High Street, Coal Grove, OH": [["Rowan County", "address"]] }; cen = { "100 High Street, Coal Grove, OH": "Lawrence County" };
let r = await locate("100 High Street, Coal Grove, OH", "pin", L3, "t");
assert.equal(r.pick.source, "Census");
assert.ok(!calls.some((c) => c.endsWith("|box")));
// Both right: Mapbox first. A later result in the list counts (limit 5), not only the first.
mb = { "100 High Street, Coal Grove, OH": [["Rowan County", "address"], ["Lawrence County", "address"]] };
r = await locate("100 High Street, Coal Grove, OH", "pin", L3, "t");
assert.equal(r.pick.source, "Mapbox"); assert.equal(r.pick.county, "Lawrence County");
// "block of" is stripped before searching.
mb = { "1200 Main Street, Coal Grove, OH": [["Lawrence County", "address"]] }; cen = {};
r = await locate("1200 block of Main Street, Coal Grove, OH", "block", L3, "t");
assert.ok(r.pick && r.pick.source === "Mapbox");
// A state route found under another spelling.
mb = { "12000 OH 775, Coal Grove, OH": [["Lawrence County", "address"]] }; cen = {};
r = await locate("12000 State Route 775, Coal Grove, OH", "block", L3, "t");
assert.ok(r.pick && !r.streetOnly);
// House number unknown anywhere: the street alone, flagged so it is drawn as a road area.
mb = { "Hall Road, Lawrence County, OH": [["Lawrence County", "street"]] }; cen = {};
r = await locate("4400 Hall Road, Lawrence County, OH", "block", "Windsor Twp, Lawrence Co, OH", "t");
assert.ok(r.pick); assert.equal(r.streetOnly, true);
// House number not found as written, but the street is: ask again with the street's ZIP and post office
// town (the Census needs them) and use the exact address when that finds it.
mb = { "Hall Road, Lawrence County, OH": [["Lawrence County", "street", { name: "Hall Road", ctx: { place: { name: "Ironton" }, postcode: { name: "45638" } } }]] };
cen = { "4400 Hall Road, Ironton, OH 45638": "Lawrence County" }; calls = [];
r = await locate("4400 Hall Road, Lawrence County, OH", "block", "Windsor Twp, Lawrence Co, OH", "t");
assert.ok(r.pick); assert.equal(r.pick.source, "Census"); assert.ok(!r.streetOnly);
assert.ok(calls.includes("census|4400 Hall Road, Ironton, OH 45638"));
// Nothing in the county: area view of the town from line 3, never a pin elsewhere.
mb = { "100 High Street, Coal Grove, OH": [["Rowan County", "address"]], "Coal Grove, Lawrence County, OH": [["Lawrence County", "place"]] }; cen = {};
r = await locate("100 High Street, Coal Grove, OH", "pin", L3, "t");
assert.equal(r.pick, null); assert.equal(r.fallback, true); assert.equal(r.area.mode, "town");
assert.ok(calls.includes("place,locality,neighborhood|Coal Grove, Lawrence County, OH|box"));
// No town match either (township): the county itself.
mb = {};
r = await locate("100 Nowhere Road, Lawrence County, OH", "pin", "Windsor Twp, Lawrence Co, OH", "t");
assert.equal(r.pick, null); assert.equal(r.area.mode, "county"); assert.equal(r.area.name, "Lawrence County");
// The same street name twice in one county: the town and the Census point decide, not the county alone.
{
  const q = "1700 17th Street, Portsmouth, OH", l3 = "Portsmouth, Scioto Co, OH", far = [-83.04011, 38.76091], city = [-82.97879, 38.74424];
  const inPlace = (name) => ({ ctx: { place: { name } } });
  const at = async (hits, c) => { mb = { [q]: hits }; cen = c ? { [q]: "Scioto County" } : {}; cenAt = city; return (await locate(q, "block", l3, "t")).pick; };
  // Mapbox lands on the other street, whatever it says about it: only the street, another town, or the same post office town.
  for (const h of [["Scioto County", "street", { at: far }], ["Scioto County", "address", { at: far, ...inPlace("West Portsmouth") }], ["Scioto County", "address", { at: far, ...inPlace("Portsmouth") }]]) {
    const p = await at([h], true);
    assert.equal(p.source, "Census"); assert.equal(p.lon, city[0]);
  }
  // Two Mapbox results in the county and no Census answer: the one in the named town.
  let p = await at([["Scioto County", "address", { at: far, ...inPlace("West Portsmouth") }], ["Scioto County", "address", { at: city, ...inPlace("Portsmouth") }]], false);
  assert.equal(p.source, "Mapbox"); assert.equal(p.lon, city[0]);
  // They agree (a block apart): Mapbox stays. No Census answer and one result: used as before.
  p = await at([["Scioto County", "address", { at: [-82.9795, 38.7443], ...inPlace("Portsmouth") }]], true);
  assert.equal(p.source, "Mapbox");
  p = await at([["Scioto County", "address", { at: far }]], false);
  assert.equal(p.source, "Mapbox");
}
// TWO ROADS (2026-12-29): the Census crossing wins over Mapbox's single street; a crossing Census lacks is as before.
{
  const q = "28th Street and Louella Street, Coal Grove, OH";
  mb = { [q]: [["Lawrence County", "street", { name: "28th Street" }]] }; cen = { [q]: "Lawrence County" };
  let x = await locate(q, "pin", L3, "t");
  assert.deepEqual([x.pick.source, x.pick.type], ["Census", "address"]);
  cen = {}; x = await locate(q, "pin", L3, "t");
  assert.equal(x.pick.source, "Mapbox");
}
// THE COUNTY NEXT DOOR (2026-12-30): a house number the county lacks, found with the same number, street and town in one
// bordering county of the same state. Made-up address; county boxes: Lawrence and Gallia touch, Ross does not.
{
  const boxes = { Lawrence: [-82.9, 38.4, -82.4, 38.8], Gallia: [-82.5, 38.6, -82.1, 39.0], Ross: [-83.4, 39.2, -82.7, 39.6] };
  let county = "Gallia County", town = "COAL GROVE", street = "SAMPLE VALLEY DR", more = [];
  globalThis.fetch = async (u) => {
    u = new URL(String(u));
    if (u.hostname === "api.mapbox.com") {
      const q = u.searchParams.get("q"), n = q.split(" County")[0];
      if (u.searchParams.get("types") === "district") return Response.json({ features: boxes[n] ? [feat(null, "district", `${n} County`, { full_address: `${n} County, Ohio, United States`, bbox: boxes[n] })] : [] });
      return Response.json({ features: [] });
    }
    const st = / WV$/.test(u.searchParams.get("address")) ? "WV" : "OH";
    return Response.json({ result: { addressMatches: [county, ...more].map((c) => ({ coordinates: { x: -82.45, y: 38.7 }, matchedAddress: `1540 ${street}, ${town}, ${st}, 45600`, geographies: { Counties: [{ NAME: c }] }, addressComponents: { state: st, city: town } })) } });
  };
  const q = "1540 SAMPLE VALLEY DRIVE, Coal Grove, OH", near = (x = q, l3 = L3, mode = "block") => neighborAddress(x, mode, l3, "t");
  const n = await near();
  assert.deepEqual([n.county, n.lat, n.lon, n.town], ["Gallia County, OH", 38.7, -82.45, "COAL GROVE"]);
  assert.equal((await locate(q, "block", L3, "t")).pick, null); // the county search itself is as strict as before
  const ask = async (x) => (await IW.fetch(new Request(`https://i/locate?key=k&mode=block&q=${encodeURIComponent(x)}&l3=${encodeURIComponent(L3)}`), { IMAGE_KEY: "k", MAPBOX_TOKEN: "t" }, {})).json();
  const j = await ask(q);
  assert.deepEqual([j.found, j.neighbor.county], [false, "Gallia County, OH"]);
  // Not used: no town, a street alone, another number, another town or street, two counties, one that does not border.
  assert.equal(await near("1540 SAMPLE VALLEY DRIVE", "Lawrence Co, OH"), null);
  assert.equal(await near("SAMPLE VALLEY DRIVE, Coal Grove, OH", L3, "road"), null);
  assert.equal(await near("1541 SAMPLE VALLEY DRIVE, Coal Grove, OH"), null);
  town = "IRONTON"; assert.equal(await near(), null); town = "COAL GROVE";
  street = "SAMPLE HILL DR"; assert.equal(await near(), null); street = "SAMPLE VALLEY DR";
  more = ["Ross County"]; assert.equal(await near(), null); more = [];
  county = "Ross County"; assert.equal(await near(), null);
  county = "Lawrence County"; assert.equal(await near(), null); assert.equal((await ask(q)).neighbor, undefined);
}
fs.unlinkSync("geo_w.mjs");
console.log("geocode ok");

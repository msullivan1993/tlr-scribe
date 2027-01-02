// /locate given a point (lat/lon, no q): what is there (community, city or village, Ohio township, county), from
// faked Mapbox and Census answers. The font, logo and wasm imports are stubbed: nothing is drawn.
import assert from "node:assert/strict";
import { register } from "node:module";
register("data:text/javascript," + encodeURIComponent(`
export async function load(url, ctx, next) {
  if (/\\.(ttf|png|wasm)$/.test(url)) return { format: "module", source: "export default new Uint8Array(0);", shortCircuit: true };
  return next(url, ctx);
}`));
const { default: worker } = await import("../src/index.js");
const env = { IMAGE_KEY: "test-key", MAPBOX_TOKEN: "pk.TEST" };
async function sign(params) {
  const canon = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("&");
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.IMAGE_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(canon)))].map((x) => x.toString(16).padStart(2, "0")).join("").slice(0, 40);
}
let mapbox, census;
const calls = [];
globalThis.fetch = async (u) => {
  u = new URL(String(u));
  calls.push(u.hostname);
  const body = u.hostname === "api.mapbox.com" ? mapbox : u.hostname === "geocoding.geo.census.gov" ? census : null;
  return body ? new Response(JSON.stringify(body)) : new Response("no", { status: 500 });
};
async function locate(q) {
  const p = new URLSearchParams(q);
  p.set("sig", await sign(p));
  const r = await worker.fetch(new Request("https://img.test/locate?" + p), env, {});
  return { status: r.status, body: await r.json().catch(() => null) };
}
const geo = (inc, sub, county) => ({ result: { geographies: {
  "Incorporated Places": inc ? [{ BASENAME: inc, NAME: inc + " village" }] : [],
  "County Subdivisions": sub ? [{ BASENAME: sub.split(" ")[0], NAME: sub }] : [],
  Counties: [{ NAME: county }] } } });

// Inside a village, in a township.
mapbox = { features: [{ properties: { feature_type: "place", name: "Sampleville", context: { region: { region_code: "oh" } } } }] };
census = geo("Sampleville", "Green township", "Scioto County");
let r = await locate({ lat: "38.7", lon: "-83.0", l3: "Sampleville, Scioto Co, OH" });
assert.equal(r.status, 200);
assert.deepEqual([r.body.reverse, r.body.incorporated, r.body.community, r.body.township, r.body.county, r.body.st, r.body.in_county],
  [true, "Sampleville", "Sampleville", "Green Township", "Scioto County", "OH", true]);
assert.deepEqual(calls.sort(), ["api.mapbox.com", "geocoding.geo.census.gov"]);

// Outside any town: the community on the map; a WV magisterial district is not a township.
mapbox = { features: [{ properties: { feature_type: "locality", name: "Sample Hollow", context: { place: { name: "Postville" }, region: { region_code: "WV" } } } }] };
census = geo(null, "District 2", "McDowell County");
r = await locate({ lat: "37.4", lon: "-81.5", l3: "McDowell Co, WV" });
assert.deepEqual([r.body.incorporated, r.body.community, r.body.township, r.body.in_county], ["", "Sample Hollow", "", true]);

// The point is in another county.
r = await locate({ lat: "37.4", lon: "-81.5", l3: "Wyoming Co, WV" });
assert.equal(r.body.in_county, false);

// Both services down: an empty answer, not an error.
mapbox = census = null;
r = await locate({ lat: "37.4", lon: "-81.5" });
assert.deepEqual([r.status, r.body.reverse, r.body.community, r.body.county], [200, true, "", ""]);

// Bad input and a bad signature.
assert.equal((await locate({ lat: "abc", lon: "-81.5" })).status, 400);
assert.equal((await locate({})).status, 400);
const bad = await worker.fetch(new Request("https://img.test/locate?lat=37.4&lon=-81.5&sig=0000"), env, {});
assert.equal(bad.status, 403);
// An address with no town: Mapbox offers another road in the county, the town searches find nothing, and Census has it
// with only the state (first answer in another county). A same-named address the map already has is left alone.
{
  const area = { geometry: { coordinates: [-82.5, 37.8] }, properties: { feature_type: "district", name: "Sample County", context: { region: { region_code: "KY" } } } };
  const mb = (name) => ({ geometry: { coordinates: [-82.6, 37.85] }, properties: { feature_type: "address", full_address: name, context: { district: { name: "Sample County" }, region: { region_code: "KY" } } } });
  const cs = (name, county, x, y) => ({ matchedAddress: name, coordinates: { x, y }, addressComponents: { city: name.split(", ")[1], state: "KY" }, geographies: { Counties: [{ NAME: county }] } });
  let street = mb("2722 Rockhut Rd, Mapletown, Kentucky 41500, United States");
  globalThis.fetch = async (u) => {
    u = new URL(String(u));
    if (u.hostname === "api.mapbox.com") return Response.json({ features: [u.searchParams.get("types") === "district" ? area : street] });
    const q = u.searchParams.get("address");
    return Response.json({ result: { addressMatches: q === "2722 LITTLE ROCK CABIN ROAD, KY" ? [cs("2722 LITTLE ROCKCABIN RD, FARTOWN, KY, 40000", "Other County", -84, 38), cs("2722 LITTLE ROCKCABIN RD, MAPLETOWN, KY, 41500", "Sample County", -82.46, 37.81)] : [] } });
  };
  const ask = { q: "2722 LITTLE ROCK CABIN ROAD", l3: "Sample Co, KY", mode: "block" };
  r = await locate(ask);
  assert.deepEqual([r.body.found, r.body.exact, r.body.name, r.body.lon], [true, true, "2722 LITTLE ROCKCABIN RD, MAPLETOWN, KY, 41500", -82.46], JSON.stringify(r.body));
  street = mb("2722 Little Rockcabin Rd, Mapletown, Kentucky 41500, United States");
  assert.equal((await locate(ask)).body.source, "Mapbox");
}
// CITY LIMITS (2027-01-01): the map mails the address as Portville, but it is inside Newville. A street alone is not checked.
{
  const ctx = { place: { name: "Portville" }, district: { name: "Scioto County" }, region: { region_code: "OH" } };
  let type = "address", limits = "Newville", asked = 0;
  globalThis.fetch = async (u) => {
    u = new URL(String(u));
    if (u.hostname === "api.mapbox.com") return Response.json({ features: [{ geometry: { coordinates: [-82.94, 38.74] }, properties: u.searchParams.get("types") === "district"
      ? { feature_type: "district", name: "Scioto County", context: { region: { region_code: "OH" } } }
      : { feature_type: type, full_address: "3700 Sample Avenue, Portville, Ohio 45600, United States", context: ctx } }] });
    if (!u.pathname.endsWith("/coordinates")) return Response.json({ result: { addressMatches: [] } });
    asked++;
    return limits === null ? new Response("no", { status: 500 }) : Response.json(geo(limits, null, "Scioto County"));
  };
  const ask = { q: "3700 Sample Avenue, Portville, OH", l3: "Portville, Scioto Co, OH", mode: "block" };
  r = await locate(ask);
  assert.deepEqual([r.body.found, r.body.town, r.body.incorporated], [true, "Portville", "Newville"]);
  limits = null; // Census down: the map point still comes back
  r = await locate(ask);
  assert.deepEqual([r.body.found, r.body.incorporated], [true, ""]);
  // Only Census has the house number (an estimated point): the limits are not asked.
  const mbFetch = globalThis.fetch; asked = 0;
  globalThis.fetch = async (u) => { u = new URL(String(u));
    if (u.hostname === "api.mapbox.com" && u.searchParams.get("types") !== "district") return Response.json({ features: [] });
    if (u.hostname !== "api.mapbox.com" && !u.pathname.endsWith("/coordinates")) return Response.json({ result: { addressMatches: [{ matchedAddress: "3700 SAMPLE AVE, PORTVILLE, OH, 45600", coordinates: { x: -82.9, y: 38.7 }, addressComponents: { city: "PORTVILLE", state: "OH" }, geographies: { Counties: [{ NAME: "Scioto County" }] } }] } });
    return mbFetch(u); };
  r = await locate(ask);
  assert.deepEqual([r.body.found, r.body.source, r.body.incorporated, asked], [true, "Census", "", 0]);
  globalThis.fetch = mbFetch;
  type = "street"; asked = 0;
  r = await locate({ ...ask, q: "Sample Avenue, Portville, OH", mode: "road" });
  assert.deepEqual([r.body.found, r.body.incorporated, asked], [true, "", 0]);
}
console.log("locate ok");

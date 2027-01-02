// TLR Scribe map image Worker.
// GET /map.png?sig=<HMAC>&e=🔥&l1=STRUCTURE FIRE&l2=Working fire&l3=Ashland, Boyd Co, KY
//              &q=1200 Winchester Avenue, Ashland, KY&mode=pin|block|road|mile|town|county
//              (or &lat=..&lon=.. instead of q); optional &z=17 to set the zoom
//              &map=off draws only the text and logo (a 1.91:1 banner, no map) (no geocoding, no Mapbox call); the main Worker
//              adds it to every image while its IMAGE_MAP variable is "off".
//              &mode=pins&pts=<lat>,<lon>;<lat>,<lon>~;... one map with a mark for each call of a storm roundup (~ = an area, drawn as
//              a circle); with no usable point, the county or town of q or l3
//              &cam=<https URL of a traffic camera JPG>&camc=ODOT&camn=<camera's place>: the camera's picture in the map's place (hosts in
//              CAMERA_HOSTS, default itscameras.dot.state.oh.us; the map when it fails); the main Worker adds it (CAMERA_IMAGES).
//              POST with &camf=1 (signed only): the body is a grabbed camera frame (JPEG/PNG) drawn in the map's place.
//              &shape=tall: 4:5 portrait (1080x1350 layout; with map=off, a square text card); the main Worker adds
//              it while its IMAGE_SHAPE variable is "tall".
// Returns a 1080x1080 PNG: dark Mapbox map with the incident marked per the 📍 privacy level,
// and a three-line text band in the incident's accent colour. Results are cached for 7 days.
//
// Secrets: MAPBOX_TOKEN (pk.… token), IMAGE_KEY (any long random string; callers must send it).
// Deployed from GitHub (Cloudflare Workers Builds, root directory "imageworker").

import { initWasm, Resvg } from "@resvg/resvg-wasm";
import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm";
import oswaldBold from "../fonts/Oswald_700Bold.ttf";
import interSemi from "../fonts/Inter_600SemiBold.ttf";
import interReg from "../fonts/Inter_400Regular.ttf";
// Your logo, drawn in the bottom-right of the text band: replace logo.png with a PNG (transparent background,
// square, about 600x600 px). The 1x1 placeholder in the repo means no logo.
import logoPng from "../logo.png";
import { buildSvg, mapboxStaticUrl, parsePoints, fitPoints, accentFor, toBase64, MAP_HEIGHT, TALL_MAP_HEIGHT } from "./render.js";

let wasmReady = null;
const LOGO_B64 = logoPng && logoPng.byteLength > 200 ? toBase64(logoPng) : null;
const FONTS = [new Uint8Array(oswaldBold), new Uint8Array(interSemi), new Uint8Array(interReg)];

const MODES = new Set(["pin", "block", "road", "mile", "town", "county"]);
const GEO_TYPES = { pin: "address,street", block: "address,street", road: "street", mile: "street", town: "place,locality,neighborhood", county: "district" };

// Expected county and state from image line 3 ("Coal Grove, Lawrence Co, OH" -> lawrence / OH), so a result
// can be checked: a pin outside the incident's county is wrong, whatever the geocoder says.
function expectedCounty(l3) {
  const m = String(l3 || "").match(/(?:^|,)\s*([^,]+?)\s+(?:Co|County|Parish|Borough)\.?\s*,\s*([A-Za-z]{2})\s*$/);
  return m ? { county: normCounty(m[1]), st: m[2].toUpperCase(), name: m[1].trim() } : null;
}
function normCounty(c) { return String(c || "").toLowerCase().replace(/\b(county|parish|borough|co)\b\.?/g, "").replace(/[^a-z]/g, ""); }
function inCounty(r, want) {
  if (!r || !want || !r.county) return null; // unknown
  return normCounty(r.county) === want.county && (!r.st || r.st === want.st);
}
function inBox(r, b) { return !!(b && r && r.lon >= b[0] && r.lat >= b[1] && r.lon <= b[2] && r.lat <= b[3]); }

// Mapbox Geocoding v6. Up to `limit` results, optionally kept inside a bounding box (the incident's county)
// and ranked toward a point, so a common road name ("Midway Road") is found in the right county.
async function geocodeAll(q, types, token, { bbox, proximity, limit = 5 } = {}) {
  const u = new URL("https://api.mapbox.com/search/geocode/v6/forward");
  u.searchParams.set("q", q);
  u.searchParams.set("country", "us");
  u.searchParams.set("limit", String(limit));
  if (types) u.searchParams.set("types", types);
  if (bbox) u.searchParams.set("bbox", bbox.map((x) => (+x).toFixed(5)).join(","));
  if (proximity) u.searchParams.set("proximity", proximity.map((x) => (+x).toFixed(5)).join(","));
  u.searchParams.set("access_token", token);
  const res = await fetch(u, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`geocode ${res.status}`);
  const data = await res.json();
  return (data.features || []).filter((f) => f && f.geometry).map((f) => {
    const [lon, lat] = f.geometry.coordinates;
    const p = f.properties || {}, ctx = p.context || {};
    return { source: "Mapbox", lon, lat, name: p.full_address || p.name || "", type: p.feature_type || "",
      county: (ctx.district && ctx.district.name) || (p.feature_type === "district" ? p.name || "" : ""),
      st: ((ctx.region && ctx.region.region_code) || "").toUpperCase(),
      place: (ctx.place && ctx.place.name) || "", locality: (ctx.locality && ctx.locality.name) || "", zip: (ctx.postcode && ctx.postcode.name) || "", street: (ctx.street && ctx.street.name) || (p.feature_type === "street" ? p.name || "" : ""), bbox: Array.isArray(p.bbox) && p.bbox.length === 4 ? p.bbox : null };
  });
}
async function geocode(q, mode, token) { return (await geocodeAll(q, GEO_TYPES[mode], token, { limit: 1 }))[0] || null; }

// US Census Bureau geocoder: free, no key, street addresses only, and it reports the county the address is in.
async function censusGeocode(q) { return (await censusAll(q))[0] || null; }
async function censusAll(q) {
  const u = new URL("https://geocoding.geo.census.gov/geocoder/geographies/onelineaddress");
  u.searchParams.set("address", q);
  u.searchParams.set("benchmark", "Public_AR_Current");
  u.searchParams.set("vintage", "Current_Current");
  u.searchParams.set("layers", "Counties");
  u.searchParams.set("format", "json");
  try {
    const res = await fetch(u, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return [];
    return (((await res.json()).result || {}).addressMatches || []).filter((m) => m && m.coordinates).map((m) => {
    const c = ((m.geographies || {}).Counties || [])[0] || {};
    return { source: "Census", lon: m.coordinates.x, lat: m.coordinates.y, name: m.matchedAddress || "", type: "address",
      place: (m.addressComponents || {}).city || String(m.matchedAddress || "").split(",")[1] || "",
      county: c.NAME || c.BASENAME || "", st: ((m.addressComponents || {}).state || "").toUpperCase() };
    });
  } catch { return []; }
}

// The Census Bureau's own boundaries at a point: { "Incorporated Places": [...], "County Subdivisions": [...], Counties }.
async function censusAt(lat, lon, ms) {
  const u = new URL("https://geocoding.geo.census.gov/geocoder/geographies/coordinates");
  u.searchParams.set("x", String(lon));
  u.searchParams.set("y", String(lat));
  u.searchParams.set("benchmark", "Public_AR_Current");
  u.searchParams.set("vintage", "Current_Current");
  u.searchParams.set("layers", "Incorporated Places,County Subdivisions,Counties");
  u.searchParams.set("format", "json");
  const c = await fetch(u, { signal: AbortSignal.timeout(ms) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return (c && c.result && c.result.geographies) || {};
}
// The city or village whose limits the point is inside, "" for none.
function cityIn(g) {
  const inc = (g["Incorporated Places"] || [])[0];
  return inc ? String(inc.BASENAME || inc.NAME || "").trim() : "";
}

// What is at a point, for a post whose map point came from coordinates (a mile marker, an intersection, a point
// along a road): the community the map puts it in (Mapbox), and from the Census Bureau the incorporated city or
// village it is inside and its township (only real townships: Kentucky's census divisions and West Virginia's
// magisterial districts are not places anyone writes). The bot's place rules decide which one the post uses.
async function townAt(lat, lon, token) {
  const out = { community: "", incorporated: "", township: "", county: "", st: "" };
  const mb = new URL("https://api.mapbox.com/search/geocode/v6/reverse");
  mb.searchParams.set("longitude", String(lon));
  mb.searchParams.set("latitude", String(lat));
  mb.searchParams.set("types", "neighborhood,locality,place");
  mb.searchParams.set("access_token", token);
  const [m, g] = await Promise.all([
    fetch(mb, { signal: AbortSignal.timeout(10000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    censusAt(lat, lon, 10000),
  ]);
  const f = ((m && m.features) || [])[0];
  if (f) {
    const p = f.properties || {}, ctx = p.context || {};
    out.community = (ctx.locality && ctx.locality.name) || (p.feature_type === "locality" ? p.name : "") || (ctx.place && ctx.place.name) || (p.feature_type === "place" ? p.name : "") || "";
    out.st = ((ctx.region && ctx.region.region_code) || "").toUpperCase();
  }
  out.incorporated = cityIn(g);
  const sub = (g["County Subdivisions"] || [])[0];
  if (sub && /\btownship$/i.test(String(sub.NAME || ""))) out.township = String(sub.BASENAME || "").trim() + " Township";
  const cty = (g.Counties || [])[0];
  if (cty) out.county = String(cty.NAME || "").trim();
  return out;
}

// The incident's county (from line 3): its centre and bounding box, used to keep every search inside it.
async function areaOf(want, token) {
  if (!want) return null;
  const rs = await geocodeAll(`${want.name} County, ${want.st}`, "district", token, { limit: 3 }).catch(() => []);
  // r.county is the county's own name; r.name is Mapbox's full_address ("Cabell County, West Virginia, United States"),
  // which never equals it (until 2026-12-30 that was compared, so no search was ever kept to the county's box).
  const hit = rs.find((r) => normCounty(r.county) === want.county && (!r.st || r.st === want.st));
  return hit ? { lon: hit.lon, lat: hit.lat, bbox: hit.bbox, name: hit.county, source: "Mapbox", county: hit.county, st: want.st } : null;
}

// "9500 West US 60, Carter County, KY": a direction word in front of a route number confuses geocoders ("West" ->
// West Virginia), but the direction matters (Grayson has both East and West US 60 addresses). Move it behind
// the route, the way postal addresses write it: "9500 US Highway 60 W". The Census geocoder also wants a town,
// not a county, so withTown() offers a version with the community from line 3.
const DIRS = { west: "W", east: "E", north: "N", south: "S", w: "W", e: "E", n: "N", s: "S" };
function cleanRoute(q) {
  return String(q)
    .replace(/\b(West|East|North|South|W|E|N|S)\.?\s+(US|U\.S\.|KY|SR|OH|WV|State Route|Highway|Hwy|Route)[- ]?(\d+[A-Z]?)\b(?!\s+(?:W|E|N|S|West|East|North|South)\b)/gi,
      (m, d, r, n) => `${r} ${n} ${DIRS[d.toLowerCase()]}`)
    .replace(/\b(US|U\.S\.)[- ]?(\d+)/gi, "US Highway $2")
    .replace(/\b(US Highway \d+[A-Z]?|KY \d+|SR \d+|State Route \d+)\s+(West|East|North|South)\b/gi, (m, r, d) => `${r} ${DIRS[d.toLowerCase()]}`);
}
// What the scribe sometimes sends but geocoders cannot read: "1200 block of X" / "0-100 block X" (-> "1200 X" /
// "100 X"), "A & B" / "A @ B" (-> "A and B"), doubled spaces.
function normQuery(q) {
  return cleanRoute(String(q)
    .replace(/^\s*(?:\d+\s*-\s*)?(\d+)\s+block\s+(?:of\s+)?/i, "$1 ")
    .replace(/\s+(?:&|@)\s+/g, " and ")
    .replace(/\s+/g, " ").trim());
}
// A state route written the other ways map data names it: "State Route 7", "SR 7", "Highway 7" or "KY-7"
// also tried as "KY 7" (how OpenStreetMap names Kentucky and West Virginia routes) and "State Route 7".
function routeVariants(q, st) {
  const re = /(?<!US )(?<!County )\b(?:State (?:Route|Highway|Hwy|Road)|SR|Highway|Hwy|Route|(?:KY|WV|OH|VA|IN|TN|PA))[- ]?(\d+[A-Z]?)\b/i;
  const m = String(q).match(re);
  if (!m) return [];
  const out = [];
  if (st) out.push(String(q).replace(re, `${st} ${m[1]}`));
  out.push(String(q).replace(re, `State Route ${m[1]}`));
  return out;
}
function withTown(q, l3) {
  const m = String(l3 || "").match(/^\s*([^,]+?)\s*,\s*[^,]+?\s+(?:Co|County|Parish|Borough)\.?\s*,\s*([A-Za-z]{2})\s*$/);
  if (!m || /\b(?:Twp|Township)\b/i.test(m[1])) return null;
  const street = String(q).split(",")[0];
  return `${street}, ${m[1]}, ${m[2].toUpperCase()}`;
}
// The street alone, when the house number or the crossing cannot be found: "1200 Winchester Ave, Ashland, KY"
// -> "Winchester Ave, Ashland, KY"; "KY 773 and Campbell Hollow Road, Carter County, KY" -> each road.
function streetOnly(q) {
  const [first, ...rest] = String(q).split(",");
  const tail = rest.length ? ", " + rest.join(",").trim() : "";
  const parts = first.split(/\s+and\s+/i).map((s) => s.replace(/^\s*\d+[A-Z]?\s+/, "").trim()).filter((s) => s && !/^\d+$/.test(s));
  return parts.map((s) => s + tail);
}
const uniq = (a) => [...new Set(a.filter(Boolean))];

// THE SAME STREET NAME TWICE IN A COUNTY: Portsmouth OH has a 17th Street and so does the area west of it, both in
// Scioto County, so the county alone let a pin 3.5 miles off pass (2026-12-21). For a house number, a result in the
// named town goes before one that isn't, and Mapbox's point is checked against the Census answer.
const townKey = (t) => String(t || "").toLowerCase().replace(/\b(city|village|town) of\b/g, "").replace(/[^a-z]/g, "");
function townsOf(q, l3) {
  const l3Town = (String(l3 || "").match(/^\s*([^,]+?)\s*,\s*[^,]+?\s+(?:Co|County|Parish|Borough)\.?\s*,/) || [])[1];
  const parts = String(q).split(",");
  const qTown = parts.length > 2 ? parts[1] : "";
  return uniq([qTown, l3Town].filter((t) => t && !/\b(?:Co|County|Parish|Borough|Twp|Township)\b/i.test(t)).map(townKey));
}
function inTown(c, towns) { return [c.place, c.locality].some((t) => t && towns.includes(townKey(t))); }
// The Census match is the address asked for: the same house number and every word of the street's name.
const STREET_KINDS = /^(?:n|s|e|w|north|south|east|west|street|st|avenue|ave|road|rd|drive|dr|lane|ln|court|ct|boulevard|blvd|place|pl|circle|cir|highway|hwy|pike|way|terrace|ter|trail|trl|parkway|pkwy)$/;
const WORD_ABBR = { crk: "creek", ck: "creek", br: "branch", fk: "fork", frk: "fork", holw: "hollow", rdg: "ridge", mtn: "mountain", hl: "hill", hts: "heights" };
function sameAddress(q, name) {
  const words = (t) => String(t).split(",")[0].toLowerCase().replace(/[^a-z0-9 ]+/g, " ").trim().split(/\s+/).map((w) => WORD_ABBR[w] || w);
  const a = words(q), b = words(name);
  if (a[0] !== b[0]) return false;
  const name1 = (l) => l.slice(1).filter((w) => !STREET_KINDS.test(w));
  // Words the radio splits and the map joins: "Little Rock Castle" is Little Rockcastle Road (2026-12-27, Martin KY).
  return name1(a).every((w) => b.includes(w)) || (name1(a).length > 0 && name1(a).join("") === name1(b).join(""));
}
// "28th Street and Louisa Street, Catlettsburg, KY" -> its two roads; null for anything else.
function crossOf(q) {
  const parts = String(q).split(",")[0].split(/\s+(?:and|&)\s+/i).map((s) => s.trim());
  return parts.length === 2 && parts.every((s) => s && !/^\d+[A-Z]?\s/i.test(s)) ? parts : null;
}
// The match names both roads, in either order: every word of each name ("28TH ST & LOUISA ST").
function sameCross(cross, name) {
  const words = (t) => String(t).toLowerCase().replace(/[^a-z0-9 ]+/g, " ").trim().split(/\s+/).map((w) => WORD_ABBR[w] || w).filter((w, i, all) => all.length === 1 || !STREET_KINDS.test(w)).sort().join(" ");
  const f = crossOf(name);
  return !!f && [[0, 1], [1, 0]].some(([i, j]) => words(cross[0]) === words(f[i]) && words(cross[1]) === words(f[j]));
}
const exactAddress = (q, name) => sameAddress(q, name) && sameAddress(name, q);
function metersApart(a, b) {
  const r = Math.PI / 180, x = (b.lon - a.lon) * r * Math.cos(((a.lat + b.lat) / 2) * r), y = (b.lat - a.lat) * r;
  return Math.sqrt(x * x + y * y) * 6371000;
}
// Mapbox's results that are in the county -> the one to use, or the Census point when Mapbox looks like the other
// street: Census has this exact address in the named town, and Mapbox is far from it. Over 500 m when Mapbox only
// has the street or puts it in another town; over 1500 m (more than the two ever differ along one block) otherwise.
function pickAddress(q, hits, census, towns) {
  const hit = (towns.length && (hits.find((c) => c.type === "address" && inTown(c, towns)) || hits.find((c) => inTown(c, towns)))) || hits[0];
  if (!hit || !towns.length) return hit;
  const c = census.find((x) => inTown(x, towns) && sameAddress(q, x.name));
  if (!c) return hit;
  const sure = hit.type === "address" && inTown(hit, towns);
  return metersApart(hit, c) > (sure ? 1500 : 500) ? c : hit;
}

// Pick a location. A result is only used when it is in the incident's county (line 3); for a house number the town is
// compared too (pickAddress). In order: Mapbox for the place as written; Census for street addresses; Mapbox again
// for other spellings of a state route and with the community from line 3; then the street alone (drawn as a
// road area, never a pin). Returns { pick, candidates, streetOnly } or, when nothing in the county matches,
// { pick: null, fallback: true, area } where area is the town or county to show without a pin.
async function locate(q, mode, l3, token) {
  const want = expectedCounty(l3);
  q = normQuery(q);
  const streetMode = ["pin", "block", "road", "mile"].includes(mode);
  // TWO ROADS ("28th Street and Louisa Street", "US 23 and ..."): Census knows crossings, by street name; a Mapbox answer is
  // only one of the two streets. "28th" is a street's name, not a house number (2026-12-29, Catlettsburg KY).
  const cross = streetMode ? crossOf(q) : null;
  const address = (mode === "pin" || mode === "block") && !cross && /^\s*\d/.test(q) && !/^\s*\d+(?:st|nd|rd|th)\b/i.test(q);
  const qTown = address || cross ? withTown(q, l3) : null;
  const routes = streetMode ? routeVariants(q, want && want.st) : [];
  const censusQs = address || cross ? uniq([q, qTown, routes[0]]).slice(0, 3) : [];
  // THE ADDRESS WITH NO TOWN (2026-12-27, Martin KY: "2722 LITTLE ROCK CASTLE ROAD", no town said, came back not found):
  // Census finds a house number and street with only the state, and its answers are kept to the incident's county.
  const stateWide = (address || cross) && want && want.st ? censusAll(`${q.split(",")[0]}, ${want.st}`) : [];
  const [area, wide, ...cs] = await Promise.all([areaOf(want, token), stateWide, ...censusQs.map(censusGeocode)]);
  // Address and street searches are not boxed to the county: boxed, Mapbox offers another street of the county with a
  // similar name ("Valley Drive" for a Spring Valley Drive the county lacks) and good() would take it. Results are
  // still only used when they are in the county. The town search for the area view is boxed.
  const opts = {}, boxed = area ? { bbox: area.bbox || undefined, proximity: [area.lon, area.lat] } : {};
  const candidates = [];
  const judge = (c) => ({ ...c, inCounty: inCounty(c, want) });
  // In the county; or county not reported but inside the county's box; or no county to check against.
  const good = (c) => c.inCounty === true || (c.inCounty === null && (!want || inBox(c, area && area.bbox)));
  const census = cs.filter(Boolean).map(judge);
  // Used only when nothing else is that address: the same house number and the whole street name, in this county.
  const exact = wide.map(judge).filter((c) => c.inCounty === true && exactAddress(q, c.name));
  const towns = address ? townsOf(q, l3) : [], censusGood = census.filter(good);
  if (cross) {
    const hit = [...censusGood, ...wide.map(judge).filter((c) => c.inCounty === true)].find((c) => sameCross(cross, c.name));
    if (hit) return { pick: hit, candidates: census };
  }
  const tries = [q, ...uniq([qTown, ...routes]).filter((v) => v !== q)];
  for (let i = 0; i < tries.length; i++) {
    const rs = (await geocodeAll(tries[i], GEO_TYPES[mode], token, opts).catch(() => [])).map(judge);
    candidates.push(...rs);
    const hit = address ? pickAddress(q, rs.filter(good), censusGood, towns) : rs.find(good);
    if (exact.length && !(hit && hit.type === "address" && exactAddress(q, hit.name)) && !censusGood.some((c) => exactAddress(q, c.name))) return { pick: exact[0], candidates: [...candidates, ...census, ...exact] };
    if (hit) return { pick: hit, candidates: [...candidates, ...census, ...exact] };
    if (i === 0) { candidates.push(...census); const c = census.find(good); if (c) return { pick: c, candidates }; }
  }
  if (!want) return { pick: candidates[0] || null, candidates };          // nothing to check against
  if (streetMode) {
    for (const s of streetOnly(q).slice(0, 2)) {
      const rs = (await geocodeAll(s, "street", token, opts).catch(() => [])).map(judge);
      candidates.push(...rs);
      const hit = rs.find(good);
      if (!hit) continue;
      // The street is there but the house number was not found as written. Ask again with the street's own
      // name, post office town and ZIP code from the map ("800 Pounding Mill Rd, Freeburn, KY 41528"): the
      // Census geocoder needs a real postal town, and the scribe usually only has the county or community.
      const num = (q.match(/^\s*(\d+)[A-Z]?\s/) || [])[1];
      if (address && num && hit.street && (hit.zip || hit.place)) {
        const postal = `${num} ${hit.street}, ${[hit.place, `${hit.st || (want && want.st) || ""} ${hit.zip}`.trim()].filter(Boolean).join(", ")}`;
        const [c2, m2] = await Promise.all([censusGeocode(postal), geocodeAll(postal, "address", token, opts).catch(() => [])]);
        const more = [c2, ...m2].filter(Boolean).map(judge);
        candidates.push(...more);
        const exact = more.find((c) => good(c) && c.type === "address");
        if (exact) return { pick: exact, candidates };
      }
      return { pick: hit, candidates, streetOnly: true };
    }
  }
  // Nothing in the county: the town from line 3 (searched inside the county), else the county itself.
  const m = String(l3 || "").match(/^\s*([^,]+?)\s*,\s*[^,]+?\s+(?:Co|County|Parish|Borough)\.?\s*,/);
  let town = null;
  if (m && !/\b(?:Twp|Township)\b/i.test(m[1])) {
    town = (await geocodeAll(`${m[1]}, ${want.name} County, ${want.st}`, GEO_TYPES.town, token, boxed).catch(() => [])).map(judge).find(good) || null;
  }
  return { pick: null, candidates, fallback: true, area: town ? { ...town, mode: "town" } : area ? { ...area, mode: "county" } : null };
}

// THE COUNTY NEXT DOOR (2026-12-30: Huntington FD, a Cabell County WV department, was paged to a hospital at a Huntington
// address that is over the line in Wayne County, and the search kept to Cabell found nothing). For a house number the
// expected county does not have: the one bordering county of the same state where Census has that exact number and
// street in the town that was given. Never without a town, never for a street alone, and null when two counties fit.
// The caller is told the other county; the search itself stays inside the expected one.
const EDGE = 0.02; // degrees: bordering counties' boxes overlap or all but touch
function boxesTouch(a, b) { return !!(a && b && a[0] <= b[2] + EDGE && b[0] <= a[2] + EDGE && a[1] <= b[3] + EDGE && b[1] <= a[3] + EDGE); }
async function neighborAddress(q, mode, l3, token) {
  const want = expectedCounty(l3);
  q = normQuery(q);
  if (!want || !["pin", "block"].includes(mode) || crossOf(q) || !/^\s*\d+[A-Z]?\s/i.test(q)) return null;
  const towns = townsOf(q, l3);
  if (!towns.length) return null;
  const hits = (await censusAll(`${q.split(",")[0]}, ${want.st}`)).filter((c) => c.county && c.st === want.st && inCounty(c, want) === false && inTown(c, towns) && exactAddress(q, c.name));
  if (!hits.length || new Set(hits.map((c) => normCounty(c.county))).size > 1) return null;
  const name = hits[0].county.replace(/\s+(?:County|Parish|Borough)$/i, "");
  const [home, next] = await Promise.all([areaOf(want, token), areaOf({ county: normCounty(name), name, st: want.st }, token)]);
  if (!home || !next || !boxesTouch(home.bbox, next.bbox)) return null;
  // The usual search in that county (Mapbox's point is on the building, Census's is along the street).
  const r = await locate(q, mode, `${hits[0].place}, ${name} Co, ${want.st}`, token).catch(() => ({ pick: null }));
  const pick = r.pick && r.pick.type === "address" && exactAddress(q, r.pick.name) ? r.pick : hits[0];
  return { county: `${name} County, ${want.st}`, lat: pick.lat, lon: pick.lon, name: pick.name, town: pick.locality || pick.place || hits[0].place };
}

// AUTH: sig = HMAC-SHA256(IMAGE_KEY, the other parameters sorted as k=v joined by &), first 40 hex characters,
// as the main Worker builds it, so the key itself never travels. The old ?key=IMAGE_KEY still works until
// IMAGE_REQUIRE_SIG=on is set (deploy the new main Worker first, then turn it on).
async function authorized(params, env) {
  const sig = params.get("sig");
  if (sig) {
    const canon = [...params.entries()].filter(([k]) => k !== "sig" && k !== "key").sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join("&");
    const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(String(env.IMAGE_KEY).trim()), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const want = [...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(canon)))].map((x) => x.toString(16).padStart(2, "0")).join("").slice(0, 40);
    return same(sig, want);
  }
  if (String(env.IMAGE_REQUIRE_SIG || "").toLowerCase() === "on") return false;
  return same(params.get("key") || "", String(env.IMAGE_KEY).trim());
}
function same(a, b) {
  a = String(a); b = String(b);
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/" || url.pathname === "/health") return new Response("tlr-scribe-imageworker ok\n");
    if (url.pathname !== "/map.png" && url.pathname !== "/lookup" && url.pathname !== "/locate") return new Response("not found\n", { status: 404 });
    if (!env.IMAGE_KEY || !(await authorized(url.searchParams, env))) return new Response("forbidden\n", { status: 403 });
    // A grabbed camera frame (camf=1): the main Worker sends the frame itself in a POST body. Signed requests only.
    const posted = request.method === "POST" && url.pathname === "/map.png" && url.searchParams.get("camf") === "1";
    if (request.method === "POST" && !(posted && url.searchParams.get("sig"))) return new Response("forbidden\n", { status: 403 });
    if (!env.MAPBOX_TOKEN) return new Response("MAPBOX_TOKEN not set\n", { status: 500 });

    // Lookup for the review page: every source's answer for an address, marked in or out of the county.
    if (url.pathname === "/lookup") {
      const q = (url.searchParams.get("q") || "").trim();
      if (!q) return Response.json({ error: "need q" }, { status: 400 });
      const want = expectedCounty(url.searchParams.get("l3"));
      const cq = normQuery(q), tq = withTown(cq, url.searchParams.get("l3"));
      const [a, b, c, d] = await Promise.all([geocode(cq, "pin", env.MAPBOX_TOKEN).catch(() => null), geocode(cq, "town", env.MAPBOX_TOKEN).catch(() => null), censusGeocode(cq), tq && tq !== cq ? censusGeocode(tq) : null]);
      // The bot's own search (inside the county, every spelling, street ZIP retry) goes first, so this button
      // and the scribe see the same answer.
      const bot = await locate(q, "pin", url.searchParams.get("l3"), env.MAPBOX_TOKEN).catch(() => ({ pick: null }));
      const botPick = bot.pick ? { ...bot.pick, source: `Bot's pick (${bot.pick.source}${bot.streetOnly ? ", street only" : ""})` } : null;
      const seen = new Set();
      const candidates = [botPick, a, c, d, b].filter(Boolean).filter((x) => { const k = x.lat.toFixed(4) + x.lon.toFixed(4); if (seen.has(k)) return false; seen.add(k); return true; })
        .map((x) => ({ ...x, inCounty: inCounty(x, want) }));
      return Response.json({ candidates, county: want });
    }

    // Where the map for q would be drawn, for the main Worker to save with the post (so the image is drawn
    // from fixed coordinates later and the scribe hears at once when a place was not found).
    if (url.pathname === "/locate") {
      const q = (url.searchParams.get("q") || "").trim();
      const lat = Number(url.searchParams.get("lat")), lon = Number(url.searchParams.get("lon"));
      // A point the bot already has (mile marker, intersection, point along a road): only what is there.
      if (!q && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat || lon)) {
        const want = expectedCounty(url.searchParams.get("l3") || "");
        const t = await townAt(lat, lon, env.MAPBOX_TOKEN);
        const inWant = !want || !t.county || normCounty(t.county) === want.county;
        return Response.json({ found: true, reverse: true, lat, lon, ...t, county_checked: !!want && !!t.county, in_county: inWant });
      }
      if (!q) return Response.json({ error: "need q, or lat and lon" }, { status: 400 });
      const mode = MODES.has(url.searchParams.get("mode")) ? url.searchParams.get("mode") : "town";
      const l3 = url.searchParams.get("l3") || "";
      const r = await locate(q, mode, l3, env.MAPBOX_TOKEN).catch(() => ({ pick: null }));
      const want = expectedCounty(l3);
      const county = want ? `${want.name} County, ${want.st}` : null;
      // Only when the county has neither this address nor its street.
      const num = (normQuery(q).match(/^\s*\d+[A-Z]?\s/i) || [""])[0];
      const here = r.pick && (exactAddress(normQuery(q), r.pick.name) || exactAddress(normQuery(q), num + r.pick.name));
      const neighbor = (!here && (await neighborAddress(q, mode, l3, env.MAPBOX_TOKEN).catch(() => null))) || undefined;
      if (r.pick) {
        const newMode = r.streetOnly && (mode === "pin" || mode === "block") ? "road" : mode;
        return Response.json({ found: true, lat: r.pick.lat, lon: r.pick.lon, name: r.pick.name, source: r.pick.source, mode: newMode,
          // The same house number and street elsewhere in the county (another town), so the scribe can choose.
          // For a street alone, another street of that name over 5 km away.
          also: ["address", "street"].includes(r.pick.type) ? uniq((r.candidates || []).filter((c) => c.type === r.pick.type && c.inCounty === true && exactAddress(c.name, r.pick.name) && metersApart(c, r.pick) > (c.type === "address" ? 1500 : 5000)).map((c) => c.name)).slice(0, 3) : [],
          exact: r.pick.type === "address", street_only: !!r.streetOnly, county, checked: !!want,
          // The community (or else the post office town) the map puts this point in, for a post whose place has no town.
          town: r.pick.locality || r.pick.place || "",
          // THE TOWN IT IS REALLY IN (2027-01-01, Scioto OH): both geocoders name the post office's town, and New Boston's
          // addresses are mailed as Portsmouth, so a New Boston fire was posted as Portsmouth. Only for a found address or
          // crossing: a street's own point can be anywhere along it. Not for a house number only Census has: it estimates
          // the point along the street (4490 Gallia Street, New Boston, came out 1.5 miles east, in Portsmouth).
          incorporated: r.pick.type === "address" && !r.streetOnly && (r.pick.source === "Mapbox" || crossOf(r.pick.name)) ? cityIn(await censusAt(r.pick.lat, r.pick.lon, 8000)) : "", neighbor });
      }
      if (r.area) return Response.json({ found: false, area_only: true, lat: r.area.lat, lon: r.area.lon, name: r.area.name, mode: r.area.mode, county, checked: true, neighbor });
      return Response.json({ found: false, county, checked: !!want, neighbor });
    }

    // Cache by the request without the key or signature.
    const cacheUrl = new URL(url);
    cacheUrl.searchParams.delete("key");
    cacheUrl.searchParams.delete("sig");
    const cacheKey = new Request(cacheUrl.toString(), { method: "GET" });
    const cache = caches.default;
    const hit = url.searchParams.get("camf") ? null : await cache.match(cacheKey);
    if (hit) return hit;

    const p = url.searchParams;
    let mode = MODES.has(p.get("mode")) ? p.get("mode") : "town";
    const accent = /^[0-9a-fA-F]{6}$/.test(p.get("c") || "") ? p.get("c") : accentFor(p.get("e"));
    let lon = parseFloat(p.get("lon")), lat = parseFloat(p.get("lat"));
    let found = "";
    const noMap = String(p.get("map") || "").toLowerCase() === "off";
    const tall = String(p.get("shape") || "").toLowerCase() === "tall";
    // A storm roundup's pins: the view is fitted to them, nothing is looked up.
    let points = null;
    if (p.has("pts") && !noMap) {
      const list = parsePoints(p.get("pts"));
      if (list.length) {
        const z = p.has("z") ? parseFloat(p.get("z")) : NaN;
        const view = fitPoints(list, tall ? TALL_MAP_HEIGHT : MAP_HEIGHT);
        if (Number.isFinite(z)) view.zoom = Math.max(0, Math.min(20, z));
        points = { list, center: view, zoom: view.zoom };
        ({ lon, lat } = view);
        mode = "pins";
      } else mode = "county";
    }
    try {
      if (!noMap && !(isFinite(lon) && isFinite(lat))) {
        const q = (p.get("q") || p.get("l3") || "").trim();
        if (!q) return new Response("need q or lat/lon\n", { status: 400 });
        let { pick, fallback, area, streetOnly: road } = await locate(q, mode, p.get("l3"), env.MAPBOX_TOKEN);
        if (pick && road && (mode === "pin" || mode === "block")) mode = "road"; // house number not found: the road, no pin
        if (!pick && area) { pick = { ...area, source: area.source + " (area only: no match in the county)" }; mode = area.mode; }
        if (!pick && fallback) {
          // No result in the right county: show the town or county from line 3, without a pin.
          const area = String(p.get("l3") || "").replace(/\bCo\b\.?/, "County");
          pick = await geocode(area, "town", env.MAPBOX_TOKEN).catch(() => null) || await geocode(area, "county", env.MAPBOX_TOKEN).catch(() => null);
          if (pick) { mode = "town"; pick = { ...pick, source: pick.source + " (area only: no match in the county)" }; }
        }
        if (!pick) return new Response("location not found\n", { status: 404 });
        ({ lon, lat } = pick);
        found = `${pick.name} [${pick.source}]`;
      }
      // A traffic camera's picture in the map's place (cam = its https URL, signed by the main Worker; only hosts in
      // CAMERA_HOSTS). Any failure draws the map instead. Cached 5 minutes, not 7 days: the picture is live.
      let camera = null, camWhy = "";
      const camUrl = noMap ? "" : String(p.get("cam") || "");
      if (posted && !noMap) {
        try {
          const mime = String(request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
          const buf = await request.arrayBuffer();
          if (!/^image\/(jpeg|png)$/.test(mime)) throw new Error(`frame ${mime}`);
          if (buf.byteLength < 2000 || buf.byteLength > 5000000) throw new Error(`frame ${buf.byteLength} bytes`);
          camera = { b64: toBase64(buf), mime, credit: p.get("camc") || "DOT", where: p.get("camn") || "" };
        } catch (e) { camWhy = String(e && e.message ? e.message : e).slice(0, 80); }
      } else if (camUrl) {
        try {
          const cu = new URL(camUrl);
          const hosts = String(env.CAMERA_HOSTS || "itscameras.dot.state.oh.us").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
          if (cu.protocol !== "https:" || !hosts.includes(cu.hostname.toLowerCase())) throw new Error("host not allowed");
          const cr = await fetch(cu, { signal: AbortSignal.timeout(10000), cf: { cacheTtl: 0 } });
          const mime = String(cr.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
          if (!cr.ok || !/^image\/(jpeg|png)$/.test(mime)) throw new Error(`camera ${cr.status} ${mime}`);
          const buf = await cr.arrayBuffer();
          if (buf.byteLength < 2000 || buf.byteLength > 5000000) throw new Error(`camera picture ${buf.byteLength} bytes`);
          camera = { b64: toBase64(buf), mime, credit: p.get("camc") || "DOT", where: p.get("camn") || "" };
        } catch (e) { camWhy = String(e && e.message ? e.message : e).slice(0, 80); }
        if (!camera && !(isFinite(lon) && isFinite(lat))) camWhy += " (and no map point)";
      }
      let mapB64 = null;
      if (!noMap && !camera) {
        const mapRes = await fetch(mapboxStaticUrl({ lon, lat, mode, accent, token: env.MAPBOX_TOKEN, zoom: points ? points.zoom : p.has("z") ? parseFloat(p.get("z")) : undefined, height: tall ? TALL_MAP_HEIGHT : MAP_HEIGHT }), { signal: AbortSignal.timeout(20000) });
        if (!mapRes.ok) return new Response(`map ${mapRes.status}\n`, { status: 502 });
        mapB64 = toBase64(await mapRes.arrayBuffer());
      }
      const svg = buildSvg({ line1: p.get("l1"), line2: p.get("l2"), line3: p.get("l3"), accent, mapPngBase64: mapB64, logoPngBase64: LOGO_B64, noMap, tall, camera, points });
      if (!wasmReady) wasmReady = initWasm(resvgWasm);
      await wasmReady;
      const png = new Resvg(svg, {
        font: { fontBuffers: FONTS, loadSystemFonts: false, defaultFontFamily: "Inter" },
        // Facebook keeps a 2048px image sharper than a 1080px one (it re-compresses smaller uploads harder).
        // The layout stays 1080 units; resvg scales the vector text and shapes up. OUTPUT_WIDTH=1080 turns it off.
        fitTo: { mode: "width", value: Number(env.OUTPUT_WIDTH || 2048) },
      }).render().asPng();
      const res = new Response(png, {
        headers: { "Content-Type": "image/png", "Cache-Control": `public, max-age=${camUrl && !posted ? 300 : 604800}`, "X-Geocoded": encodeURIComponent(found),
          ...(camUrl || posted ? { "X-Camera": camera ? "used" : `not used: ${camWhy}` } : {}) },
      });
      if (!p.get("camf")) ctx.waitUntil(cache.put(cacheKey, res.clone()));
      return res;
    } catch (e) {
      return new Response(`error: ${String(e && e.message ? e.message : e)}\n`, { status: 500 });
    }
  },
};

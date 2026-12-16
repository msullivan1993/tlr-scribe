// Local render test with no network: placeholder map, real fonts. Writes test/out-*.png
import fs from "fs";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import { buildSvg, accentFor, mapboxStaticUrl } from "../src/render.js";
const dir = new URL("..", import.meta.url).pathname;
await initWasm(fs.readFileSync(dir + "node_modules/@resvg/resvg-wasm/index_bg.wasm"));
const fonts = ["Oswald_700Bold.ttf", "Inter_600SemiBold.ttf", "Inter_400Regular.ttf"].map((f) => fs.readFileSync(dir + "fonts/" + f));
const cases = [
  { e: "🔥", l1: "Structure Fire", l2: "Working fire", l3: "Ashland, Boyd Co, KY" },
  { e: "🚗", l1: "Vehicle Crash", l2: "Two vehicles, injuries reported", l3: "Rush Township, Scioto Co, OH" },
  { e: "⚠️", l1: "Gas Leak", l2: "Building evacuated", l3: "Lucasville, Scioto Co, OH" },
  { e: "🔥", l1: "Possible Structure Fire", l2: "", l3: "Portsmouth, Scioto Co, OH" },
];
for (const [i, c] of cases.entries()) {
  const svg = buildSvg({ line1: c.l1, line2: c.l2, line3: c.l3, accent: accentFor(c.e), mapPngBase64: null });
  const png = new Resvg(svg, { font: { fontBuffers: fonts, loadSystemFonts: false, defaultFontFamily: "Inter" } }).render().asPng();
  fs.writeFileSync(dir + `test/out-${i}.png`, png);
}
// With a logo (a test circle): the text shrinks to keep clear of it.
const logo = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><circle cx="150" cy="150" r="140" fill="#2f80ed"/></svg>`);
const logoPng = new Resvg(logo.toString()).render().asPng();
const svgL = buildSvg({ line1: "Vehicle Crash", l2: "", line2: "Two vehicles, injuries reported", line3: "Huntington, Cabell Co, WV", accent: accentFor("🚗"), mapPngBase64: null, logoPngBase64: Buffer.from(logoPng).toString("base64") });
fs.writeFileSync(dir + "test/out-logo.png", new Resvg(svgL, { font: { fontBuffers: fonts, loadSystemFonts: false, defaultFontFamily: "Inter" } }).render().asPng());
// Text-only image (map=off): the 1.91:1 banner.
const svgN = buildSvg({ line1: "Structure Fire", line2: "Working fire", line3: "Ashland, Boyd Co, KY", accent: accentFor("🔥"), mapPngBase64: null, logoPngBase64: Buffer.from(logoPng).toString("base64"), noMap: true });
fs.writeFileSync(dir + "test/out-nomap.png", new Resvg(svgN, { font: { fontBuffers: fonts, loadSystemFonts: false, defaultFontFamily: "Inter" } }).render().asPng());
for (const [n, noMap] of [["tall", false], ["card", true]]) fs.writeFileSync(dir + `test/out-${n}.png`, new Resvg(buildSvg({ line1: "Vehicle Crash", line2: "Injuries reported", line3: "Huntington, Cabell Co, WV", accent: accentFor("🚗"), mapPngBase64: null, logoPngBase64: Buffer.from(logoPng).toString("base64"), noMap, tall: true }), { font: { fontBuffers: fonts, loadSystemFonts: false, defaultFontFamily: "Inter" } }).render().asPng());
// A traffic camera's picture (a 16:9 test picture with corner marks) in the map's place: whole, over a blur, labelled.
const camSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080"><rect width="1920" height="1080" fill="#556677"/><rect x="0" y="600" width="1920" height="480" fill="#333"/><rect x="0" y="0" width="900" height="50" fill="#000"/><text x="10" y="38" font-family="Inter" font-size="34" fill="#fff">US-52 at Test Rd 12/16/26 00:44:17</text><circle cx="1870" cy="50" r="40" fill="#2e7d32"/></svg>`;
const camPng = Buffer.from(new Resvg(camSvg, { font: { fontBuffers: fonts, loadSystemFonts: false, defaultFontFamily: "Inter" } }).render().asPng()).toString("base64");
for (const [n, tall] of [["camera", false], ["camera-tall", true]]) fs.writeFileSync(dir + `test/out-${n}.png`, new Resvg(buildSvg({ line1: "Vehicle Crash", line2: "US 52 at Test Road", line3: "Burlington, Lawrence Co, OH", accent: accentFor("🚗"), mapPngBase64: null, logoPngBase64: Buffer.from(logoPng).toString("base64"), tall, camera: { b64: camPng, mime: "image/png", credit: "ODOT", where: "US-52 at Burlington-Macedonia Rd" } }), { font: { fontBuffers: fonts, loadSystemFonts: false, defaultFontFamily: "Inter" } }).render().asPng());
console.log(mapboxStaticUrl({ lon: -82.64, lat: 38.48, mode: "block", accent: accentFor("🚗"), token: "pk.TEST" }).slice(0, 160));
console.log("ok");

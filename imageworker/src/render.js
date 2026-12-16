// Builds the incident map image: a 1080x760 map on top, a 320 px text band below.
// Shared by the Worker (src/index.js) and the local test (test/render-test.mjs).

export const WIDTH = 1080;
export const MAP_HEIGHT = 760;
export const HEIGHT = 1080;
const MAP_HEIGHT_SQ = MAP_HEIGHT, HEIGHT_SQ = HEIGHT;
// Logo box (bottom-right of the band): 300 of the band's 320 units, about 570 px in the 2048 px output.
export const LOGO_BOX = 300;
// Tall (shape=tall): 4:5 portrait, the shape a phone feed shows largest. The map gets the extra height.
export const TALL_HEIGHT = 1350;
export const TALL_MAP_HEIGHT = TALL_HEIGHT - (HEIGHT - MAP_HEIGHT);
// No map (square shape): a 1.91:1 banner (1080x566), the widest shape Facebook's phone feed shows without cutting the
// sides off (the old 1080x320 crop was cut off there), so the least dead space. Text left, logo right, centred.
export const BANNER_HEIGHT = 566;
export const BANNER_LOGO = 450;
// Tall with no map: a square card, the lines full width on top and a large logo centred below them.
export const CARD_LOGO = 470;

// Accent colour by the post's call emoji (MAP-IMAGES.md).
export const ACCENTS = {
  "🔥": "e53935", // fire: red
  "🚗": "f5a623", // crash: amber
  "🚓": "2f80ed", // police: blue
  "🌊": "00a8a8", // water: teal
  "⚠️": "f2c94c", // anything else: yellow
};

export function accentFor(emoji) {
  const e = String(emoji || "").trim();
  return ACCENTS[e] || ACCENTS[e.replace(/️/g, "")] || ACCENTS["⚠️"];
}

function esc(s) {
  return String(s || "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// Rough width check so long lines shrink instead of running off the image.
function fitSize(text, base, min, maxWidth, avgEm) {
  let size = base;
  while (size > min && String(text).length * size * avgEm > maxWidth) size -= 4;
  return size;
}

// mapPngBase64: the map image as base64 (or null for a plain background).
// noMap: the text-only image (map=off): a 1.91:1 banner with the text and logo (see BANNER_HEIGHT).
// tall: 4:5 portrait (see TALL_HEIGHT); with noMap too, the square stacked card.
// camera: { b64, mime, credit } draws a traffic camera's picture in the map's place: the whole picture (its own
// name, time and DOT logo stay in view, never cropped off) on a dark background, with a one-line note at the bottom
// left: "<credit> camera: <its place> · Incident may not be in view".
export function buildSvg({ line1, line2, line3, accent, mapPngBase64, logoPngBase64, noMap = false, tall = false, camera = null }) {
  const a = "#" + String(accent || ACCENTS["⚠️"]).replace(/^#/, "");
  const l1 = String(line1 || "").toUpperCase();
  if (tall && noMap) return buildCard({ l1, line2, line3, a, logoPngBase64 });
  if (noMap) return buildBanner({ l1, line2, line3, a, logoPngBase64 });
  const HEIGHT = tall ? TALL_HEIGHT : HEIGHT_SQ, MAP_HEIGHT = tall ? TALL_MAP_HEIGHT : MAP_HEIGHT_SQ;
  // With a logo, it fills the bottom-right corner of the band (LOGO_BOX units square) and the text keeps clear
  // of it: the lines get the width left of the logo and shrink further than usual to fit.
  const textW = logoPngBase64 ? WIDTH - 60 - LOGO_BOX - 24 - 30 : WIDTH - 120;
  const s1 = fitSize(l1, 104, logoPngBase64 ? 48 : 64, textW, 0.5);
  const s2 = fitSize(line2, 50, logoPngBase64 ? 28 : 34, textW, 0.55);
  const s3 = fitSize(line3, 42, logoPngBase64 ? 26 : 30, textW, 0.52);
  const bandTop = MAP_HEIGHT;
  // Line 2 is optional: without it, lines 1 and 3 close up. The text block is centred in the band.
  const has2 = String(line2 || "").trim() !== "";
  const blockH = s1 + (has2 ? 26 + s2 + 22 : 30) + s3;
  const y1 = bandTop + 12 + Math.max(20, Math.round((HEIGHT - bandTop - 12 - blockH) / 2)) + s1;
  const y2 = y1 + 26 + s2;
  const y3 = has2 ? y2 + 22 + s3 : y1 + 30 + s3;
  const textBlock = [
    `<text x="60" y="${y1}" font-family="Oswald" font-weight="700" font-size="${s1}" fill="#ffffff">${esc(l1)}</text>`,
    has2 ? `<text x="60" y="${y2}" font-family="Inter" font-weight="600" font-size="${s2}" fill="${a}">${esc(line2)}</text>` : "",
    `<text x="60" y="${y3}" font-family="Inter" font-weight="400" font-size="${s3}" fill="#c9ced6">${esc(line3)}</text>`,
  ].join("\n  ");
  const map = camera && camera.b64 ? cameraBlock(camera, MAP_HEIGHT)
    : mapPngBase64
    ? `<image href="data:image/png;base64,${mapPngBase64}" x="0" y="0" width="${WIDTH}" height="${MAP_HEIGHT}" preserveAspectRatio="xMidYMid slice"/>`
    : `<rect x="0" y="0" width="${WIDTH}" height="${MAP_HEIGHT}" fill="#2b2f36"/>`;
  const logo = logoPngBase64
    ? `<image href="data:image/png;base64,${logoPngBase64}" x="${WIDTH - 24 - LOGO_BOX}" y="${HEIGHT - 8 - LOGO_BOX}" width="${LOGO_BOX}" height="${LOGO_BOX}" preserveAspectRatio="xMaxYMax meet"/>`
    : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
  <rect width="${WIDTH}" height="${HEIGHT}" fill="#0f1114"/>
  ${map}
  <rect x="0" y="${bandTop}" width="${WIDTH}" height="${HEIGHT - bandTop}" fill="#0f1114"/>
  <rect x="0" y="${bandTop}" width="${WIDTH}" height="12" fill="${a}"/>
  ${textBlock}
  ${logo}
</svg>`;
}

function cameraBlock({ b64, mime, credit, where }, h) {
  const href = `data:${/^image\/(jpeg|png)$/.test(mime || "") ? mime : "image/jpeg"};base64,${b64}`;
  // The camera is the one nearest the reported location, not aimed at the incident: say so (owner's request 2026-12-16).
  // With the camera's own place (where): "ODOT camera: US-52 at Burlington-Macedonia Rd · Incident may not be in view".
  const at = String(where || "").replace(/\s+/g, " ").trim().slice(0, 50);
  const label = `${String(credit || "DOT").slice(0, 12)} camera${at ? ": " + at : " near the reported location"} · Incident may not be in view`;
  const lw = Math.round(label.length * 10.6 + 32);
  // One copy of the picture only: a blurred backdrop copy tripled the render time (a photo is costly to draw at 2048 px).
  return `<rect x="0" y="0" width="${WIDTH}" height="${h}" fill="#15181d"/>
  <image href="${href}" x="0" y="0" width="${WIDTH}" height="${h}" preserveAspectRatio="xMidYMid meet"/>
  <rect x="24" y="${h - 16 - 46}" width="${lw}" height="46" rx="10" fill="#0f1114" opacity="0.85"/>
  <text x="${24 + 16}" y="${h - 16 - 15}" font-family="Inter" font-weight="600" font-size="21" fill="#ffffff">${esc(label)}</text>`;
}

// The 1.91:1 text banner (no map, square shape).
function buildBanner({ l1, line2, line3, a, logoPngBase64 }) {
  const H = BANNER_HEIGHT;
  const textW = logoPngBase64 ? WIDTH - 50 - BANNER_LOGO - 10 - 24 : WIDTH - 100;
  // Oswald capitals measured: about 0.54 em a letter, 0.2 em a space (the square band's flat 0.5 a character
  // undershoots long headlines and lets them run into the logo).
  const em1 = [...l1].reduce((n, ch) => n + (ch === " " ? 0.2 : 0.54), 0) || 1;
  let s1 = 120;
  while (s1 > 44 && em1 * s1 > textW) s1 -= 2;
  const s2 = fitSize(line2, 60, 30, textW, 0.55);
  const s3 = fitSize(line3, 50, 28, textW, 0.52);
  const has2 = String(line2 || "").trim() !== "";
  const blockH = s1 + (has2 ? 28 + s2 + 24 : 32) + s3;
  const y1 = 12 + Math.round((H - 12 - blockH) / 2) + s1 - Math.round(s1 * 0.12);
  const y2 = y1 + 28 + s2, y3 = has2 ? y2 + 24 + s3 : y1 + 32 + s3;
  const logo = logoPngBase64
    ? `<image href="data:image/png;base64,${logoPngBase64}" x="${WIDTH - 10 - BANNER_LOGO}" y="${12 + Math.round((H - 12 - BANNER_LOGO) / 2)}" width="${BANNER_LOGO}" height="${BANNER_LOGO}" preserveAspectRatio="xMidYMid meet"/>`
    : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${H}" viewBox="0 0 ${WIDTH} ${H}">
  <rect width="${WIDTH}" height="${H}" fill="#0f1114"/>
  <rect x="0" y="0" width="${WIDTH}" height="12" fill="${a}"/>
  <text x="50" y="${y1}" font-family="Oswald" font-weight="700" font-size="${s1}" fill="#ffffff">${esc(l1)}</text>
  ${has2 ? `<text x="50" y="${y2}" font-family="Inter" font-weight="600" font-size="${s2}" fill="${a}">${esc(line2)}</text>` : ""}
  <text x="50" y="${y3}" font-family="Inter" font-weight="400" font-size="${s3}" fill="#c9ced6">${esc(line3)}</text>
  ${logo}
</svg>`;
}

// The square text card (tall + no map): accent stripe, the three lines full width and larger, the logo centred below.
function buildCard({ l1, line2, line3, a, logoPngBase64 }) {
  const H = WIDTH, textW = WIDTH - 120;
  const s1 = fitSize(l1, 128, 64, textW, 0.5);
  const s2 = fitSize(line2, 60, 34, textW, 0.55);
  const s3 = fitSize(line3, 50, 30, textW, 0.52);
  const has2 = String(line2 || "").trim() !== "";
  const logoH = logoPngBase64 ? CARD_LOGO : 0;
  const blockH = s1 + (has2 ? 28 + s2 + 24 : 32) + s3;
  // Text and logo together are centred in the space under the stripe.
  const gap = logoH ? 48 : 0;
  const top = 12 + Math.max(40, Math.round((H - 12 - blockH - gap - logoH) / 2));
  const y1 = top + s1, y2 = y1 + 28 + s2, y3 = has2 ? y2 + 24 + s3 : y1 + 32 + s3;
  const logo = logoPngBase64
    ? `<image href="data:image/png;base64,${logoPngBase64}" x="${(WIDTH - CARD_LOGO) / 2}" y="${y3 + gap}" width="${CARD_LOGO}" height="${CARD_LOGO}" preserveAspectRatio="xMidYMid meet"/>`
    : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${H}" viewBox="0 0 ${WIDTH} ${H}">
  <rect width="${WIDTH}" height="${H}" fill="#0f1114"/>
  <rect x="0" y="0" width="${WIDTH}" height="12" fill="${a}"/>
  <text x="${WIDTH / 2}" y="${y1}" text-anchor="middle" font-family="Oswald" font-weight="700" font-size="${s1}" fill="#ffffff">${esc(l1)}</text>
  ${has2 ? `<text x="${WIDTH / 2}" y="${y2}" text-anchor="middle" font-family="Inter" font-weight="600" font-size="${s2}" fill="${a}">${esc(line2)}</text>` : ""}
  <text x="${WIDTH / 2}" y="${y3}" text-anchor="middle" font-family="Inter" font-weight="400" font-size="${s3}" fill="#c9ced6">${esc(line3)}</text>
  ${logo}
</svg>`;
}

// Mapbox Static Images URL for the incident (@2x: same framing, twice the pixels, sharper labels), following the 📍 privacy levels:
// pin = exact address / intersection / mile marker; block = residential block (a soft circle, no pin);
// road = road only or an interstate exit; mile = interstate mile marker (lat/lon from the road file);
// town = town map; county = county map.
export function mapboxStaticUrl({ lon, lat, mode, accent, token, zoom: zoomOverride, style = "mapbox/dark-v11", height = MAP_HEIGHT }) {
  // Default zoom per privacy level; &z= on the request overrides it (0-20).
  const zoom = Number.isFinite(zoomOverride) ? Math.max(0, Math.min(20, zoomOverride)) : ({ pin: 18, block: 16, road: 15.5, mile: 14.5, town: 13, county: 10 }[mode] ?? 14);
  const a = String(accent || ACCENTS["⚠️"]).replace(/^#/, "");
  let overlay = "";
  if (mode === "pin") {
    overlay = `pin-l+${a}(${lon.toFixed(5)},${lat.toFixed(5)})/`;
  } else if (mode === "block" || mode === "road" || mode === "mile") {
    // Soft circle (~120 m for a block, ~400 m for a road or exit, ~800 m for a mile marker, which is
    // only approximate) instead of a pin, so no house is marked.
    const r = mode === "block" ? 120 : mode === "mile" ? 800 : 400;
    const pts = [];
    for (let i = 0; i <= 32; i++) {
      const t = (i / 32) * 2 * Math.PI;
      const dLat = (r * Math.sin(t)) / 111320;
      const dLon = (r * Math.cos(t)) / (111320 * Math.cos((lat * Math.PI) / 180));
      pts.push([+(lon + dLon).toFixed(5), +(lat + dLat).toFixed(5)]);
    }
    const gj = { type: "Feature", properties: { fill: "#" + a, "fill-opacity": 0.3, stroke: "#" + a, "stroke-width": 4, "stroke-opacity": 0.9 }, geometry: { type: "Polygon", coordinates: [pts] } };
    overlay = `geojson(${encodeURIComponent(JSON.stringify(gj))})/`;
  }
  return `https://api.mapbox.com/styles/v1/${style}/static/${overlay}${lon.toFixed(5)},${lat.toFixed(5)},${zoom},0/${WIDTH}x${height}@2x?access_token=${encodeURIComponent(token)}`;
}

export function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  return btoa(bin);
}

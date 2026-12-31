// tools/roadpoint.py on made-up shapes, and fetch_roads.py's shapes, near-miss intersections and junctions: a point N miles along a road ("about 2 miles up Ritter Hollow").
// Skipped when python3 is not installed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const py = ["python3", "python"].find((p) => spawnSync(p, ["--version"]).status === 0);
if (!py) { console.log("roadpoint skipped (no python)"); process.exit(0); }
const dir = mkdtempSync(join(tmpdir(), "roadpoint-"));
mkdirSync(join(dir, "local", "roads", "shapes"), { recursive: true });
const line = (pts) => pts.map(([a, b]) => `${a.toFixed(5)},${b.toFixed(5)}`).join(" ");
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));
// Main Road runs north; Sample Hollow Road leaves it at 37.40 and runs east about 3.3 miles to a dead end;
// Two Fork Road joins Main Road at both ends (a loop to the east), so it has no single mouth.
writeFileSync(join(dir, "local", "roads", "shapes", "test-wv.txt"), [
  "# test shapes",
  "Main Road ; WV 99|" + line(range(16, (i) => [37.35 + i * 0.01, -81.5])),
  "Sample Hollow Road|" + line(range(7, (i) => [37.4, -81.5 + i * 0.01])),
  "Two Fork Road|" + line([[37.45, -81.5], [37.45, -81.48], [37.47, -81.48], [37.47, -81.5]]),
].join("\n") + "\n");
const run = (...a) => spawnSync(py, [join(here, "..", "tools", "roadpoint.py"), "test-wv", ...a], { cwd: dir, encoding: "utf8" }).stdout.trim();
const at = (s) => s.match(/^POINT (-?[\d.]+),(-?[\d.]+)/).slice(1).map(Number);
try {
  // 2 miles = 3219 m east of the mouth; a degree of longitude at 37.4° is about 88.4 km.
  let r = run("Sample Hollow Road", "2");
  assert.match(r, /^POINT .* from Main Road\)$/, r);
  let [lat, lon] = at(r);
  assert.ok(Math.abs(lat - 37.4) < 0.0005 && Math.abs(lon - (-81.5 + 3219 / 88400)) < 0.001, r);
  assert.deepEqual(at(run("Sample Hollow", "2", "--from", "WV 99")), [lat, lon]); // spelling and the other label
  assert.deepEqual(at(run("sample hollow rd", "2", "--from", "37.40001,-81.50001")), [lat, lon]);
  assert.match(run("Sample Hollow Road", "4"), /^TOO FAR .* 3\.\d mi/);
  assert.match(run("Nowhere Road", "1"), /^NOT FOUND/);
  assert.match(run("Sample Hollow Road", "1", "--from", "Two Fork Road"), /^NOT FOUND .* do not meet/);
  assert.match(run("Two Fork Road", "1"), /^AMBIGUOUS .* 2 ends/);
  assert.match(run("Two Fork Road", "1", "--from", "Main Road"), /^AMBIGUOUS/); // meets it twice, far apart
  assert.match(run("Main Road", "1"), /^AMBIGUOUS .* no other road/);
  assert.match(run("Main Road", "1", "--from", "Sample Hollow Road"), /^AMBIGUOUS .* branches/); // north or south
  assert.match(run("Sample Hollow Road", "abc"), /^NOT FOUND miles/);
  // 0 miles from a point beside the road: the nearest point on it; never from the road's own mouth, nor from far away.
  assert.match(run("Sample Hollow Road", "0", "--from", "37.40001,-81.50101"), /^POINT 37\.40\d+,-81\.50\d+ \(\d+ m from .* nearest point on /);
  assert.match(run("Sample Hollow Road", "0", "--from", "37.90000,-81.50000"), /^NOT FOUND .* too far/);
  assert.match(run("Sample Hollow Road", "0"), /^NOT FOUND miles/);
  assert.match(spawnSync(py, [join(here, "..", "tools", "roadpoint.py"), "nope-wv", "X", "1"], { cwd: dir, encoding: "utf8" }).stdout, /^NOT FOUND no local\/roads\/shapes/);
  // tools/fetch_roads.py's shape writer, from Overpass-style ways, read back by roadpoint.py.
  const mk = spawnSync(py, ["-c", `
import sys; sys.path.insert(0, sys.argv[1])
import fetch_roads as f
from pathlib import Path
main = [(37.35 + i * 0.01, -81.5) for i in range(16)]
hol = [(37.40, -81.5 + i * 0.002) for i in range(31)]
g = lambda pts: [{"lat": a, "lon": b} for a, b in pts]
js = {"elements": [
  {"type": "way", "id": 1, "tags": {"highway": "primary", "ref": "WV 99", "name": "Main Road"}, "nodes": list(range(1, 17)), "geometry": g(main)},
  {"type": "way", "id": 2, "tags": {"highway": "residential", "name": "Sample Hollow Road"}, "nodes": [6] + list(range(100, 130)), "geometry": g(hol)},
  {"type": "way", "id": 3, "tags": {"highway": "motorway", "ref": "I 64"}, "nodes": [200, 201], "geometry": g([(37.0, -81.0), (37.1, -81.0)])}]}
lines = f.parse_shapes(js, "WV")
assert len(lines) == 2 and not any("I-64" in x or "I 64" in x for x in lines), lines
assert len(lines[1].split("|")[1].split()) == 2, lines[1]  # a straight road keeps only its ends
f.write_shapes(Path("local/roads/shapes/built-wv.txt"), "Built", "WV", lines)
`, join(here, "..", "tools")], { cwd: dir, encoding: "utf8" });
  assert.equal(mk.status, 0, mk.stderr);
  r = spawnSync(py, [join(here, "..", "tools", "roadpoint.py"), "built-wv", "Sample Hollow", "2"], { cwd: dir, encoding: "utf8" }).stdout.trim();
  assert.match(r, /^POINT 37\.40000,-81\.46[34]\d\d .* from (Main Road|WV 99)\)$/, r);
  // Junctions: Mill Road ends on Gallia Pike 15 m short of SR 522 (no shared node with SR 522 there).
  const jn = spawnSync(py, ["-c", `
import sys; sys.path.insert(0, sys.argv[1])
import fetch_roads as f
from pathlib import Path
g = lambda pts: [{"lat": a, "lon": b} for a, b in pts]
js = {"elements": [
  {"type": "way", "id": 1, "tags": {"highway": "primary", "ref": "SR 522", "name": "Sample Furnace Road"}, "nodes": [1, 10, 30, 2], "geometry": g([(38.6990, -82.87), (38.69904, -82.85551), (38.69944, -82.83204), (38.6995, -82.82)])},
  {"type": "way", "id": 2, "tags": {"highway": "secondary", "name": "Gallia Pike"}, "nodes": [3, 10, 20, 4], "geometry": g([(38.69, -82.856), (38.69904, -82.85551), (38.69918, -82.85545), (38.71, -82.855)])},
  {"type": "way", "id": 3, "tags": {"highway": "residential", "name": "Mill Road"}, "nodes": [20, 5, 30], "geometry": g([(38.69918, -82.85545), (38.7000, -82.845), (38.69944, -82.83204)])},
  {"type": "way", "id": 4, "tags": {"highway": "residential", "name": "Oak Street"}, "nodes": [40, 41, 42], "geometry": g([(38.60, -82.80), (38.60, -82.79), (38.60, -82.78)])},
  {"type": "way", "id": 5, "tags": {"highway": "residential", "name": "Elm Street"}, "nodes": [43, 41, 44], "geometry": g([(38.59, -82.79), (38.60, -82.79), (38.61, -82.79)])},
  {"type": "way", "id": 6, "tags": {"highway": "residential", "name": "Dead End Lane"}, "nodes": [50, 51], "geometry": g([(38.50, -82.70), (38.60018, -82.785)])}]}
roads, inter = f.parse_geo(js, "OH")
assert "Mill Road & SR 522 = 38.69904,-82.85551" in inter, inter   # the near miss
assert "Mill Road & SR 522 = 38.69944,-82.83204" in inter, inter   # and the real crossing 2 km east
j = [x for x in inter if x.split(" = ")[0].count(" & ") >= 2]
assert j == ["Gallia Pike & Mill Road & Sample Furnace Road / SR 522 = 38.69911,-82.85548"], j
assert not any("Dead End Lane" in x for x in inter), inter
p = Path("junction-oh.txt")
f.write(p, "Sample", "OH", {"Gallia Pike"}, {"SR 522"}, {}, set(), set(), None, None, (roads, inter))
t = p.read_text()
assert "## JUNCTIONS" in t and t.index("## JUNCTIONS") > t.index("## INTERSECTIONS") and t.count("Gallia Pike & Mill Road & ") == 1, t
f.read_existing(p)
assert sorted(f.read_existing.geo[1]) == sorted(inter)  # --manual-only keeps them
`, join(here, "..", "tools")], { cwd: dir, encoding: "utf8" });
  assert.equal(jn.status, 0, jn.stderr);
  console.log("roadpoint ok");
} finally {
  rmSync(dir, { recursive: true, force: true });
}

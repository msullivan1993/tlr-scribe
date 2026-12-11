// tools/roadmatch.py on a made-up road file: road words it must know (TERRACE) and the "same sound" flag.
// Skipped when python3 is not installed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const py = ["python3", "python"].find((p) => spawnSync(p, ["--version"]).status === 0);
if (!py) { console.log("roadmatch skipped (no python)"); process.exit(0); }
const dir = mkdtempSync(join(tmpdir(), "roadmatch-"));
mkdirSync(join(dir, "local", "roads"), { recursive: true });
writeFileSync(join(dir, "local", "roads", "test-wv.txt"), [
  "# test roads", "## ROADS", "Sue Terrace", "Shaw Street", "Okera Road", "Main Street", "Sea Lane", "See Lane",
  "## ROUTE NUMBERS", "WV 2", "## INTERSECTIONS", "Okera Road & WV 2 = 38.1,-82.1",
].join("\n") + "\n");
const run = (text) => spawnSync(py, [join(here, "..", "tools", "roadmatch.py"), "test-wv", "-"], { cwd: dir, input: text, encoding: "utf8" }).stdout;
try {
  // 2026-12-11: TERRACE was not a road word, so "SIOUX TERRACE" printed "no unknown road names found".
  let r = run("POSSIBLE STRUCTURE FIRE 40 SIOUX TERRACE");
  assert.match(r, /-> Sue Terrace .*STRONG  \(same sound\)/, r);
  r = run("RESPOND TO 12 SUE TER");
  assert.match(r, /no unknown road names found/, r);
  // A real mishearing is STRONG but not "same sound".
  r = run("STATE HIGHWAY 2 AND OPHRAH ROAD");
  assert.match(r, /-> Okera Road .*STRONG/, r);
  assert.doesNotMatch(r, /same sound/, r);
  // Two listed roads share the sound (Sea Lane, See Lane): never "same sound".
  r = run("TREE DOWN ON SI LANE");
  assert.doesNotMatch(r, /same sound/, r);
  console.log("roadmatch ok");
} finally {
  rmSync(dir, { recursive: true, force: true });
}

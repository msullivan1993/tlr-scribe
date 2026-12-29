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
  "Nauvoo-Pond Creek Road", "Pine Creek Road", "Knapp Road", "Concord Drive", "Poplar Street",
  "Fernville-Tolby Road", "Hollins Creek", "Upper Hollins Creek", "Upper Pine Creek",
  "Elsdon Fork Road", "Elsdon Avenue", "Lick Fork Road", "Tarver Creek Road", "Tarfer Creek Road", "Louella Road", "Louella Street",
  "## ROUTE NUMBERS", "WV 2", "## INTERSECTIONS", "Okera Road & WV 2 = 38.1,-82.1",
  "Fernville-Tolby Road & Hollins Creek = 38.2,-82.2", "Hollins Creek & Upper Hollins Creek = 38.3,-82.3",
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
  // 2026-12-11: "597 NAPA CONCRETE" (no road word) was Nauvoo-Pond Creek Road; it was never checked.
  r = run("POSSIBLE CODE 4 IN THE AREA OF 597 NAPA CONCRETE IN THE AREA OF 597 NAPA CONCRETE RECEIVED A CRASH NOTIFICATION TIME NOW 1233");
  assert.match(r, /heard "NAPA CONCRETE" \(after a house number, no road word\)\n  -> Nauvoo-Pond Creek Road .*POSSIBLE/, r);
  assert.doesNotMatch(r, /Knapp Road/, r);
  // The name's own road word: "NAPA POND CREEK ROAD" is Nauvoo-Pond Creek Road first, not Pine Creek Road.
  for (const t of ["597 NAPA POND CREEK ROAD", "597 NAPA CON CREEK", "5097 NAVOO POND CREEK"]) {
    r = run(t);
    assert.match(r, /heard "[^"]+"[^\n]*\n  -> Nauvoo-Pond Creek Road/, t + "\n" + r);
  }
  // Unit and time numbers are not house numbers; words after a house number that sound like no road print nothing.
  r = run("SQUAD 10 UNION FD MEMBERS TIME NOW 1233");
  assert.match(r, /no unknown road names found/, r);
  r = run("1200 DOLLAR GENERAL");
  assert.doesNotMatch(r, /after a house number/, r);
  // 2026-12-17 Prichard: "CENTERVILLE ROAD AND UPPER GRAXTON CREEK ROAD"; the map has only Gragston Creek
  // meeting Centerville-Prichard Road. The upper stretch of a road that meets it counts as meeting it.
  r = run("SINGLE VEHICLE MVA FERNVILLE ROAD AND UPPER HOLINS CREEK ROAD VEHICLE ON ITS TOP");
  assert.match(r, /-> Fernville-Tolby Road .*STRONG .*Upper Hollins Creek \(at Hollins Creek: one road/, r);
  assert.match(r, /-> Upper Hollins Creek .*STRONG .*meets Fernville-Tolby Road \(at Hollins Creek/, r);
  // An upper road with no link to the other road is never made to meet it.
  r = run("TREE DOWN FERNVILLE ROAD AND UPPER PINE CREEK ROAD");
  assert.doesNotMatch(r, /upper or lower stretch/, r);
  // 2026-12-23 Elkhorn City: "1217 ELLSWICK FORK ROAD" = Elswick Fork Road (0.99), kept POSSIBLE by Elswick Avenue.
  r = run("HOUSE FIRE AT 1217 ELLSDON FORK ROAD REPEAT 1217 ELLSDON FORK ROAD");
  assert.match(r, /-> Elsdon Fork Road .*STRONG  \(same sound\)/, r);
  assert.doesNotMatch(r, /-> Elsdon Avenue .*STRONG/, r);
  // Two listed creek roads share the sound: still not "same sound".
  r = run("HOUSE FIRE AT 1217 TARRVER CREEK ROAD");
  assert.doesNotMatch(r, /same sound/, r);
  // 2026-12-27 Lincoln WV: "259 UPPER <listed creek>" offered only other creeks. It is the listed road's upper stretch.
  for (const t of ["HOUSE FIRE 259 UPPER FERNVILLE TOLBY REPEAT 259 UPPER FERNVILLE TOLBY FOR A HOUSE FIRE", "259 LOWER TARVER CREEK ROAD"])
    assert.match(run(t), /-> (Fernville-Tolby Road|Tarver Creek Road) .*STRONG  \(its upper or lower stretch/, t + "\n" + run(t));
  // 2026-12-29 Catlettsburg: a name with no road word that two listed roads share is never one of them by guess.
  r = run("SOMEWHERE BETWEEN THE 3100 BLOCK OF ELSDON FORK AND CHECK 3100 BLOCK OF LORETTA");
  assert.doesNotMatch(r, /listed as/, r); // only one Elsdon Fork; Loretta is not listed
  r = run("SOMEWHERE BETWEEN THE 3100 BLOCK OF LOUELLA AND 25TH STREET");
  assert.match(r, /heard "LOUELLA" \(no road word said\)\n  -> listed as Louella Road; Louella Street: do not pick one/, r);
  assert.doesNotMatch(run("THE 3100 BLOCK OF LOUELLA STREET"), /listed as/);
  console.log("roadmatch ok");
} finally {
  rmSync(dir, { recursive: true, force: true });
}

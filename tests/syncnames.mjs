// tools/fetch_channels.py --sync-names: names renamed in ThinLine are copied into local/ by ref.
// Skipped when python3 is not installed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const py = ["python3", "python"].find((p) => spawnSync(p, ["--version"]).status === 0);
if (!py) { console.log("syncnames skipped (no python)"); process.exit(0); }
const dir = mkdtempSync(join(tmpdir(), "syncnames-"));
mkdirSync(join(dir, "local"));
const w = (f, lines) => writeFileSync(join(dir, "local", f), lines.join("\n") + "\n");
const r = (f) => readFileSync(join(dir, "local", f), "utf8");
w("channels.csv", [
  "system,label,role,can_start,default_place,also_matches,system_ref,talkgroup_ref",
  "Boyd KY Public Safety,BCFIREPG,fire paging,yes,Boyd,Boyd Fire Paging,21019,1939",
  "Boyd KY Public Safety,BCFIREF1,fire,yes,Ashland,,21019,1921",
  "Kentucky State Police,KSP P14,law,yes,,,21000,5",
  "Cabell WV Public Safety,CCDIRTD,tactical,no,,,,",
]);
w("channels-skipped.csv", ["system,label,system_ref,talkgroup_ref,reason", "Boyd KY Public Safety,BCOLD,21019,77,unused"]);
w("systems.csv", ["system,notes", "Boyd KY Public Safety,Boyd County", "Kentucky State Police,KSP", "Cabell WV Public Safety,Cabell"]);
w("departments.csv", ["system,department,type,stations,units,tone_names,notes", "Boyd KY Public Safety,Ashland FD,Fire,40,,Ashland FD (Sta. 40); Old Tone,", "Cabell WV Public Safety,Barboursville FD,Fire,200,,BVFD,"]);
w("LOCALRULES.md", ["Boyd KY Public Safety is a county system."]);
writeFileSync(join(dir, "tg.csv"), [
  "system,label,name,system_ref,talkgroup_ref",
  "Boyd County KY,BC FIRE PAGE,Boyd Fire Paging,21019,1939",
  "Boyd County KY,BCFIREF1,,21019,1921",
  "Boyd County KY,BCOLD2,,21019,77",
  "KY Troopers,KSP P14,,21000,5",
].join("\n") + "\n");
writeFileSync(join(dir, "tones.csv"), ["system,talkgroup,talkgroup_name,tone_set", "Boyd County KY,BCFIREPG,,Ashland FD (Sta. 40)"].join("\n") + "\n");
const run = (...a) => spawnSync(py, [join(here, "..", "tools", "fetch_channels.py"), "--from", join(dir, "tg.csv"), "--sync-names", ...a], { cwd: dir, encoding: "utf8" });
try {
  const before = r("channels.csv");
  let o = run("--dry-run");
  assert.equal(o.status, 0, o.stderr);
  assert.match(o.stdout, /dry run/);
  assert.equal(r("channels.csv"), before);
  o = run("--tonesets", join(dir, "tones.csv"));
  assert.equal(o.status, 0, o.stderr);
  const ch = r("channels.csv");
  assert.match(ch, /^Boyd County KY,BC FIRE PAGE,fire paging,yes,Boyd,Boyd Fire Paging,21019,1939$/m);
  assert.match(ch, /^Boyd County KY,BCFIREF1,/m);
  assert.match(ch, /^KY Troopers,KSP P14,/m);
  assert.match(ch, /^Cabell WV Public Safety,CCDIRTD,/m); // no refs: untouched
  assert.match(r("channels-skipped.csv"), /^Boyd County KY,BCOLD2,21019,77/m);
  assert.match(r("systems.csv"), /^Boyd County KY,Boyd County$/m);
  assert.match(r("systems.csv"), /^Cabell WV Public Safety,Cabell$/m);
  assert.match(r("departments.csv"), /^Boyd County KY,Ashland FD,/m);
  assert.match(o.stdout, /lost the state police word/);
  assert.match(o.stdout, /LOCALRULES\.md mentions "Boyd KY Public Safety"/);
  assert.match(o.stdout, /Ashland FD: Old Tone/);
  assert.doesNotMatch(o.stdout, /Ashland FD: Ashland FD \(Sta\. 40\)/);
  assert.doesNotMatch(o.stdout, /BVFD/); // Cabell not in the export: not compared
  // A second run finds nothing left to change.
  o = run();
  assert.match(o.stdout, /Name sync: 0 changes/);
  console.log("syncnames ok");
} finally { rmSync(dir, { recursive: true, force: true }); }

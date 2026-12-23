// tools/fetch_roads.py --manual-only: "cross:" and "point:" lines in local/roads/manual reach the road file, once.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "roads-"));
try {
  mkdirSync(join(dir, "tools")); mkdirSync(join(dir, "local/roads/manual"), { recursive: true });
  copyFileSync(join(root, "tools/fetch_roads.py"), join(dir, "tools/fetch_roads.py"));
  writeFileSync(join(dir, "local/counties.txt"), "Lawrence:OH:39087\n");
  const file = join(dir, "local/roads/lawrence-oh.txt");
  writeFileSync(file, "# test\n## ROADS\nIrene Road\n## ROUTE NUMBERS\nSR 775\n## ROAD POINTS (x)\nIrene Road = 38.44282,-82.37559\n## INTERSECTIONS (x)\nIrene Road & SR 775 = 38.44514,-82.38111\n## JUNCTIONS (x)\nHarborview & Irene Road & SR 7 = 38.44514,-82.38111\n");
  writeFileSync(join(dir, "local/roads/manual/lawrence-oh.txt"), "County Road 775\ncross: County Road 775 & Irene Road = 38.44318,-82.37643\npoint: County Road 775 = 38.44451,-82.37633\n");
  const py = process.platform === "win32" ? "py" : "python3";
  for (let i = 0; i < 2; i++) execFileSync(py, ["tools/fetch_roads.py", "--manual-only"], { cwd: dir });
  const lines = readFileSync(file, "utf8").split("\n");
  const at = (x) => { assert.equal(lines.filter((l) => l === x).length, 1, x); return lines.indexOf(x); };
  const head = (h) => lines.findIndex((l) => l.startsWith("## " + h));
  assert.ok(at("County Road 775") < head("ROUTE NUMBERS"));
  const p = at("County Road 775 = 38.44451,-82.37633"); assert.ok(p > head("ROAD POINTS") && p < head("INTERSECTIONS"));
  const c = at("County Road 775 & Irene Road = 38.44318,-82.37643"); assert.ok(c > head("INTERSECTIONS") && c < head("JUNCTIONS"));
  at("Irene Road & SR 775 = 38.44514,-82.38111");
} finally { rmSync(dir, { recursive: true, force: true }); }
console.log("manual road lines ok");

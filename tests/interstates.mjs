// tools/fetch_interstates.py: a mile marker between two known points lies on the road, not on the straight line.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const py = process.platform === "win32" ? "python" : "python3";
const code = `
import sys, json
sys.path.insert(0, "tools")
import fetch_interstates as f, fetch_roads as r
M = f.MILE / 111000
# 4 miles north, then 4 miles back south-east: the ends are close together, the road is not straight.
a, top, b = (38.0, -82.0), (38.0 + 3 * M, -82.0), (38.0 + 3 * M, -82.0 + 3 * f.MILE / (111320 * 0.7877))
road = [({"I 99"}, [a, top, b])]
got = dict(f.fill("I 99", [(10, a), (16, b)], road))
bad = dict(f.fill("I 99", [(10, a), (30, b)], road))
# The road between carries other numbers: nothing is counted through.
other = f.fill("I 99", [(10, a), (16, b), (80, top)], road)
pts = r.new_points(); pts["I 99"]["exit"]["10"].append(a); pts["I 99"]["exit"]["16"].append(b); pts["I 99"]["exit"]["18"].append((38.1, -82.0))
print("\\n@@" + json.dumps({"n": len(got), "off13": f.dist(got[13], top), "off12": f.dist(got[12], (38.0 + 2 * M, -82.0)), "bad": len(bad), "other": len(other), "lines": r.point_lines(pts)}))
`;
const r = JSON.parse(execFileSync(py, ["-c", code], { cwd: root, encoding: "utf8" }).split("@@")[1]);
let failed = 0;
const ok = (name, pass, extra) => { console.log(`${pass ? "ok  " : "FAIL"} ${name}${pass ? "" : " " + JSON.stringify(extra)}`); if (!pass) failed++; };
ok("every half mile between the points", r.n === 11, r);
ok("the middle mile is at the bend", r.off13 < 30, r);
ok("an earlier mile is on the first leg", r.off12 < 30, r);
ok("a length that does not fit the numbers gives nothing", r.bad === 0, r);
ok("a stretch signed with other numbers gives nothing", r.other === 0, r);
ok("a straight line only across 2 miles", r.lines.some(l => l.startsWith("I 99 MM 17 ")) && !r.lines.some(l => l.startsWith("I 99 MM 13 ")), r.lines);
if (failed) process.exit(1);

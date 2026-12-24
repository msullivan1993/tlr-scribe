// Rules layout (public-safety): RULES.md is what every run reads, so it stays small; the parts only some runs
// need live in modules/ and RULES.md names each module with its trigger. Guards against the 155 KB RULES.md
// (about 40k tokens on every run) growing back, and against a module RULES.md names going missing.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const prof = join(dirname(fileURLToPath(import.meta.url)), "..", "profiles", "public-safety");
const rules = readFileSync(join(prof, "RULES.md"), "utf8");
const mods = readdirSync(join(prof, "modules")).filter((f) => f.endsWith(".md"));
assert.ok(Buffer.byteLength(rules) < 80000, `RULES.md is ${Buffer.byteLength(rules)} bytes: move a section only some runs need into a module`);
// Every module has a trigger line in REFERENCE FILES, and every module named there exists.
for (const m of mods) assert.ok(new RegExp(`^- ${m.replace(".", "\\.")}: `, "m").test(rules), `RULES.md lists no trigger for modules/${m}`);
for (const [, m] of rules.matchAll(/^- ([a-z-]+\.md): /gm)) if (!["LOCALRULES.md", "places.md", "units.md", "codes.md"].includes(m)) assert.ok(mods.includes(m), `RULES.md names modules/${m}, which is missing`);
// Each moved section lives in exactly one file.
const all = { "RULES.md": rules, ...Object.fromEntries(mods.map((m) => [m, readFileSync(join(prof, "modules", m), "utf8")])) };
const where = (re) => Object.entries(all).filter(([, t]) => re.test(t)).map(([f]) => f);
for (const [re, file] of [[/^LABELS \(incident type/m, "writing.md"], [/^POST FORMAT/m, "writing.md"], [/^WRITING THE POST$/m, "writing.md"], [/^CONTENT RULES/m, "writing.md"],
  [/^WEB SEARCHES:/m, "location.md"], [/^LOCATION \(the location part/m, "location.md"], [/^ROAD CHECK/m, "location.md"], [/^PLACE RULES/m, "location.md"],
  [/^- C\. A crash DISPATCHED/m, "auto-post.md"], [/^- C3\. A CALL UPGRADED/m, "auto-post.md"], [/^- C4\. A CRASH DISPATCHED ON AN EMS CHANNEL/m, "auto-post.md"], [/^EMS CRASH DISPATCH/m, "RULES.md"], [/NAMED LANDMARKS \(both settings/, "auto-post.md"], [/GARBLED NAME, ONE FIT \(owner/, "auto-post.md"], [/^   - A BUSINESS SAID WITH ITS ADDRESS/m, "location.md"], [/^   EXCEPTION, A ROAD THE MAP LACKS, CONFIRMED/m, "location.md"], [/^- F\. A hazardous/m, "auto-post.md"], [/^- G\. A gas leak/m, "auto-post.md"],
  [/^FILTER \(decide this first/m, "RULES.md"], [/^MATCHING TRAFFIC TO INCIDENTS/m, "RULES.md"], [/^ENDINGS AND CLEARING/m, "RULES.md"], [/^STEPS$/m, "RULES.md"], [/^A TONE-OUT IS A PAGE/m, "RULES.md"], [/^- ONE OPEN CRASH IN THE COUNTY/m, "RULES.md"], [/^- OUTCOME LINES:/m, "RULES.md"], [/^- HELD DETAILS LIVE IN THE RECORD/m, "RULES.md"], [/^- PUBLISHED POSTS CHANGE ONLY FOR THE PICTURE/m, "writing.md"]])
  assert.deepEqual(where(re), [file], `${re} should be only in ${file}`);
console.log("rules layout ok:", Buffer.byteLength(rules), "bytes in RULES.md,", mods.length, "modules");

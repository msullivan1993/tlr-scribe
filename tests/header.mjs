// Header shapes: one line "type · location · place · date" (current) and two lines (older posts).
// Checks the review page's parseHead/buildHead round-trip and the Worker's ongoing-incident test.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const html = readFileSync(new URL("../worker/review.html", import.meta.url), "utf8");
const helpers = html.slice(html.indexOf("const HEAD_DATE"), html.indexOf("const pubName"));
const { parseHead, buildHead } = new Function(helpers + "; return { parseHead, buildHead };")();
const w = readFileSync(new URL("../worker/worker.js", import.meta.url), "utf8");
const consts = w.slice(w.indexOf("const INCIDENT_START"), w.indexOf("function isOngoingText"));
let fn = w.slice(w.indexOf("function isOngoingText")); fn = fn.slice(0, fn.indexOf("function closesPost")); fn += w.slice(w.indexOf("function closesPost")).split("\n}\n")[0] + "\n}\n";
const isOngoingText = new Function(consts + fn + "; return isOngoingText;")();

const one = "🔥 Structure Fire · 1200 block of Winchester Avenue · Ashland, Boyd County, KY · Nov 28, 2026, 2:00 PM";
const two = "🔥 Structure Fire · Ashland, Boyd County, KY\n1200 block of Winchester Avenue · Nov 28, 2026, 2:00 PM";
const noloc = "🚗 Vehicle Crash · Pike County, KY · Nov 28, 2026, 7:22 AM";
for (const head of [one, two, noloc]) {
  const h = parseHead(head + "\n\nSummary.");
  assert.equal(buildHead(h).join("\n"), head);
}
assert.equal(parseHead(one).loc, "1200 block of Winchester Avenue");
assert.equal(parseHead(two).place, "Ashland, Boyd County, KY");
assert.equal(parseHead(noloc).loc, "");
assert.equal(isOngoingText(one + "\n\nAshland FD is responding."), true);
assert.equal(isOngoingText(one + "\n\nAshland FD responded."), false);
assert.equal(isOngoingText(two + "\n\nAshland FD responded."), false);
assert.equal(isOngoingText(two + "\n\nAshland FD is responding."), true);
const crash = "🚗 Vehicle Crash · I-64 westbound, MM 149 · Carter County, KY · Nov 29, 2026, 6:27 PM\n\nOlive Hill FD is responding.";
assert.equal(isOngoingText(crash + "\n\nUPDATE 6:51 PM: Morehead FD was asked to disregard, and a wrecker was requested."), true);
assert.equal(isOngoingText(crash + "\n\nUPDATE 6:51 PM: The call was cancelled."), false);
assert.equal(isOngoingText(crash + "\n\nUPDATE 7:20 PM: Crews cleared the scene, and the road remains closed."), false);
// Body sentences that start with "A" or "An" are flagged (WORDING); header, footer and UPDATE prefixes are not.
let wc = w.slice(w.indexOf("function wordingChecks")); wc = wc.slice(0, wc.indexOf("\n}\n") + 3);
let slips = w.slice(w.indexOf("const WORDING_SLIPS")); slips = slips.slice(0, slips.indexOf("function wordingChecks"));
const wordingChecks = new Function(slips + wc + "; return wordingChecks;")();
const foot = "\n\nInformation is from live scanner transcriptions and may not be complete or accurate.\n🎧 A footer line.";
assert.equal(wordingChecks(crash + foot).length, 0);
const bad = wordingChecks(crash + " A female was reported complaining of injuries.\n\nUPDATE 6:51 PM: A medical helicopter has been requested. The caller reported a car in a ditch." + foot);
assert.equal(bad.filter((x) => /starts with "A"/.test(x)).length, 2);
assert.ok(bad.some((x) => /passive "was reported"/.test(x)));
assert.ok(bad.some((x) => /bare "injuries"/.test(x)));
assert.equal(wordingChecks(crash + "\n\nUPDATE 6:51 PM: One of the drivers said no one was hurt. Crews report the driver is not injured. One female is complaining of a neck injury. Crews are checking one female with unknown injuries. Crews report no injuries." + foot).length, 0);
assert.ok(wordingChecks(crash + " One female has unknown injuries." + foot).some((x) => /with unknown injuries/.test(x)));
assert.ok(wordingChecks(crash + " Crews are treating one person with injuries." + foot).some((x) => /bare "injuries"/.test(x)));
assert.ok(wordingChecks(crash + " The home is full of smoke and everyone is being gotten out." + foot).some((x) => /RADIO WORDS INTO PLAIN ENGLISH/.test(x)));
assert.equal(wordingChecks(crash + " The caller reported the home is full of smoke and everyone is getting out. Everyone is out of the residence." + foot).length, 0);
const radio = wordingChecks(crash + " Dispatch said both were out of the vehicles. Injuries were unknown.\n\nUPDATE 3:16 PM: The first engine is on scene.\n\nUPDATE 3:20 PM: Crews report nothing showing. Other units were told they can cancel." + foot);
assert.ok(wordingChecks(crash + "\n\nUPDATE 2:37 PM: The unit now reports the fire is about half the size first reported." + foot).some((x) => /change in reports/.test(x)));
assert.equal(wordingChecks(crash + "\n\nUPDATE 2:37 PM: The first unit on scene reports the fire is not under control." + foot).length, 0);
for (const re of [/narrates the radio/, /Injuries were unknown/, /arrival alone/, /radio jargon/, /can cancel/]) assert.ok(radio.some((x) => re.test(x)), String(re));
assert.equal(wordingChecks(crash + " Crews requested a medical helicopter for an adult male." + foot).length, 0);
// "Crews report" in the summary is dispatch taken for a size-up (Flatwoods, post 2177); an UPDATE line may say it.
const crewSlip = (t) => wordingChecks(crash + t + foot).some((x) => /credits crews in the summary/.test(x));
assert.ok(crewSlip(" Crews report two vehicles overturned."));
assert.ok(crewSlip(" The first unit on scene reports one vehicle in a ditch."));
assert.ok(!crewSlip(" The caller reported two vehicles overturned. Crews requested a medical helicopter."));
assert.ok(!crewSlip("\n\nUPDATE 6:51 PM: Crews report two vehicles overturned."));
console.log("header ok");
// A Possible Structure Fire whose body says fire was found in the building is flagged for a Working relabel (FIRE LABELS).
let lc = w.slice(w.indexOf("const WORKING_FIRE_WORDS")); lc = lc.slice(0, lc.indexOf("\n}\n") + 3);
const labelChecks = new Function(lc + "; return labelChecks;")();
const fire = "🔥 Possible Structure Fire · 10600 block of KY 5 · Ashland, Boyd County, KY · Dec 19, 2026, 7:25 PM\n\nCannonsburg VFD is responding to a possible structure fire.";
assert.equal(labelChecks(fire + "\n\nUPDATE 8:04 PM: Crews found fire in the attic, and the fire is under control." + foot).length, 1);
assert.equal(labelChecks(fire + "\n\nUPDATE 7:50 PM: Crews are working on the main body of fire." + foot).length, 1);
assert.equal(labelChecks(fire + "\n\nUPDATE 7:33 PM: The first unit on scene reports smoke from the eave, and everyone is out." + foot).length, 0);
assert.equal(labelChecks(fire.replace("Possible", "Working") + "\n\nUPDATE 8:04 PM: Crews found fire in the attic." + foot).length, 0);
assert.equal(labelChecks("🔥 Possible Structure Fire · Ashland, Boyd County, KY · Dec 19, 2026, 7:25 PM\n\nFire showing is written in the footer only." .replace("Fire showing is written in the footer only.", "Ashland FD is responding.") + "\n\nInformation is from scanner. Fire showing.").length, 0);
// An UPDATE line never says someone is trapped or still inside; only a rescue crews confirm (writing.md Updates 7).
let ec = w.slice(w.indexOf("const TRAPPED_WHO")); ec = ec.slice(0, ec.indexOf("\n}\n") + 3);
const entrapmentChecks = new Function(ec + "; return entrapmentChecks;")();
const ent = (update, type = "Vehicle Crash, Possible Entrapment") => entrapmentChecks(crash.replace("Vehicle Crash", type) + " The caller reported one person is trapped." + (update ? "\n\nUPDATE 6:51 PM: " + update : "") + foot).length;
assert.equal(ent(""), 0, "the original post may report it");
for (const u of ["Crews report the resident is not out of the home.", "Crews on scene report one person is trapped.", "Crews confirm entrapment.", "One person is still inside the home.",
  "The driver is pinned under the vehicle.", "Crews are working to free the driver.", "The driver has not been freed.", "Callers reported the person has been freed.", "Two people are unaccounted for."]) assert.equal(ent(u), 1, u);
for (const u of ["Crews freed the driver.", "The driver has been freed from the vehicle.", "Crews report no one is trapped.", "Crews report no entrapment.", "Everyone is out of the home.", "No one was found inside.",
  "The fire is still inside the walls.", "Crews on scene report the house trailer is fully engulfed.", "One lane is still blocked."]) assert.equal(ent(u), 0, u);
assert.equal(ent("Crews on scene report two vehicles.", "Vehicle Crash with Entrapment"), 1);
assert.equal(ent("Crews freed the driver.", "Vehicle Crash with Entrapment"), 0);
console.log("entrapment ok");

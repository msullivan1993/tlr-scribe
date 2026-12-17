// Train collisions (RULES.md Train collisions): urgent wake words, urgent notice labels, poll keywords,
// and the Worker's hold that keeps a person struck by a train a draft.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const w = readFileSync(new URL("../worker/worker.js", import.meta.url), "utf8");
const grab = (name) => eval(w.match(new RegExp(`const ${name} = (.*);\\n`))[1]);
const URGENT_ALERT = grab("URGENT_ALERT"), URGENT_CONTEXT = grab("URGENT_CONTEXT"), URGENT_TYPE = grab("URGENT_TYPE");
for (const t of ["STATION 12 RESPOND PERSON STRUCK BY A TRAIN NEAR THE 13TH STREET CROSSING", "TRAIN VS PEDESTRIAN AT MILE POST 4", "CAR VS TRAIN AT THE DEPOT ROAD CROSSING",
  "VEHICLE STRUCK BY TRAIN ON KY 3", "train versus vehicle at the crossing", "SUBJECT HIT BY THE TRAIN", "train derailment near the yard"]) {
  assert.ok(URGENT_ALERT.test(t), "alert " + t); assert.ok(URGENT_CONTEXT.test(t), "context " + t);
}
for (const t of ["FIREFIGHTER TRAINING AT STATION 2", "TRAINING CENTER FIRE ALARM", "MEDIC 2 RESPOND CHEST PAIN"]) assert.ok(!URGENT_ALERT.test(t), t);
for (const h of ["⚠️ Person Struck by Train · Main Street crossing", "🚗 Train vs. Vehicle Crash · KY 3"]) assert.ok(URGENT_TYPE.test(h.split("·")[0]), h);
assert.match(w, /high angle rescue,struck by a train,/);
const src = w.slice(w.indexOf("const AUTO_HOLD_DEATH"), w.indexOf("// --- Notifications for D1 posts"));
const autoPostHold = new Function(src + "; return autoPostHold;")();
assert.equal(autoPostHold({}, "⚠️ Person Struck by Train · Main Street crossing · Kenova, Wayne County, WV\n\nKenova FD is responding."), "person struck by a train (always a draft)");
assert.equal(autoPostHold({}, "🚗 Vehicle Crash · Depot Road\n\nCrews are responding to a report of a pedestrian struck by a train."), "person struck by a train (always a draft)");
assert.equal(autoPostHold({}, "🚗 Train vs. Vehicle Crash · Depot Road crossing · Kenova, Wayne County, WV\n\nA vehicle was struck by a train. Kenova FD is responding."), null);
// The footer's promo line carries a web address and a price; checks cut the footer off, old wording and new.
for (const foot of ["Information is from live scanner transcriptions and may not be complete or accurate.\n🎧 Listen to live scanner traffic, receive alerts, see incidents on a map, and more ➜ scanner.example.com",
  "Information is summarized from live scanner radio transcriptions and may not be complete or accurate. This post may be updated automatically as new information comes in.\n🎧 Listen to live scanner traffic, get alerts, and more, starting at $4.99/mo ➜ scanner.example.com"])
  assert.equal(autoPostHold({}, "🔥 Structure Fire · Main Street · Kenova, Wayne County, WV\n\nKenova FD is responding.\n\n" + foot), null, foot);
assert.notEqual(autoPostHold({}, "🔥 Structure Fire · Main Street · Kenova, Wayne County, WV\n\nSee scanner.example.com for more.\n\nInformation is from live scanner transcriptions."), null);
console.log("train ok");

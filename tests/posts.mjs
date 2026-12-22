import { DatabaseSync } from "node:sqlite";
const W = (await import("./worker.mjs")).default;
const sq = new DatabaseSync(":memory:");
function stmt(sql, args = []) { return { bind: (...a) => stmt(sql, a), _sql: sql, _args: args,
  async first() { const s = sq.prepare(sql); return (/RETURNING|^\s*SELECT/i.test(sql) ? s.get(...args) : (s.run(...args), null)) ?? null; },
  async all() { return { results: sq.prepare(sql).all(...args) }; }, async run() { sq.prepare(sql).run(...args); return {}; } }; }
const DB = { prepare: (sql) => stmt(sql), async batch(list) { for (const s of list) sq.prepare(s._sql).run(...s._args); return []; } };
const kv = new Map();
const SEEN = { async get(k) { return kv.get(k) ?? null; }, async put(k, v) { kv.set(k, String(v)); }, async delete(k) { kv.delete(k); }, async list() { return { keys: [] }; } };
let fbText = {}; let fbLog = []; const fbMedia = {}; let fbMediaN = 0, fbNoSwap = false;
globalThis.fetch = async (u, init = {}) => {
  u = String(u);
  if (u.startsWith("https://graph.facebook.com/")) {
    const path = u.split("/").slice(4).join("/").split("?")[0];
    const params = new URLSearchParams(init.body || u.split("?")[1] || "");
    fbLog.push(`${init.method || "GET"} ${path}`);
    if (path.endsWith("/photos") && params.get("published") === "false") return new Response(JSON.stringify({ id: "M_" + (++fbMediaN) }));
    if (path.endsWith("/photos")) { fbText["P_1"] = params.get("message"); return new Response(JSON.stringify({ id: "photo1", post_id: "P_1" })); }
    if (path.endsWith("/feed") && params.get("attached_media")) { const id = "A_" + (++fbMediaN); fbText[id] = params.get("message"); fbMedia[id] = JSON.parse(params.get("attached_media"))[0].media_fbid; return new Response(JSON.stringify({ id })); }
    if (path.endsWith("/feed")) { fbText["P_2"] = params.get("message"); return new Response(JSON.stringify({ id: "P_2" })); }
    if ((init.method || "GET") === "GET") { const f = params.get("fields") || ""; return new Response(JSON.stringify(f === "message" ? { message: fbText[path] } : f.startsWith("attachments") ? { attachments: { data: fbMedia[path] ? [{ target: { id: fbMedia[path] } }] : [] } } : { permalink_url: "https://fb/" + path })); }
    if (params.get("attached_media")) { if (!fbNoSwap) fbMedia[path] = JSON.parse(params.get("attached_media"))[0].media_fbid; return new Response(JSON.stringify({ success: true })); }
    fbText[path] = params.get("message"); return new Response(JSON.stringify({ success: true }));
  }
  if (u.includes("map.png")) return new Response("PNG", { headers: { "Content-Type": "image/png" } });
  return new Response("{}", { status: 200 });
};
const env = { DB, SEEN, AUTO_POST: "on", MCP_SECRET: "s", FB_PAGE_ID: "PAGE", FB_PAGE_TOKEN: "tok", IMAGE_KEY: "ik", REVIEW_TOKEN: "rt", TLR_SECRET: "t" };
const mcp = async (name, args) => { const r = await W.fetch(new Request("https://x/mcp", { method: "POST", headers: { Authorization: "Bearer s" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), env, {}); const j = await r.json(); const t = j.result.content[0].text; return j.result.isError ? "ERR " + t : JSON.parse(t); };
const rv = async (path, body) => { const r = await W.fetch(new Request("https://x/review/api/" + path, { method: body ? "POST" : "GET", headers: { Cookie: "scribe_review=rt", "X-Scribe": "1", "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), env, {}); return [r.status, r.headers.get("Content-Type").includes("json") ? await r.json() : await r.text()]; };
const tl = await (await W.fetch(new Request("https://x/mcp", { method: "POST", headers: { Authorization: "Bearer s" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }), env, {})).json();
console.log("tools:", tl.result.tools.map((t) => t.name).join(","));
const text1 = "🔥 Structure Fire · Ashland, Boyd County, KY\n1200 block of Winchester Avenue · Nov 26, 2026, 2:00 AM\n\nAshland FD is responding.\n\nInformation is from live scanner transcriptions and may not be complete or accurate.";
const c1 = await mcp("post_create", { text: text1, image: { e: "🔥", l1: "POSSIBLE STRUCTURE FIRE", l3: "Ashland, Boyd Co, KY", mode: "block", q: "1200 Winchester Ave, Ashland, KY" } });
console.log("create:", c1);
console.log("owner save:", await rv("save", { id: c1.id, version: 1, text: text1.replace("Ashland FD", "Ashland Fire Department") }));
console.log("bot stale update:", (await mcp("post_update", { id: c1.id, version: 1, text: text1 + "\nUPDATE 2:05 AM: x" })).slice(0, 90));
const pl = await mcp("post_list", {});
const cur = pl.posts.find((p) => p.id === c1.id);
console.log("bot fresh update:", await mcp("post_update", { id: c1.id, version: cur.version, text: cur.text.replace("responding.", "responding.\n\nUPDATE 2:05 AM: Crews report smoke showing.") }));
const p = (await rv("post?id=" + c1.id))[1];
console.log("versions:", p.versions.map((v) => `v${v.version}:${v.by}`).join(" "), "owner_edited:", p.owner_edited);
console.log("publish stale:", (await rv("publish", { id: c1.id, version: 1 }))[0]);
console.log("publish:", await rv("publish", { id: c1.id, version: p.version, text: p.text }));
console.log("fb:", fbLog.join(" | "));
// owner edits on Facebook, then bot updates with the old version
fbText["P_1"] = fbText["P_1"] + "\n(owner fix on FB)";
const pl2 = (await mcp("post_list", {})).posts.find((x) => x.id === c1.id);
console.log("bot update after FB edit:", String(await mcp("post_update", { id: c1.id, version: pl2.version, text: pl2.text + "\nUPDATE 2:20 AM: Fire out." })).slice(0, 100));
const pl3 = (await mcp("post_list", {})).posts.find((x) => x.id === c1.id);
console.log("text now has owner fix:", pl3.text.includes("owner fix"), "v", pl3.version);
console.log("bot retry:", await mcp("post_update", { id: c1.id, version: pl3.version, text: pl3.text + "\nUPDATE 2:20 AM: Fire out." }), "fb has both:", fbText["P_1"].includes("owner fix") && fbText["P_1"].includes("Fire out"));
// auto-post
const c2 = await mcp("post_create", { text: "🔥 Structure Fire · X\nY · Z\n\nWorking fire.", auto_post_minutes: 5 });
console.log("auto:", c2);
console.log("pull back:", await mcp("post_pull_back", { id: c2.id, reason: "test" }));
const c3 = await mcp("post_create", { text: "🔥 Structure Fire · Q\nY · Z\n\nWorking fire.", auto_post_minutes: 1 });
sq.prepare("UPDATE posts SET auto_post_at = 0 WHERE id = ?").run(c3.id);
await new Promise((res) => { const p = []; W.scheduled({}, { ...env, POLL: "off" }, { waitUntil: (x) => p.push(x) }); Promise.all(p).then(res); });
console.log("after cron:", sq.prepare("SELECT id, state, fb_id FROM posts").all().map((r) => `${r.id}:${r.state}:${r.fb_id || ""}`).join(" "));
console.log("supersede:", await mcp("post_supersede", { id: c2.id, reason: "dup of 1" }));
console.log("corrections:", (await rv("corrections", { heard: "GRACELAND", means: "Branchland" }))[0], (await mcp("get_work", {})).corrections);
console.log("list:", Object.entries((await rv("list"))[1]).map(([k, v]) => k + "=" + (Array.isArray(v) ? v.length : v)).join(" "));
console.log("image:", (await rv("image?l1=A&mode=town&q=Ashland"))[0]);
console.log("page:", (await W.fetch(new Request("https://x/review?token=rt"), env, {})).status, (await W.fetch(new Request("https://x/review"), env, {})).status);
console.log("off:", (await mcp.call(null, "post_list", {}, { ...env })) && "");
// DRY RUN: a note on post_create stays a draft and lands in the post's history
{
  const assert = (await import("node:assert")).default;
  const d = await mcp("post_create", { text: "🚗 Vehicle Crash · US 23 near exit 1 · Ashland, Boyd County, KY · Nov 29, 2026, 2:00 AM\n\nAshland FD is responding to a crash.", note: "dry run: would auto-post (crash_injury: respond for an MVA)" });
  assert.equal(d.state, "draft");
  const v = (await rv("post?id=" + d.id))[1].versions[0];
  assert.ok(/^draft · dry run: would auto-post/.test(v.note), v.note);
  console.log("dry run ok");
}

// FB_LINK_COMMENT: the footer's 🎧 line goes to a Page comment; the stored text keeps it; live edits stay stripped.
{
  const assert = (await import("node:assert")).default;
  const envL = { ...env, FB_LINK_COMMENT: "on" };
  const promo = "🎧 Listen to live scanner traffic ➜ scanner.example.com";
  const t = "🔥 Brush Fire · Link Test, Boyd County, KY\nRoute 5 · Nov 26, 2026, 3:00 AM\n\nCrews are responding.\n\nInformation is from live scanner transcriptions and may not be complete or accurate.\n" + promo;
  const c = await mcp("post_create", { text: t, hold: "not_confirmed" });
  fbLog = []; let comment = null;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u, init = {}) => {
    if (String(u).includes("/comments")) { comment = new URLSearchParams(init.body).get("message"); return new Response(JSON.stringify({ id: "C_1" })); }
    return realFetch(u, init);
  };
  const p = (await W.fetch(new Request("https://x/review/api/post?id=" + c.id, { headers: { Cookie: "scribe_review=rt", "X-Scribe": "1" } }), envL, {}));
  const pv = (await p.json());
  const pub = await W.fetch(new Request("https://x/review/api/publish", { method: "POST", headers: { Cookie: "scribe_review=rt", "X-Scribe": "1", "Content-Type": "application/json" }, body: JSON.stringify({ id: c.id, version: pv.version, text: pv.text }) }), envL, {});
  assert.equal(pub.status, 200);
  const fbId = sq.prepare("SELECT fb_id, text, state FROM posts WHERE id = ?").get(c.id);
  assert.equal(fbId.state, "published");
  assert.ok(fbId.text.endsWith(promo), "stored text keeps the line");
  assert.ok(!fbText[fbId.fb_id].includes("🎧"), "Facebook text has no link line");
  assert.equal(comment, promo);
  // bot live edit: no false "edited on Facebook", Facebook stays stripped
  const cur = (await mcp("post_list", {})).posts.find((x) => x.id === c.id);
  const upd = await mcp("post_update", { id: c.id, version: cur.version, text: cur.text.replace("responding.", "responding.\n\nUPDATE 3:10 AM: Fire is out.") });
  assert.ok(typeof upd === "object", String(upd));
  assert.ok(fbText[fbId.fb_id].includes("Fire is out") && !fbText[fbId.fb_id].includes("🎧"));
  // works after the switch is turned off too (env without FB_LINK_COMMENT)
  const cur2 = (await mcp("post_list", {})).posts.find((x) => x.id === c.id);
  const upd2 = await mcp("post_update", { id: c.id, version: cur2.version, text: cur2.text.replace("Fire is out.", "Fire is out. Crews cleared.") });
  assert.ok(typeof upd2 === "object", String(upd2));
  assert.ok(!fbText[fbId.fb_id].includes("🎧"));
  // owner edit on Facebook keeps the stored link line
  fbText[fbId.fb_id] += "\n(owner fix)";
  const cur3 = (await mcp("post_list", {})).posts.find((x) => x.id === c.id);
  const r3 = await mcp("post_update", { id: c.id, version: cur3.version, text: cur3.text.replace("Crews cleared.", "Crews cleared the scene.") });
  assert.ok(String(r3).includes("edited on Facebook"), String(r3));
  const after = sq.prepare("SELECT text FROM posts WHERE id = ?").get(c.id).text;
  assert.ok(after.includes("(owner fix)") && after.endsWith(promo), after);
  // a failed comment doesn't fail the publish
  globalThis.fetch = async (u, init = {}) => String(u).includes("/comments") ? new Response(JSON.stringify({ error: { message: "no permission" } }), { status: 403 }) : realFetch(u, init);
  const c2 = await mcp("post_create", { text: t.replace("Link Test", "Link Test Two"), hold: "not_confirmed" });
  const pv2 = await (await W.fetch(new Request("https://x/review/api/post?id=" + c2.id, { headers: { Cookie: "scribe_review=rt", "X-Scribe": "1" } }), envL, {})).json();
  const pub2 = await W.fetch(new Request("https://x/review/api/publish", { method: "POST", headers: { Cookie: "scribe_review=rt", "X-Scribe": "1", "Content-Type": "application/json" }, body: JSON.stringify({ id: c2.id, version: pv2.version, text: pv2.text }) }), envL, {});
  assert.equal(pub2.status, 200);
  assert.equal(sq.prepare("SELECT state FROM posts WHERE id = ?").get(c2.id).state, "published");
  globalThis.fetch = realFetch;
  console.log("link comment: ok");
}

// Worker LOCKED check on auto-posts: juvenile suspects are held, an injured juvenile is not.
{
  const ap = async (body) => (await mcp("post_create", { text: "🚗 Vehicle Crash · Q\n\n" + body, auto_post_minutes: 10 }));
  for (const ok of ["One juvenile male has a leg injury.", "A juvenile female was transported.", "Two juveniles were in the vehicle."]) {
    const r = await ap(ok);
    if (r.state !== "scheduled") throw new Error("injured juvenile held: " + ok + " " + JSON.stringify(r));
  }
  for (const bad of ["A juvenile suspect fled the scene.", "Police arrested a juvenile driver.", "The juvenile was taken into custody.", "Two juveniles ran from deputies.", "Deputies are chasing the juvenile.", "A runaway was reported."]) {
    const r = await ap(bad);
    if (r.state !== "draft" || !/LOCKED/.test(r.held || "")) throw new Error("juvenile suspect not held: " + bad + " " + JSON.stringify(r));
  }
  console.log("juvenile hold ok");
}

// Auto-posts with a link or web address are held as drafts; ordinary wording (St., Rt., a.m., Dr.) is not.
{
  const ap = async (body) => (await mcp("post_create", { text: "🚗 Vehicle Crash · Q\n\n" + body, auto_post_minutes: 10 }));
  for (const ok of ["Crews responded to Main St. near Rt. 23 at 7 a.m.", "Dr. Smith Road is closed.", "The crash was at mile 3.5 on US 23."]) {
    const r = await ap(ok);
    if (r.state !== "scheduled") throw new Error("plain text held as a link: " + ok + " " + JSON.stringify(r));
  }
  for (const bad of ["Details at https://example.org/x", "See www.example.net for more.", "Donate at example.com today.", "Visit bit.ly/abc"]) {
    const r = await ap(bad);
    if (r.state !== "draft" || !/link/.test(r.held || "")) throw new Error("link not held: " + bad + " " + JSON.stringify(r));
  }
  console.log("link hold ok");
}

// Accidental shootings are always drafts.
{
  for (const bad of ["🚓 Accidental Shooting · Q\n\nA juvenile male was reported with a gunshot wound.", "🚓 Shooting · Q\n\nEMS responded to an accidental discharge.", "🚓 Shooting · Q\n\nA man was hurt in a hunting accident."]) {
    const r = await mcp("post_create", { text: bad, auto_post_minutes: 10 });
    if (r.state !== "draft" || !/accidental/.test(r.held || "")) throw new Error("accidental shooting not held: " + bad + " " + JSON.stringify(r));
  }
  const ok = await mcp("post_create", { text: "🚓 Shooting · Q\n\nOne adult male has a gunshot wound.\n\nUPDATE 8:07 PM: The scene is secure, and one person is in custody.", auto_post_minutes: 10 });
  if (ok.state !== "scheduled") throw new Error("plain shooting held: " + JSON.stringify(ok));
  console.log("accidental hold ok");
}

// Shots Fired and Shooting posts auto-post only once resolved (custody, detained, scene secure in the newest line),
// at once (1 minute), and never with relationship, domestic, child or self-harm wording (owner 2026-12-13).
{
  const head = "🚓 Shots Fired · 800 block of Test Road · Q\n\nThe sheriff's office responded to a report of an armed male at a residence. Shots were reportedly fired.";
  const foot = "\n\nInformation is from live scanner transcriptions and may not be complete or accurate.";
  for (const bad of [head, head + "\n\nUPDATE 8:00 PM: Deputies are on scene.",
    head + "\n\nUPDATE 8:00 PM: One male is possibly in custody.",
    head + "\n\nUPDATE 8:00 PM: One person is in custody.\n\nUPDATE 8:10 PM: A second suspect fled on foot, and deputies issued a BOLO.",
    head + "\n\nUPDATE 8:00 PM: The scene is secure, and the shooter is still at large."]) {
    const r = await mcp("post_create", { text: bad + foot, auto_post_minutes: 10 });
    if (r.state !== "draft" || !/not resolved/.test(r.held || "")) throw new Error("unresolved shots fired not held: " + bad + " " + JSON.stringify(r));
  }
  for (const bad of [head.replace("an armed male", "an armed male and his girlfriend") + "\n\nUPDATE 8:07 PM: One person is in custody.",
    "🚓 Shots Fired · Q\n\nDeputies responded to a domestic with shots fired.\n\nUPDATE 8:07 PM: The scene is secure.",
    "🚓 Shooting · Q\n\nOne juvenile male has a gunshot wound.\n\nUPDATE 8:07 PM: One person is in custody."]) {
    const r = await mcp("post_create", { text: bad + foot, auto_post_minutes: 10 });
    if (r.state !== "draft" || !/relationship/.test(r.held || "")) throw new Error("private shots fired not held: " + bad + " " + JSON.stringify(r));
  }
  for (const good of [head + "\n\nUPDATE 8:07 PM: The scene is secure, and one person is in custody.",
    head + "\n\nUPDATE 8:07 PM: One male was detained.", head + "\n\nUPDATE 8:07 PM: The suspect was arrested."]) {
    const r = await mcp("post_create", { text: good + foot, auto_post_minutes: 10 });
    if (r.state !== "scheduled") throw new Error("resolved shots fired held: " + good + " " + JSON.stringify(r));
    const mins = (await mcp("post_list", {})).posts.find((p) => p.id === r.id);
    if (!mins || !mins.auto_post_at) throw new Error("no auto_post_at: " + JSON.stringify(r));
  }
  console.log("gunfire resolution gate ok");
}

// Live-post limits over several bot edits: a phone notice for each, at most LIVE_EDIT_MAX_PER_HOUR an hour,
// and a cap on how far the bot's edits together move the post from the text a person approved.
{
  const foot = "\n\nInformation is from live scanner transcriptions and may not be complete or accurate.";
  const t0 = "🔥 Structure Fire · 100 block of Test Street · Ashland, Boyd County, KY · Dec 5, 2026, 1:00 PM\n\nAshland FD is responding." + foot;
  const c = await mcp("post_create", { text: t0, hold: "not_confirmed", image: { e: "🔥", l1: "STRUCTURE FIRE", l3: "Ashland, Boyd Co, KY", mode: "block", q: "100 Test Street, Ashland, KY" } });
  const pv = (await rv("post?id=" + c.id))[1];
  const pub = await rv("publish", { id: c.id, version: pv.version, text: pv.text });
  if (pub[0] !== 200) throw new Error("publish failed " + JSON.stringify(pub));
  const pushes = []; const realFetch = globalThis.fetch;
  globalThis.fetch = async (u, init = {}) => { if (String(u).includes("pushover")) { pushes.push(new URLSearchParams(init.body).get("title")); return new Response("{}"); } return realFetch(u, init); };
  env.PUSHOVER_TOKEN = "pt"; env.PUSHOVER_USER = "pu";
  const edit = async (line) => { const cur = (await mcp("post_list", {})).posts.find((x) => x.id === c.id); return mcp("post_update", { id: c.id, version: cur.version, text: cur.text.replace(foot, `\n\n${line}` + foot) }); };
  for (let i = 1; i <= 3; i++) { const r = await edit(`UPDATE 1:0${i} PM: Update number ${i}.`); if (typeof r === "string") throw new Error("edit " + i + " refused: " + r); }
  if (pushes.filter((x) => /Live post · New update/.test(x)).length !== 3) throw new Error("expected 3 live-edit pushes, got " + JSON.stringify(pushes));
  const r4 = await edit("UPDATE 1:04 PM: Update number 4.");
  if (typeof r4 !== "string" || !/edited 3 times by the bot in the last hour/.test(r4)) throw new Error("4th edit within the hour not refused: " + JSON.stringify(r4));
  // drift: with the hourly limit raised, small edits still stop once they add up past LIVE_EDIT_TOTAL_ADD
  env.LIVE_EDIT_MAX_PER_HOUR = "50"; env.LIVE_EDIT_TOTAL_ADD = "300";
  let refused = null;
  for (let i = 5; i <= 12 && !refused; i++) { const r = await edit(`UPDATE 1:${10 + i} PM: Another small detail about the scene, number ${i}.`); if (typeof r === "string") refused = r; }
  if (!refused || !/since a person last approved it/.test(refused)) throw new Error("drift cap not enforced: " + refused);
  // an owner edit resets the baseline
  const cur = (await rv("post?id=" + c.id))[1];
  const os = await rv("save", { id: c.id, version: cur.version, text: cur.text.replace("Ashland FD is responding.", "Ashland FD responded.") });
  if (os[0] !== 200) throw new Error("owner save failed " + JSON.stringify(os));
  const after = await edit("UPDATE 2:00 PM: The fire is out.");
  if (typeof after === "string") throw new Error("edit after owner approval refused: " + after);
  delete env.LIVE_EDIT_MAX_PER_HOUR; delete env.LIVE_EDIT_TOTAL_ADD; delete env.PUSHOVER_TOKEN; delete env.PUSHOVER_USER;
  globalThis.fetch = realFetch;
  console.log("live edit limits ok");
}

// Notices say what changed; the timeout's past-tense switch pushes nothing; a live post quiet for
// LIVE_TIMEOUT_HOURS is never timed out; edits go to DISCORD_WEBHOOK_UPDATES when set.
{
  const foot = "\n\nInformation is from live scanner transcriptions and may not be complete or accurate.";
  const mk = async (place) => {
    const c = await mcp("post_create", { text: `🚗 Vehicle Crash · ${place} · Ashland, Boyd County, KY · Dec 5, 2026, 1:00 PM\n\nAshland FD is responding to a crash.` + foot, hold: "not_confirmed" });
    const pv = (await rv("post?id=" + c.id))[1];
    if ((await rv("publish", { id: c.id, version: pv.version, text: pv.text }))[0] !== 200) throw new Error("publish failed");
    return c.id;
  };
  const sent = []; const realFetch = globalThis.fetch;
  globalThis.fetch = async (u, init = {}) => {
    if (String(u).includes("pushover")) { sent.push(["push", new URLSearchParams(init.body).get("title")]); return new Response("{}"); }
    if (String(u).includes("discord.com")) { const b = JSON.parse(init.body); sent.push(["discord:" + String(u).split("/")[5], b.embeds?.[0]?.title || b.content, b.embeds?.[0]?.description]); return new Response(null, { status: 204 }); }
    return realFetch(u, init);
  };
  env.PUSHOVER_TOKEN = "pt"; env.PUSHOVER_USER = "pu"; env.DISCORD_WEBHOOK_DRAFTS = "https://discord.com/api/webhooks/7/d"; env.DISCORD_WEBHOOK_UPDATES = "https://discord.com/api/webhooks/8/u";
  const cur = async (id) => (await mcp("post_list", {})).posts.find((x) => x.id === id);
  const upd = async (id, f) => { const c = await cur(id); return mcp("post_update", { id, version: c.version, text: f(c.text) }); };
  const a = await mk("100 block of First Street");
  sent.length = 0;
  let r = await upd(a, (t) => t.replace(foot, "\n\nUPDATE 1:20 PM: One person was taken to the hospital." + foot));
  if (typeof r === "string") throw new Error(r);
  const u1 = sent.find((x) => x[0] === "discord:8");
  if (!u1 || !/🔄 Live post · New update/.test(u1[1]) || !/taken to the hospital/.test(u1[2]) || sent.some((x) => x[0] === "discord:7")) throw new Error("update notice " + JSON.stringify(sent));
  if (!sent.some((x) => x[0] === "push")) throw new Error("live update should push");
  sent.length = 0;
  r = await upd(a, (t) => t.replace("is responding to", "responded to"));
  if (typeof r === "string") throw new Error("fresh timeout refused: " + r);
  const u2 = sent.find((x) => x[0] === "discord:8");
  if (!u2 || !/🕒 Live post · Closed \(timed out\)/.test(u2[1]) || !/responded to a crash/.test(u2[2])) throw new Error("timeout notice " + JSON.stringify(sent));
  if (sent.some((x) => x[0] === "push")) throw new Error("timeout close should not push");
  // quiet 4 hours: the timeout is refused, a real end still goes through
  const b = await mk("200 block of Second Street");
  sq.prepare("UPDATE posts SET updated_at = ? WHERE id = ?").run(Date.now() - 4 * 3600000, b);
  r = await upd(b, (t) => t.replace("is responding to", "responded to"));
  if (typeof r !== "string" || !/quiet more than 3 hours/.test(r)) throw new Error("old live timeout not refused: " + JSON.stringify(r));
  r = await upd(b, (t) => t.replace("is responding to", "responded to").replace(foot, "\n\nUPDATE 5:00 PM: Ashland FD has cleared the scene." + foot));
  if (typeof r === "string") throw new Error("real end refused: " + r);
  // A live post's image can be redrawn: saved for the review page (Facebook keeps its photo); an
  // image-only change leaves the Facebook text alone and sends an "Image redrawn" notice.
  env.LIVE_EDIT_MAX_PER_HOUR = "20";
  let c = await cur(b);
  r = await mcp("post_update", { id: b, version: c.version, text: c.text.replace("Ashland, Boyd", "Catlettsburg, Boyd"), image: { l3: "Catlettsburg, Boyd Co, KY", lat: "38.40480", lon: "-82.60100" } });
  if (typeof r === "string") throw new Error("live image update refused: " + r);
  c = await cur(b);
  if (c.image.l3 !== "Catlettsburg, Boyd Co, KY" || c.image.lat !== "38.40480" || !/Catlettsburg/.test(c.text) || !/not swapped/.test(r.image)) throw new Error("live image not saved " + JSON.stringify([c.image, r]));
  sent.length = 0;
  r = await mcp("post_update", { id: b, version: c.version, text: c.text, image: { l2: "Second Street" } });
  if (typeof r === "string" || (await cur(b)).image.l2 !== "Second Street" || sent.filter((x) => x[0] === "discord:8").length !== 1 || !/🖼️ Live post · Image redrawn/.test(sent.find((x) => x[0] === "discord:8")[1])) throw new Error("image-only live update " + JSON.stringify([r, sent]));
  // Image text gets the same content checks as post text.
  c = await cur(b);
  r = await mcp("post_update", { id: b, version: c.version, text: c.text, image: { l2: "Call 606-555-0142" } });
  if (typeof r !== "string" || !/phone number/.test(r)) throw new Error("phone number in live image text not refused " + JSON.stringify(r));
  // and the hourly limit counts image swaps
  env.LIVE_EDIT_MAX_PER_HOUR = "1";
  c = await cur(b);
  r = await mcp("post_update", { id: b, version: c.version, text: c.text, image: { l2: "2nd Street" } });
  if (typeof r !== "string" || !/already edited/.test(r)) throw new Error("hourly limit not applied to image swaps " + JSON.stringify(r));
  env.LIVE_EDIT_MAX_PER_HOUR = "20";
  // Published with a map (attached photo): a redrawn image is swapped on Facebook and checked.
  env.IMAGE_BASE = "https://img.example/map.png";
  const cr = await mcp("post_create", { text: `🚗 Vehicle Crash · 300 block of Third Street · Ashland, Boyd County, KY · Dec 5, 2026, 2:00 PM\n\nAshland FD is responding to a crash.` + foot, hold: "not_confirmed", image: { e: "🚗", l1: "VEHICLE CRASH", l2: "Third Street", l3: "Ashland, Boyd Co, KY", mode: "pin", lat: "38.47840", lon: "-82.63794" } });
  const pv = (await rv("post?id=" + cr.id))[1];
  if ((await rv("publish", { id: cr.id, version: pv.version, text: pv.text }))[0] !== 200) throw new Error("publish with map failed");
  const fbId = sq.prepare("SELECT fb_id FROM posts WHERE id = ?").get(cr.id).fb_id;
  if (!/^A_/.test(fbId) || !fbMedia[fbId]) throw new Error("not posted as an attached photo: " + fbId);
  const first = fbMedia[fbId];
  c = await cur(cr.id);
  r = await mcp("post_update", { id: cr.id, version: c.version, text: c.text.replace("Ashland, Boyd", "Catlettsburg, Boyd"), image: { l3: "Catlettsburg, Boyd Co, KY" } });
  if (typeof r === "string" || !/image swapped on Facebook/.test(r.image) || fbMedia[fbId] === first) throw new Error("swap " + JSON.stringify([r, fbMedia[fbId], first]));
  // Facebook accepts the call but keeps the old photo: reported, not claimed as swapped.
  fbNoSwap = true;
  c = await cur(cr.id);
  r = await mcp("post_update", { id: cr.id, version: c.version, text: c.text, image: { l2: "Third St" } });
  if (typeof r === "string" || !/did not show the new photo/.test(r.image)) throw new Error("unverified swap " + JSON.stringify(r));
  fbNoSwap = false;
  // Review page: the save answer says whether it was swapped.
  c = await cur(cr.id);
  const sv = await rv("save", { id: cr.id, version: c.version, text: c.text, image: { ...c.image, l2: "Third Street" }, image_set: true });
  if (sv[0] !== 200 || !/image swapped on Facebook/.test(sv[1].image)) throw new Error("review swap " + JSON.stringify(sv));
  delete env.IMAGE_BASE; delete env.LIVE_EDIT_MAX_PER_HOUR;
  delete env.PUSHOVER_TOKEN; delete env.PUSHOVER_USER; delete env.DISCORD_WEBHOOK_DRAFTS; delete env.DISCORD_WEBHOOK_UPDATES;
  globalThis.fetch = realFetch;
  console.log("update notices ok");
}

// Image text passes the auto-post content gate; writes never overwrite each other; the cron publishes
// only the version its gate checked.
{
  const r = await mcp("post_create", { text: "🚗 Vehicle Crash · Q\n\nAshland FD is responding.", auto_post_minutes: 10, image: { e: "🚗", l1: "VEHICLE CRASH", l2: "visit example.com", l3: "Q", mode: "pin", lat: "38.4", lon: "-82.6" } });
  if (r.state !== "draft" || !/map image text/.test(r.held || "")) throw new Error("image text not gated: " + JSON.stringify(r));
  // a scheduled post edited after the cron read it: the stale publish is refused, nothing goes out unchecked
  const s1 = await mcp("post_create", { text: "🚗 Vehicle Crash · R\n\nAshland FD is responding.", auto_post_minutes: 10 });
  if (s1.state !== "scheduled") throw new Error("not scheduled " + JSON.stringify(s1));
  const v1 = sq.prepare("SELECT version FROM posts WHERE id = ?").get(s1.id).version;
  sq.prepare("UPDATE posts SET version = version + 1, text = text || '\nUPDATE: x' WHERE id = ?").run(s1.id); // the bot's edit lands
  // a write based on the old version is refused instead of overwriting
  const pl = (await mcp("post_list", {})).posts.find((x) => x.id === s1.id);
  const stale = await mcp("post_update", { id: s1.id, version: v1, text: "🚗 Vehicle Crash · R\n\nstale" });
  if (typeof stale !== "string" || !/changed since you read it/.test(stale)) throw new Error("stale write accepted " + JSON.stringify(stale));
  if (!/UPDATE: x/.test(sq.prepare("SELECT text FROM posts WHERE id = ?").get(s1.id).text) || pl.version !== v1 + 1) throw new Error("edit lost");
  console.log("races ok");
}

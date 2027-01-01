// Several Facebook Pages (FB_PAGES): routing by county, full copies on every matching Page, live updates to every
// copy, a copy edited on Facebook left alone for the bot, failed copies retried by the cron.
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
const W = (await import("./worker.mjs")).default;
const sq = new DatabaseSync(":memory:");
function stmt(sql, args = []) { return { bind: (...a) => stmt(sql, a), _sql: sql, _args: args,
  async first() { const s = sq.prepare(sql); return (/RETURNING|^\s*SELECT/i.test(sql) ? s.get(...args) : (s.run(...args), null)) ?? null; },
  async all() { return { results: sq.prepare(sql).all(...args) }; }, async run() { sq.prepare(sql).run(...args); return {}; } }; }
const DB = { prepare: (sql) => stmt(sql), async batch(list) { for (const s of list) sq.prepare(s._sql).run(...s._args); return []; } };
const kv = new Map();
const SEEN = { async get(k) { return kv.get(k) ?? null; }, async put(k, v) { kv.set(k, String(v)); }, async delete(k) { kv.delete(k); }, async list() { return { keys: [] }; } };

// Fake Graph API: each Page has its own token; a post id carries its Page ("MAINPAGE_1", "SEOHPAGE_2").
const TOKENS = { MAINPAGE: "tok-main", SEOHPAGE: "tok-seoh" };
let fbText = {}, fbLog = [], n = 0, failSeoh = false, failStatus = 400;
globalThis.fetch = async (u, init = {}) => {
  u = String(u);
  if (u.startsWith("https://graph.facebook.com/")) {
    const path = u.split("/").slice(4).join("/").split("?")[0];
    const params = new URLSearchParams(init.body || u.split("?")[1] || "");
    const tok = params.get("access_token");
    const page = path.split(/[/_]/)[0];
    fbLog.push(`${init.method || "GET"} ${path} ${tok}`);
    if (TOKENS[page] && TOKENS[page] !== tok) return new Response(JSON.stringify({ error: { message: "wrong token for " + page, code: 200 } }), { status: 400 });
    if (path.endsWith("/photos") || path.endsWith("/feed")) {
      if (page === "SEOHPAGE" && failSeoh) return new Response(JSON.stringify({ error: { message: "temporary", code: 2 } }), { status: failStatus });
      const id = `${page}_${++n}`; fbText[id] = params.get("message"); return new Response(JSON.stringify({ id }));
    }
    if ((init.method || "GET") === "GET") {
      const f = params.get("fields");
      return new Response(JSON.stringify(f === "message" ? { message: fbText[path] } : f === "name" ? { name: page } : { permalink_url: "https://fb/" + path }));
    }
    fbText[path] = params.get("message"); return new Response(JSON.stringify({ success: true }));
  }
  return new Response("{}", { status: 200 });
};
const env = { DB, SEEN, AUTO_POST: "on", MCP_SECRET: "s", DUPLICATE_POST_MINUTES: "0", REVIEW_TOKEN: "rt", TLR_SECRET: "t", POLL: "off",
  FB_PAGE_ID: "MAINPAGE", FB_PAGE_TOKEN: "tok-main", FB_PAGE_TITLE: "Tri-State",
  FB_PAGE_COUNTIES: "Boyd County, KY; Scioto County, OH; Lawrence County, OH",
  FB_PAGES: "seoh", FB_PAGE_ID_SEOH: "SEOHPAGE", FB_PAGE_TOKEN_SEOH: "tok-seoh", FB_PAGE_TITLE_SEOH: "Southeast Ohio",
  FB_PAGE_COUNTIES_SEOH: "Scioto County, OH; Lawrence County, OH; Gallia County, OH" };
const mcp = async (name, args) => { const r = await W.fetch(new Request("https://x/mcp", { method: "POST", headers: { Authorization: "Bearer s" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), env, {}); const j = await r.json(); const t = j.result.content[0].text; return j.result.isError ? "ERR " + t : JSON.parse(t); };
const rv = async (path, body) => { const r = await W.fetch(new Request("https://x/review/api/" + path, { method: body ? "POST" : "GET", headers: { Cookie: "scribe_review=rt", "X-Scribe": "1", "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), env, {}); return [r.status, await r.json()]; };
const cron = () => new Promise((res) => { const p = []; W.scheduled({}, env, { waitUntil: (x) => p.push(x) }); Promise.all(p).then(res); });
const FOOT = "\n\nInformation is from live scanner transcriptions and may not be complete or accurate.";
const post = (place) => `🔥 Structure Fire · 100 block of Main Street · ${place} · Dec 5, 2026, 2:00 AM\n\nThe fire department is responding.` + FOOT;
const pagesOf = (id) => sq.prepare("SELECT page, fb_id, error FROM post_pages WHERE post_id = ? ORDER BY page").all(id);

// Routing, shown on drafts.
const ids = {};
for (const [k, place] of [["boyd", "Ashland, Boyd County, KY"], ["scioto", "Portsmouth, Scioto County, OH"], ["gallia", "Gallipolis, Gallia County, OH"], ["other", "Charleston, Kanawha County, WV"]]) ids[k] = (await mcp("post_create", { text: post(place), hold: "not_confirmed" })).id;
const list = (await rv("list"))[1];
const dest = Object.fromEntries(list.draft.map((p) => [p.id, p.pages.map((x) => x.page).join("+")]));
console.log("routing:", dest);
assert.equal(dest[ids.boyd], "Tri-State");
assert.equal(dest[ids.scioto], "Tri-State+Southeast Ohio");
assert.equal(dest[ids.gallia], "Southeast Ohio");
assert.equal(dest[ids.other], "Tri-State"); // no Page lists it: the main Page

// Publish: each copy on its own Page with its own token.
const pub = async (id) => { const p = (await rv("post?id=" + id))[1]; return rv("publish", { id, version: p.version, text: p.text }); };
for (const k of ["boyd", "scioto", "gallia"]) assert.equal((await pub(ids[k]))[0], 200, k);
const fbOf = (id) => sq.prepare("SELECT fb_id FROM posts WHERE id = ?").get(id).fb_id;
console.log("published:", fbOf(ids.boyd), fbOf(ids.scioto), fbOf(ids.gallia), pagesOf(ids.scioto));
assert.match(fbOf(ids.boyd), /^MAINPAGE_/);
assert.match(fbOf(ids.gallia), /^SEOHPAGE_/);
assert.deepEqual(pagesOf(ids.scioto).map((r) => r.page), ["SEOH", "main"]);
assert.ok(pagesOf(ids.scioto).every((r) => r.fb_id && !r.error));
assert.ok(!fbLog.some((l) => / wrong/.test(l)));

// Live update by the bot reaches both copies.
const upd = async (id, add) => { const p = (await mcp("post_list", {})).posts.find((x) => x.id === id); return mcp("post_update", { id, version: p.version, text: p.text.replace(FOOT, `\n\nUPDATE 2:10 AM: ${add}` + FOOT) }); };
console.log("update both:", await upd(ids.scioto, "Fire is under control."));
const [mainCopy, seohCopy] = ["main", "SEOH"].map((k) => sq.prepare("SELECT fb_id FROM post_pages WHERE post_id = ? AND page = ?").get(ids.scioto, k).fb_id);
assert.ok(fbText[mainCopy].includes("under control") && fbText[seohCopy].includes("under control"));
// Gallia (only on the extra Page) updates with that Page's token.
await upd(ids.gallia, "Crews are clearing.");
assert.ok(fbText[fbOf(ids.gallia)].includes("clearing"));

// The owner edits the SE Ohio copy on Facebook: the bot's next update skips it, the main copy still updates.
fbText[seohCopy] = fbText[seohCopy] + "\n(owner note on this Page)";
const r2 = await upd(ids.scioto, "Units are clearing.");
console.log("update after FB edit of copy:", r2, pagesOf(ids.scioto));
assert.ok(fbText[mainCopy].includes("Units are clearing") && !fbText[seohCopy].includes("Units are clearing"));
assert.ok(fbText[seohCopy].includes("owner note"));
assert.match(pagesOf(ids.scioto).find((r) => r.page === "SEOH").error, /edited on Facebook/);

// A copy that fails is retried by the cron; the publish itself succeeds.
failSeoh = true;
const id5 = (await mcp("post_create", { text: post("Ironton, Lawrence County, OH"), hold: "not_confirmed" })).id;
const res5 = await pub(id5);
assert.equal(res5[0], 200);
console.log("failed copy:", pagesOf(id5));
assert.ok(!pagesOf(id5).find((r) => r.page === "SEOH").fb_id);
failSeoh = false;
sq.prepare("UPDATE post_pages SET updated_at = 0 WHERE post_id = ?").run(id5);
await cron();
console.log("after retry:", pagesOf(id5));
assert.ok(pagesOf(id5).every((r) => r.fb_id && !r.error));
const live = (await rv("post?id=" + id5))[1];
assert.equal(live.pages.length, 2);
assert.ok(live.pages.every((x) => x.url));

// A copy whose failure is unsure (a 5xx: Facebook may have posted it) is never retried, so it can't post twice.
failSeoh = true; failStatus = 500;
const idU = (await mcp("post_create", { text: post("Ironton, Lawrence County, OH"), hold: "not_confirmed" })).id;
assert.equal((await pub(idU))[0], 200);
failSeoh = false;
sq.prepare("UPDATE post_pages SET updated_at = 0 WHERE post_id = ?").run(idU);
await cron();
const s6 = pagesOf(idU).find((r) => r.page === "SEOH");
assert.ok(!s6.fb_id && /check the Page/.test(s6.error), "unsure copy not retried: " + JSON.stringify(s6));
failStatus = 400;

// STORM ROUNDUPS go by the county lines above the bullets too, so a region name in the first line loses no Page.
const storm = (area, ...counties) => `⚠️ Storm Damage Calls · Multiple locations · ${area} · Dec 23, 2026, 1:30 PM\n\nCrews are responding to trees down, some near Gallia County, OH.\n\n${counties.map((c) => `${c}\n• Main Street: tree down (1:10 PM)`).join("\n\n")}` + FOOT;
const goes = async (text) => { const { id } = await mcp("post_create", { text }); return [id, (await rv("post?id=" + id))[1].pages.map((x) => x.page).join("+")]; };
assert.equal((await goes(storm("Example Area", "Boyd County, KY", "Greenup County, KY", "Carter County, KY", "Gallia County, OH")))[1], "Tri-State+Southeast Ohio");
assert.equal((await goes(storm("Example Area", "Boyd County, KY")))[1], "Tri-State"); // a county in a sentence doesn't count
assert.equal((await goes(storm("Gallia County, OH", "Gallia County, OH")))[1], "Southeast Ohio");

// POST TO ANOTHER PAGE: a live post is put on a Page it isn't on; later updates reach it; it can't go there twice.
const idP = ids.boyd, open = async (id) => (await rv("post?id=" + id))[1];
let o = await open(idP);
assert.deepEqual(o.other_pages, [{ key: "SEOH", title: "Southeast Ohio" }]);
assert.equal((await rv("topage", { id: idP, version: o.version - 1, page: "SEOH" }))[0], 409); // stale screen
failSeoh = true;
const bad = await rv("topage", { id: idP, version: o.version, page: "SEOH" });
assert.equal(bad[0], 409); assert.match(bad[1].error, /Not posted on Southeast Ohio/);
failSeoh = false;
sq.prepare("UPDATE post_pages SET updated_at = 0 WHERE post_id = ? AND page = 'SEOH'").run(idP);
await cron();
assert.ok(!pagesOf(idP).find((r) => r.page === "SEOH").fb_id, "the cron leaves a hand-posted copy to the owner");
const sent = () => fbLog.filter((l) => /^POST SEOHPAGE\/(feed|photos)/.test(l)).length, before = sent();
const two = await Promise.all([rv("topage", { id: idP, version: o.version, page: "SEOH" }), rv("topage", { id: idP, version: o.version, page: "SEOH" })]);
assert.deepEqual(two.map((r) => r[0]).sort(), [200, 409]); assert.equal(sent(), before + 1);
o = await open(idP);
assert.deepEqual(o.other_pages, []); assert.equal(o.pages.length, 2); assert.ok(o.pages.every((x) => x.url && !x.error));
await upd(idP, "Fire is out.");
assert.ok(pagesOf(idP).every((r) => fbText[r.fb_id].includes("Fire is out")));
const dr = await mcp("post_create", { text: post("Ashland, Boyd County, KY"), hold: "not_confirmed" });
assert.deepEqual((await open(dr.id)).other_pages, []); // drafts have no button
assert.equal((await rv("topage", { id: dr.id, version: 1, page: "SEOH" }))[0], 400);

// SHARE TO THE MAIN PAGE: a link post to the other Page's copy, once, never next to a full copy; its text is only the Follow line.
const g = ids.gallia, share = async (id) => rv("sharemain", { id, version: (await open(id)).version });
for (const id of [ids.other, ids.scioto, ids.boyd]) { // a draft, and two the main Page has in full
  assert.equal((await open(id)).share_from, null); assert.equal((await share(id))[0], 409);
}
let gp = await open(g);
assert.equal(gp.share_from, "Southeast Ohio"); assert.equal(gp.share, null); assert.ok(gp.other_pages.some((x) => x.key === "main"));
assert.equal((await rv("sharemain", { id: g, version: gp.version - 1 }))[0], 409); // stale screen
const realFetch = globalThis.fetch; let links = [], failWith = 400;
globalThis.fetch = async (u, init = {}) => {
  const prm = new URLSearchParams(init.body || "");
  if (String(u).endsWith("/MAINPAGE/feed") && prm.get("link")) {
    if (failWith) return new Response(JSON.stringify({ error: { message: "temporary", code: 2 } }), { status: failWith });
    links.push(Object.fromEntries(prm));
  }
  return realFetch(u, init);
};
assert.match((await share(g))[1].error, /Not shared on Tri-State: Facebook 400/);
failWith = 500; assert.match((await share(g))[1].error, /may already be on Facebook/);
assert.ok((await open(g)).share.error); assert.equal((await open(g)).share.posted, false);
failWith = 0;
const taps = await Promise.all([rv("sharemain", { id: g, version: gp.version }), rv("sharemain", { id: g, version: gp.version })]);
assert.deepEqual(taps.map((r) => r[0]).sort(), [200, 409]); assert.equal(links.length, 1);
assert.equal(links[0].access_token, "tok-main"); assert.equal(links[0].link, "https://fb/" + fbOf(g)); assert.equal(links[0].published, undefined);
assert.equal(links[0].message, "Follow Southeast Ohio for more incident reports.");
gp = await open(g);
assert.ok(gp.share.posted && gp.share.url && !gp.share.error); assert.ok(!gp.other_pages.some((x) => x.key === "main"));
assert.equal((await share(g))[0], 409);
const shFb = sq.prepare("SELECT fb_id FROM post_shares WHERE post_id = ?").get(g).fb_id;
{ // an edit reaches the original, which the share frames; the share's own text stays
  const p = await open(g), was = fbText[shFb];
  assert.equal((await rv("save", { id: g, version: p.version, text: p.text.replace("🔥 Structure Fire", "🔥 Working Structure Fire") }))[0], 200);
  assert.match(fbText[fbOf(g)], /^🔥 Working/); assert.equal(fbText[shFb], was); assert.ok(!(await open(g)).share.error);
}

// REMOVE THE SHARE: deleted on Facebook, never shared again by itself, but the button may.
assert.equal((await rv("shareremove", { id: g }))[0], 200); assert.ok(fbLog.includes(`POST ${shFb} tok-main`));
assert.equal((await open(g)).share.posted, false); assert.equal((await open(g)).share_from, "Southeast Ohio");
assert.equal((await rv("shareremove", { id: g }))[0], 409);

// AUTOMATIC SHARES: off by default; auto-posts only; the type decides; each once; capped; never a full copy's double.
const mk = async (head, body = "Crews are responding.", place = "Gallipolis, Gallia County, OH", by = "worker") => {
  const { id } = await mcp("post_create", { text: `${head} · 100 block of Main Street · ${place} · Dec 5, 2026, 2:00 AM\n\n${body}` + FOOT, hold: "not_confirmed" });
  assert.equal((await pub(id))[0], 200);
  sq.prepare("UPDATE posts SET published_by = ? WHERE id = ?").run(by, id);
  return id;
};
const shared = (id) => sq.prepare("SELECT fb_id FROM post_shares WHERE post_id = ?").get(id)?.fb_id || null;
const yes = [await mk("🔥 Working Structure Fire"), await mk("🚗 Vehicle Crash with Entrapment"), await mk("🚗 Pedestrian Struck", "Crews are responding.\n\nUPDATE 2:10 AM: Crews requested a medical helicopter.")];
const no = [await mk("🔥 Possible Structure Fire"), await mk("🚗 Vehicle Crash, Possible Entrapment"), await mk("🚗 Vehicle Crash with Injuries"), await mk("⚠️ Landing Zone", "A medical helicopter is landing."),
  await mk("🔥 Working Structure Fire", undefined, undefined, "owner"), await mk("🔥 Working Structure Fire", undefined, "Portsmouth, Scioto County, OH"), await mk("🔥 Working Structure Fire", undefined, "Ashland, Boyd County, KY"),
  await mk("🔥 Working Structure Fire", "The coroner is responding.")];
await cron(); assert.ok(yes.every((id) => !shared(id)), "off by default");
env.MAIN_SHARE = "auto"; env.MAIN_SHARE_MAX_PER_DAY = "2";
await cron(); assert.equal(yes.filter(shared).length, 2, "daily cap");
env.MAIN_SHARE_MAX_PER_DAY = "50"; env.MAIN_SHARE_TAG = "on"; env.FB_PAGE_AREA_SEOH = "southeast Ohio";
await cron(); assert.ok(yes.every(shared)); assert.ok(no.every((id) => !shared(id)), "shared: " + no.filter(shared));
assert.equal(links.at(-1).message, "Follow Southeast Ohio for more incident reports from across southeast Ohio.", "no tag before the test has worked");
let count = links.length; await cron(); assert.equal(links.length, count, "each once");
await upd(no[1], "Crews confirm one person is trapped."); // a call that turns serious later is shared then
{ const p = await open(no[1]); await rv("save", { id: no[1], version: p.version, text: p.text.replace("Crash, Possible", "Crash with") }); }
await cron(); assert.ok(shared(no[1]));
{ // a helicopter line added to a live crash post shares it then; an added label (MAIN_SHARE_TYPES) needs none
  const inj = await mk("🚗 Vehicle Crash with Injuries", "The driver had a head injury."), plain = await mk("🚗 Vehicle Crash", "Two people have unknown injuries.");
  await cron(); assert.equal(shared(inj), null);
  await upd(inj, "Crews requested a medical helicopter, and Air Evac is responding."); await cron(); assert.ok(shared(inj), "helicopter requested later");
  const inj2 = await mk("🚗 Vehicle Crash with Injuries"); await cron(); assert.equal(shared(inj2), null);
  env.MAIN_SHARE_TYPES = "Working Structure Fire; Vehicle Crash with Injuries; helicopter"; await cron();
  assert.ok(shared(inj2)); assert.equal(shared(plain), null);
  const fire = await mk("🔥 Possible Structure Fire"), brush = await mk("🔥 Brush Fire"), none = await mk("🚗 Vehicle Crash, No Injuries"), ped = await mk("🚗 Pedestrian Struck");
  env.MAIN_SHARE_TYPES = "Possible Structure Fire; any crash"; await cron();
  assert.ok([plain, fire, none, ped].every(shared)); assert.equal(shared(brush), null); delete env.MAIN_SHARE_TYPES;
}
await rv("shareremove", { id: yes[0] }); count = links.length; await cron(); assert.equal(links.length, count, "a removed share stays removed");
failWith = 500; const lost = await mk("🔥 Working Structure Fire"); await cron(); failWith = 0; await cron();
assert.equal(shared(lost), null, "a failed automatic share is left to the owner"); assert.match((await open(lost)).share.error, /may already be on Facebook/);
{ // the report says what was shared and why the rest was not
  const rep = await mcp("post_stats", { main_shares: true }); const of = (id) => rep.posts.find((x) => x.id === id);
  assert.equal(rep.settings.MAIN_SHARE, "auto"); assert.ok(rep.automatic_last_24h > 3); assert.ok(of(yes[1]).shared && of(yes[1]).auto);
  assert.match(rep.posts.find((x) => /Brush Fire/.test(x.title)).why, /type not in/); assert.match(of(no[4]).why, /not an auto-post/); assert.match(of(no[7]).why, /held: death/);
  assert.equal(of(yes[0]).why, "removed"); assert.match(of(lost).why, /may already be/); assert.equal(of(no[5]), undefined);
}
delete env.MAIN_SHARE; delete env.MAIN_SHARE_MAX_PER_DAY;

// TAG TEST: hidden posts, read back, deleted: the main Page itself, the Page's ID, the ID in its post links.
let tagIds = [], works = [], tagGone = 0;
globalThis.fetch = async (u, init = {}) => {
  const prm = new URLSearchParams(init.body || ""), out = (o) => new Response(JSON.stringify(o));
  if (String(u).endsWith("/MAINPAGE/feed") && /^Tag test/.test(prm.get("message") || "")) { assert.equal(prm.get("published"), "false"); tagIds.push(/@\[(\w+)\]/.exec(prm.get("message"))[1]); return out({ id: "MAINPAGE_T" }); }
  if (String(u).includes("/MAINPAGE_T")) {
    if (prm.get("method") === "delete") { tagGone++; return out({ success: true }); }
    const ok = works.includes(tagIds.at(-1)); return out({ message: ok ? "Tag test: Name" : "Tag test: ", ...(ok ? { message_tags: [{ id: "any" }] } : {}) });
  }
  if (String(u).endsWith("/MAINPAGE/feed") && prm.get("link")) links.push(Object.fromEntries(prm));
  return realFetch(u, init);
};
const tagRun = async () => (await rv("settings/test-tag", { page: "SEOH" }))[1];
const nextShare = async () => { const id = await mk("🔥 Working Structure Fire"); assert.equal((await share(id))[0], 200); return links.at(-1).message; };
sq.prepare("UPDATE post_pages SET fb_url = 'https://www.facebook.com/1221001935/posts/77' WHERE page = 'SEOH'").run();
works = ["MAINPAGE"]; let tt = await tagRun();
assert.ok(tt.ok && !tt.tagged); assert.deepEqual(tagIds, ["MAINPAGE", "SEOHPAGE", "1221001935"]); assert.equal(tagGone, 3);
assert.deepEqual(tt.results.map((x) => x.tagged), [true, false, false]); assert.match(await nextShare(), /^Follow Southeast Ohio for/);
sq.prepare("UPDATE post_pages SET fb_url = 'https://www.facebook.com/1221001935/posts/77' WHERE page = 'SEOH'").run();
works = ["MAINPAGE", "1221001935"]; tt = await tagRun(); assert.ok(tt.tagged); assert.match(await nextShare(), /^Follow @\[1221001935\] for/);
works = ["SEOHPAGE"]; tt = await tagRun(); assert.ok(tt.tagged); assert.match(await nextShare(), /^Follow @\[SEOHPAGE\] for/);
works = []; tt = await tagRun(); assert.ok(!tt.tagged); assert.match(await nextShare(), /^Follow Southeast Ohio for/, "a failed test turns the tag off again");
delete env.MAIN_SHARE_TAG; assert.equal((await rv("settings/test-tag", { page: "main" }))[1].ok, false);
globalThis.fetch = realFetch;

// The setup page checks each extra Page with its own token.
const setup = async (e) => (await W.fetch(new Request("https://x/review/setup", { headers: { Cookie: "scribe_review=rt" } }), e, {})).text();
const html = await setup(env);
assert.ok(html.includes('Facebook answered as &quot;SEOHPAGE&quot;') || html.includes('Facebook answered as "SEOHPAGE"'), "setup row");
assert.ok(/Facebook refused/.test(await setup({ ...env, FB_PAGE_TOKEN_SEOH: "wrong" })), "bad token row");
console.log("setup page: ok");

// One Page only: no post_pages rows, nothing changes for single-Page instances.
const one = { ...env, FB_PAGES: "", FB_PAGE_COUNTIES: "" };
const r1 = await W.fetch(new Request("https://x/mcp", { method: "POST", headers: { Authorization: "Bearer s" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "post_create", arguments: { text: post("Gallipolis, Gallia County, OH"), hold: "not_confirmed" } } }) }), one, {});
const id6 = JSON.parse((await r1.json()).result.content[0].text).id;
const p6 = await (await W.fetch(new Request("https://x/review/api/post?id=" + id6, { headers: { Cookie: "scribe_review=rt", "X-Scribe": "1" } }), one, {})).json();
const r6 = await W.fetch(new Request("https://x/review/api/publish", { method: "POST", headers: { Cookie: "scribe_review=rt", "X-Scribe": "1", "Content-Type": "application/json" }, body: JSON.stringify({ id: id6, version: p6.version, text: p6.text }) }), one, {});
assert.equal(r6.status, 200);
assert.match(fbOf(id6), /^MAINPAGE_/);
assert.equal(pagesOf(id6).length, 0);
assert.equal(p6.pages, null); assert.deepEqual(p6.other_pages, []);
console.log("single page: ok");
console.log("pages: all checks passed");

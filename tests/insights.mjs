// 📊 Post stats: a publish records the image variant and link-comment use; the cron reads Facebook insights,
// skips a metric Facebook rejects, infers the variant of posts published before tracking, and the review page
// and the post_stats tool group the numbers.
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
const W = (await import("./worker.mjs")).default;
const sq = new DatabaseSync(":memory:");
function stmt(sql, args = []) { return { bind: (...a) => stmt(sql, a), _sql: sql, _args: args,
  async first() { const s = sq.prepare(sql); return (/RETURNING|^\s*SELECT/i.test(sql) ? s.get(...args) : (s.run(...args), null)) ?? null; },
  async all() { return { results: sq.prepare(sql).all(...args) }; }, async run() { sq.prepare(sql).run(...args); return {}; } }; }
const DB = { prepare: (s) => stmt(s), async batch(l) { for (const s of l) sq.prepare(s._sql).run(...s._args); return []; } };
const kv = new Map();
const SEEN = { async list() { return { keys: [], list_complete: true }; }, async get(k) { return kv.get(k) ?? null; }, async put(k, v) { kv.set(k, String(v)); }, async delete(k) { kv.delete(k); } };
const env = { DB, SEEN, FB_PAGE_ID: "P", FB_PAGE_TOKEN: "t", TIMEZONE: "America/New_York", REVIEW_TOKEN: "rt", MCP_SECRET: "m",
  IMAGE_BASE: "https://img.example/map.png", IMAGE_KEY: "k", IMAGE_MAP: "off", FB_LINK_COMMENT: "on" };
const calls = [];
globalThis.fetch = async (u, init = {}) => { u = String(u); calls.push(u);
  const ok = (o) => new Response(JSON.stringify(o));
  if (u.includes("/P/photos")) return ok({ id: "PH", post_id: "P_9" });
  if (u.includes("/P/feed")) return ok({ id: "P_9" });
  if (u.includes("/P_9/comments")) return ok({ id: "C1" });
  if (u.includes("/insights")) {
    const m = new URL(u).searchParams.get("metric").split(",");
    if (m.includes("content_monetization_earnings")) return new Response(JSON.stringify({ error: { code: 100, message: "(#100) The value must be a valid insights metric" } }), { status: 400 });
    const val = { post_media_view: 900, post_total_media_view_unique: 600, post_clicks: 40, post_clicks_by_type: { "link clicks": 12, "photo view": 20, "other clicks": 8 } };
    return ok({ data: m.map((name) => ({ name, period: "lifetime", values: [{ value: val[name] }] })) });
  }
  if (/graph\.facebook\.com\/v[\d.]+\/P_9\?/.test(u)) {
    if (u.includes("permalink_url")) return ok({ permalink_url: "https://fb/p9" });
    return ok({ message: "🔥 Structure Fire · Ashland\nbody", shares: { count: 3 }, comments: { summary: { total_count: 5 } }, reactions: { summary: { total_count: 50 } }, attachments: { data: [{ type: "photo", media: { image: { width: 1200, height: 628 } } }] } });
  }
  if (/graph\.facebook\.com\/v[\d.]+\/P_1\?/.test(u)) // published before tracking: tall photo, link line still in the post
    return ok({ message: "🚗 Vehicle Crash · Hardy\nbody\n🎧 Listen live", shares: { count: 1 }, comments: { summary: { total_count: 2 } }, reactions: { summary: { total_count: 10 } }, attachments: { data: [{ type: "photo", media: { image: { width: 1080, height: 1350 } } }] } });
  if (u.includes("discord") || u.includes("img.example")) return ok({});
  throw new Error("net " + u); };
const H = { cookie: "scribe_review=rt", "X-Scribe": "1" };
const api = async (path, body) => (await W.fetch(new Request("http://x/review/api/" + path, body ? { method: "POST", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify(body) } : { headers: H }), env, {})).json();

const list0 = await api("list");
assert.equal(list0.stats, true);
const now = Date.now();
sq.prepare(`INSERT INTO posts (id, state, text, image, created_at, updated_at, version) VALUES (9, 'draft', ?1, ?2, ?3, ?3, 1)`)
  .run("🔥 Structure Fire · Ashland\nbody\n🎧 Listen live", JSON.stringify({ e: "🔥", l1: "Structure Fire", lat: "38.4", lon: "-82.6" }), now);
sq.prepare(`INSERT INTO posts (id, state, text, created_at, updated_at, published_at, fb_id, version) VALUES (1, 'published', ?1, ?2, ?2, ?2, 'P_1', 2)`)
  .run("🚗 Vehicle Crash · Hardy\nbody\n🎧 Listen live", now - 3 * 86400000);
const pub = await api("publish", { id: 9, version: 1 });
assert.equal(pub.state, "published", JSON.stringify(pub));
let s9 = sq.prepare("SELECT * FROM post_stats WHERE post_id = 9").get();
assert.equal(s9.image, "banner · attached"); assert.equal(s9.link_comment, 1); assert.equal(s9.variant_src, "recorded");
// Not read before it is 45 minutes old (Facebook still shows 0 then).
kv.delete("ins:last"); await W.scheduled({}, env, { waitUntil: (p) => p }); await new Promise((r) => setTimeout(r, 300));
assert.equal(sq.prepare("SELECT checked_at FROM post_stats WHERE post_id = 9").get().checked_at, null);
sq.prepare("UPDATE posts SET published_at = published_at - 3600000 WHERE id = 9").run();
sq.prepare("UPDATE post_stats SET published_at = published_at - 3600000 WHERE post_id = 9").run();
kv.delete("ins:last");

await W.scheduled({}, env, { waitUntil: (p) => p }); await new Promise((r) => setTimeout(r, 300));
s9 = sq.prepare("SELECT * FROM post_stats WHERE post_id = 9").get();
assert.equal(s9.reach, 600); assert.equal(s9.views, 900); assert.equal(s9.link_clicks, 12); assert.equal(s9.clicks, 40);
assert.equal(s9.comments, 4, "the Page's own link comment is not counted"); assert.equal(s9.reactions, 50); assert.equal(s9.shares, 3);
assert.equal(s9.earnings, null); assert.equal(s9.image, "banner · attached", "recorded variant kept");
const s1 = sq.prepare("SELECT * FROM post_stats WHERE post_id = 1").get();
assert.equal(s1.image, "map tall"); assert.equal(s1.link_comment, 0); assert.equal(s1.variant_src, "inferred"); assert.equal(s1.comments, 2);
assert.ok(JSON.parse(kv.get("ins:bad3")).content_monetization_earnings, "rejected metric remembered");

// Second check right away: nothing is due (read under 3 h ago), and the rejected metric isn't asked again.
const before = calls.length; kv.delete("ins:last");
await W.scheduled({}, env, { waitUntil: (p) => p }); await new Promise((r) => setTimeout(r, 300));
assert.equal(calls.slice(before).filter((u) => u.includes("/insights")).length, 0);

// Grouping: the 3-day-old post counts; the new one is under 24 h old, so it is listed but not averaged.
const st = await api("stats?by=variant");
assert.equal(st.summary.length, 1); assert.equal(st.summary[0].group, "map tall · link in post"); assert.equal(st.posts.length, 2);
const st0 = await api("stats?by=link_comment&days=7");
assert.ok(st0.summary.length >= 1);
const mcp = await (await W.fetch(new Request("http://x/mcp/m", { method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "post_stats", arguments: { min_age_hours: 0, group_by: "image" } } }) }), env, {})).json();
const out = JSON.parse(mcp.result.content[0].text);
assert.deepEqual(out.summary.map((g) => g.group).sort(), ["banner · attached", "map tall"]);
assert.equal(out.summary.find((g) => g.group === "banner · attached").link_clicks_per_100_reached, 2);
console.log("insights ok", JSON.stringify(out.summary));
// An empty insights answer is reported on the post, not left as silent blanks.
sq.prepare("UPDATE post_stats SET checked_at = 1 WHERE post_id = 9").run(); kv.delete("ins:last"); kv.delete("ins:bad3");
const of2 = globalThis.fetch;
globalThis.fetch = async (u, init) => String(u).includes("/insights") ? new Response(JSON.stringify({ data: [] })) : of2(u, init);
await W.scheduled({}, env, { waitUntil: (p) => p }); await new Promise((r) => setTimeout(r, 300));
const e9 = sq.prepare("SELECT error, reactions FROM post_stats WHERE post_id = 9").get();
assert.match(e9.error, /no views\/reach: \{"data":\[\]\}/); assert.equal(e9.reactions, 50);
console.log("empty insights reported");
// Facebook refuses the "media view" names: the older impressions metrics are read in their place, and why is kept.
sq.prepare("UPDATE post_stats SET checked_at = 1 WHERE post_id = 9").run(); kv.delete("ins:last"); kv.delete("ins:bad3");
globalThis.fetch = async (u, init) => { const s = String(u);
  if (!s.includes("/insights")) return of2(u, init);
  const m = new URL(s).searchParams.get("metric").split(",");
  if (m.some((x) => /media_view/.test(x))) return new Response(JSON.stringify({ error: { code: 100, message: "(#100) The value must be a valid insights metric" } }), { status: 400 });
  const val = { post_impressions: 1500, post_impressions_unique: 1100, post_clicks: 7 };
  return new Response(JSON.stringify({ data: m.filter((n) => val[n] != null).map((name) => ({ name, period: "lifetime", values: [{ value: val[name] }] })) })); };
await W.scheduled({}, env, { waitUntil: (p) => p }); await new Promise((r) => setTimeout(r, 300));
let f9 = sq.prepare("SELECT views, reach, clicks, error FROM post_stats WHERE post_id = 9").get();
assert.equal(f9.views, 1500); assert.equal(f9.reach, 1100); assert.equal(f9.error, null);
assert.match(JSON.parse(kv.get("ins:status")).skipped_metrics.join(" "), /post_media_view \(Facebook 400: \(#100\)/);
// Next check goes straight to the fallback names.
sq.prepare("UPDATE post_stats SET checked_at = 1 WHERE post_id = 9").run(); kv.delete("ins:last");
await W.scheduled({}, env, { waitUntil: (p) => p }); await new Promise((r) => setTimeout(r, 300));
f9 = sq.prepare("SELECT views, reach FROM post_stats WHERE post_id = 9").get();
assert.equal(f9.reach, 1100);
console.log("fallback metrics ok");
// Earnings come in cents.
sq.prepare("UPDATE post_stats SET checked_at = 1 WHERE post_id = 9").run(); kv.delete("ins:last"); kv.delete("ins:bad3");
globalThis.fetch = async (u, init) => { const s = String(u);
  if (!s.includes("/insights")) return of2(u, init);
  const m = new URL(s).searchParams.get("metric").split(",");
  const val = { post_media_view: 10, post_total_media_view_unique: 8, post_clicks: 1, content_monetization_earnings: 148 };
  return new Response(JSON.stringify({ data: m.filter((n) => val[n] != null).map((name) => ({ name, period: "lifetime", values: [{ value: val[name] }] })) })); };
await W.scheduled({}, env, { waitUntil: (p) => p }); await new Promise((r) => setTimeout(r, 300));
assert.equal(sq.prepare("SELECT earnings FROM post_stats WHERE post_id = 9").get().earnings, 1.48);
// The one-time fix divides old saved values once.
sq.prepare("UPDATE post_stats SET earnings = 250 WHERE post_id = 1").run(); kv.delete("ins:cents"); kv.delete("ins:last");
await W.scheduled({}, env, { waitUntil: (p) => p }); await new Promise((r) => setTimeout(r, 300));
kv.delete("ins:last"); await W.scheduled({}, env, { waitUntil: (p) => p }); await new Promise((r) => setTimeout(r, 300));
assert.equal(sq.prepare("SELECT earnings FROM post_stats WHERE post_id = 1").get().earnings, 2.5);
console.log("earnings in dollars ok");
// An object-shaped earnings value is cents too.
sq.prepare("UPDATE post_stats SET checked_at = 1 WHERE post_id = 9").run(); kv.delete("ins:last");
globalThis.fetch = async (u, init) => { const s = String(u);
  if (!s.includes("/insights")) return of2(u, init);
  const m = new URL(s).searchParams.get("metric");
  const val = { post_media_view: 10, post_total_media_view_unique: 8, content_monetization_earnings: { currency: "USD", microAmount: 256000000 } };
  return new Response(JSON.stringify({ data: val[m] != null ? [{ name: m, period: "lifetime", values: [{ value: val[m] }] }] : [] })); };
await W.scheduled({}, env, { waitUntil: (p) => p }); await new Promise((r) => setTimeout(r, 300));
assert.equal(sq.prepare("SELECT earnings FROM post_stats WHERE post_id = 9").get().earnings, 2.56);
console.log("object earnings ok");
// A rate limit pauses the check, keeps the saved numbers, and never sets a metric aside.
sq.prepare("UPDATE post_stats SET checked_at = 1, views = 77, reach = 55 WHERE post_id = 9").run(); kv.delete("ins:last"); kv.delete("ins:bad3"); kv.delete("ins:pause");
globalThis.fetch = async (u, init) => { const s = String(u);
  if (!s.includes("/insights")) return of2(u, init);
  if (s.includes("post_media_view")) return new Response(JSON.stringify({ error: { code: 4, message: "Page Insights is temporarily rate limited. Please try again later." } }), { status: 429 });
  const m = new URL(s).searchParams.get("metric");
  return new Response(JSON.stringify({ data: [{ name: m, period: "lifetime", values: [{ value: 3 }] }] })); };
await W.scheduled({}, env, { waitUntil: (p) => p }); await new Promise((r) => setTimeout(r, 300));
const r9 = sq.prepare("SELECT views, reach, checked_at FROM post_stats WHERE post_id = 9").get();
assert.equal(r9.views, 77); assert.equal(r9.reach, 55); assert.equal(r9.checked_at, 1, "stays due");
assert.ok(Number(kv.get("ins:pause")) > Date.now());
assert.ok(!JSON.parse(kv.get("ins:bad3") || "{}").post_media_view, "rate limit doesn't set the metric aside");
kv.delete("ins:last"); const c0 = calls.length;
await W.scheduled({}, env, { waitUntil: (p) => p }); await new Promise((r) => setTimeout(r, 300));
assert.equal(calls.slice(c0).filter((u) => u.includes("/insights")).length, 0, "paused");
console.log("rate limit pause ok");

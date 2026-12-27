import { DatabaseSync } from "node:sqlite";
const W = (await import("./worker.mjs")).default;
const sq = new DatabaseSync(":memory:");
function stmt(sql, args = []) { return { bind: (...a) => stmt(sql, a), _sql: sql, _args: args,
  async first() { const s = sq.prepare(sql); return (/RETURNING|^\s*SELECT/i.test(sql) ? s.get(...args) : (s.run(...args), null)) ?? null; },
  async all() { return { results: sq.prepare(sql).all(...args) }; }, async run() { sq.prepare(sql).run(...args); return {}; } }; }
const DB = { prepare: (sql) => stmt(sql), async batch(list) { for (const s of list) sq.prepare(s._sql).run(...s._args); return []; } };
const kv = new Map();
const SEEN = { async get(k) { return kv.get(k) ?? null; }, async put(k, v) { kv.set(k, String(v)); }, async delete(k) { kv.delete(k); }, async list() { return { keys: [] }; } };
// POST_FOOTER: the Worker puts the owner's footer on new posts and drafts, whatever footer the bot wrote;
// published posts keep the footer they went out with.
import assert from "node:assert/strict";
globalThis.fetch = async () => new Response(JSON.stringify({ success: true, id: "x" }));
const NEW = "Information is summarized from live scanner radio transcriptions and may not be complete or accurate. This post may be updated automatically as new information comes in.\n🎧 Listen to live scanner traffic, get alerts, and more, starting at $4.99/mo ➜ scanner.example.com";
const OLD = "Information is from live scanner transcriptions and may not be complete or accurate.\n🎧 Listen to live scanner traffic, receive alerts, see incidents on a map, and more ➜ scanner.example.com";
const env = { DB, SEEN, FB_PAGE_ID: "PAGE", FB_PAGE_TOKEN: "tok", MCP_SECRET: "s", DUPLICATE_POST_MINUTES: "0", REVIEW_TOKEN: "rt", TLR_SECRET: "t", POST_FOOTER: NEW.replace("\n", "\\n") };
const mcp = async (name, args, e = env) => { const r = await W.fetch(new Request("https://x/mcp", { method: "POST", headers: { Authorization: "Bearer s" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), e, {}); const j = await r.json(); const t = j.result.content[0].text; try { return JSON.parse(t); } catch { return t; } };
const head = "🔥 Structure Fire · 100 block of Main Street · Ashland, Boyd County, KY · Dec 17, 2026, 2:00 PM\n\nAshland FD is responding.";
const c = await mcp("post_create", { text: head + "\n\n" + OLD });
let p = (await mcp("post_list", {})).posts.find((x) => x.id === c.id);
assert.equal(p.text, head + "\n\n" + NEW, "old footer replaced on create");
const c2 = await mcp("post_create", { text: head.replace("2:00", "2:10") });
p = (await mcp("post_list", {})).posts.find((x) => x.id === c2.id);
assert.equal(p.text, head.replace("2:00", "2:10") + "\n\n" + NEW, "missing footer added");
const c3 = await mcp("post_create", { text: head.replace("2:00", "2:20") + "\n\nIf you see this person, please call 911.\n\n" + NEW });
p = (await mcp("post_list", {})).posts.find((x) => x.id === c3.id);
assert.ok(p.text.endsWith("please call 911.\n\n" + NEW) && p.text.split("Information is").length === 2, "new footer kept once");
const u = await mcp("post_update", { id: c.id, version: 1, text: head + "\n\nUPDATE 2:05 PM: Smoke showing.\n\n" + OLD });
p = (await mcp("post_list", {})).posts.find((x) => x.id === c.id);
assert.equal(p.text, head + "\n\nUPDATE 2:05 PM: Smoke showing.\n\n" + NEW, "draft update gets new footer " + JSON.stringify(u));
// A published post keeps its old footer on later edits.
sq.prepare("UPDATE posts SET state = 'published', text = ?1, fb_id = 'P_9', published_at = ?2 WHERE id = ?3").run(head + "\n\n" + OLD, Date.now(), c2.id);
const v = (await mcp("post_list", {})).posts.find((x) => x.id === c2.id).version;
const lu = await mcp("post_update", { id: c2.id, version: v, text: head + "\n\nUPDATE 2:15 PM: Fire is out.\n\n" + OLD });
p = (await mcp("post_list", {})).posts.find((x) => x.id === c2.id);
assert.ok(p.text.endsWith(OLD) && p.text.includes("Fire is out."), "published keeps old footer: " + JSON.stringify(lu));
// No setting: the bot's footer stays as written.
const c4 = await mcp("post_create", { text: head.replace("2:00", "2:30") + "\n\n" + OLD }, { ...env, POST_FOOTER: "" });
p = (await mcp("post_list", {})).posts.find((x) => x.id === c4.id);
assert.ok(p.text.endsWith(OLD));
console.log("footer ok");

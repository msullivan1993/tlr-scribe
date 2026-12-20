// Incident reels (REEL_WORKER): the review page's 🎬 Reel box on a published fire post. Lines from saved traffic,
// law channels refused, preselected tags, audio uploads passed to the reel Worker, the incident JSON it gets, status
// checks from the cron, the video with Range. Nothing here publishes. Made-up traffic only.
import assert from "assert";
import { DatabaseSync } from "node:sqlite";
const W = (await import("./worker.mjs")).default;
const sq = new DatabaseSync(":memory:");
function stmt(sql, args = []) { return { bind: (...a) => stmt(sql, a), _sql: sql, _args: args,
  async first() { const s = sq.prepare(sql); return (/RETURNING|^\s*SELECT/i.test(sql) ? s.get(...args) : (s.run(...args), null)) ?? null; },
  async all() { return { results: sq.prepare(sql).all(...args) }; }, async run() { sq.prepare(sql).run(...args); return {}; } }; }
const DB = { prepare: (sql) => stmt(sql), async batch(list) { for (const s of list) sq.prepare(s._sql).run(...s._args); return []; } };
const kv = new Map();
const SEEN = { async get(k) { return kv.get(k) ?? null; }, async put(k, v) { kv.set(k, String(v)); }, async delete(k) { kv.delete(k); }, async list() { return { keys: [] }; } };
globalThis.fetch = async () => new Response("{}");
// The reel Worker, faked: clips in a Map, one job whose state the test moves along.
const clips = new Map(); let jobs = [], jobState = "picking", renders = [];
const REEL_WORKER = { fetch: async (req) => {
  const u = new URL(req.url), p = u.pathname.split("/").filter(Boolean);
  if (p[0] === "clips" && req.method === "PUT") { clips.set(`${p[1]}/${p[2]}`, (await req.arrayBuffer()).byteLength); return Response.json({ ok: true, file: p[2] }); }
  if (p[0] === "clips" && p[2]) return clips.has(`${p[1]}/${p[2]}`) ? new Response(new Uint8Array([5, 5]), { headers: { "Content-Type": "audio/wav" } }) : Response.json({ error: "nf" }, { status: 404 });
  if (p[0] === "clips") return Response.json({ clips: [...clips.keys()].filter((k) => k.startsWith(p[1] + "/")).map((k) => ({ file: k.split("/")[1], bytes: clips.get(k), at: new Date().toISOString() })) });
  if (p[0] === "jobs" && p.length === 1 && req.method === "POST") { const b = await req.json(); jobs.push(b); return Response.json({ id: b.id, state: "queued", step: "Starting" }, { status: 202 }); }
  if (p[0] === "jobs" && p[2] === "draft") return Response.json({ hook: "Working fire", title: "t", clips: [{ src: "incidents/job/000.wav", speaker: "Dispatch", duration: 4, at: 72060, words: [{ text: "Respond", start: 0, end: 1 }, { text: "▬", start: 1, end: 2 }] }, { src: "incidents/job/001.wav", speaker: "Engine 1", duration: 3, at: 72240, words: [] }] });
  if (p[0] === "jobs" && p[2] === "clip") return new Response(new Uint8Array([1]), { headers: { "Content-Type": "audio/wav" } });
  if (p[0] === "jobs" && p[2] === "render") { renders.push(await req.json()); jobState = "rendering"; return Response.json({ state: "rendering" }, { status: 202 }); }
  if (p[0] === "jobs" && p[2] === "reel.mp4") return req.headers.get("Range") ? new Response("23", { status: 206, headers: { "Content-Range": "bytes 2-3/10", "Content-Length": "2" } }) : new Response("0123456789", { headers: { "Content-Length": "10" } });
  if (p[0] === "jobs") return Response.json(jobState === "done" ? { state: "done", result: { hook: "Working fire", clips: 3, summary: "s" }, scrub: [{ muted: [{ start: 1, end: 2 }] }, { dropped: true }], bytes: 10 } : { state: jobState, step: "Rendering the video" });
  return Response.json({ error: "nf" }, { status: 404 });
} };
const env = { DB, SEEN, MCP_SECRET: "s", REVIEW_TOKEN: "rt", TLR_SECRET: "t", REEL_WORKER, PAGE_NAME: "Test Scanner" };
const mcp = async (name, args) => { const r = await W.fetch(new Request("https://x/mcp", { method: "POST", headers: { Authorization: "Bearer s" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), env, {}); const j = await r.json(); const t = j.result.content[0].text; return j.result.isError ? "ERR " + t : JSON.parse(t); };
const rv = async (path, body, headers = {}) => { const r = await W.fetch(new Request("https://x/review/api/" + path, { method: body ? "POST" : "GET", headers: { Cookie: "scribe_review=rt", "X-Scribe": "1", "Content-Type": "application/json", ...headers }, body: body ? (body instanceof Uint8Array ? body : JSON.stringify(body)) : undefined }), env, {}); const ct = r.headers.get("Content-Type") || ""; return [r.status, ct.includes("json") ? await r.json() : await r.text(), r.headers]; };
const up = (path, bytes, h = {}) => rv(path, new Uint8Array(bytes), { "Content-Type": "audio/wav", ...h });

await mcp("get_work", {}); // creates the items table
const now = Date.now();
const blk = (ch, ref, when, t) => `🎙️ Example County / ${ch} [9/${ref}] · 🕒 ${when}\n📻 "${t}"`;
const body = [
  blk("Example Fire Dispatch", 11, "Dec 19, 8:01 PM", "Example Fire respond to a structure fire on Example Road, caller reports smoke from the roof"),
  blk("Example Fire Dispatch", 11, "Dec 19, 8:04 PM", "Engine 1 on scene, two story residential, heavy smoke showing, establishing command"),
  blk("Example Sheriff", 12, "Dec 19, 8:05 PM", "Sheriff unit en route to the structure fire for traffic"),
  blk("Example Fire Dispatch", 11, "Dec 19, 8:20 PM", "Command to dispatch, fire is under control"),
  blk("Other Fire Ops", 13, "Dec 19, 8:21 PM", "unrelated traffic on another channel"),
  blk("Example Fire Dispatch", 11, "Dec 19, 8:45 PM", "Engine 1 is clearing the scene, back in service"),
].join("\n\n");
sq.prepare("INSERT INTO items (kind, created_at, body) VALUES ('context', ?, ?)").run(now, body);
const inc = await mcp("incident_save", { title: "Structure fire", track: "Channels: Example Fire Dispatch [9/11], Example Sheriff [9/12]" });
const text = "🔥 Structure Fire · Example Road · Example Township, Example County, KY · Dec 19, 2026, 8:01 PM\n\nExample Fire crews are on scene of a two-story house with heavy smoke showing.\n\nInformation is from live scanner traffic.";
const d = await mcp("post_create", { text, incident_id: inc.id, image: { e: "🔥", l1: "STRUCTURE FIRE", mode: "pin", lat: "38.40000", lon: "-82.60000" } });

// A draft: no reel.
let [st, out] = await rv("reel?id=" + d.id);
assert.match(out.why, /published/);
sq.prepare("UPDATE posts SET state = 'published', published_at = ? WHERE id = ?").run(now, d.id);
[st, out] = await rv("post?id=" + d.id); assert.equal(out.reels, true);
[st, out] = await rv("reel?id=" + d.id);
assert.equal(out.why, null);
assert.equal(out.filtered, true, "only the channels the tracking record names");
assert.equal(out.lines.length, 4, "the law channel's lines are not listed");
assert.ok(!out.lines.some((l) => /Other Fire Ops|Sheriff/.test(l.channel)));
const lawCh = out.channels.find((c) => /Sheriff/.test(c.channel)); assert.equal(lawCh.law, true); assert.equal(lawCh.on, false);
assert.equal(out.channels.find((c) => /Other Fire Ops/.test(c.channel)).on, false, "off: not in the tracking record");
assert.equal(out.channels.find((c) => /Example Fire Dispatch/.test(c.channel)).on, true);
assert.equal(out.window.custom, false);
const law = { id: "lnotalawline" };
const byTag = Object.fromEntries(out.lines.filter((l) => l.tag).map((l) => [l.tag, l.id]));
assert.deepEqual(Object.keys(byTag).sort(), ["clearing", "control", "dispatch", "size-up"]);
assert.equal(out.picks.length, 4); assert.ok(!out.picks.includes(law.id));
const picks = out.picks;

// Uploads: law channel refused, a bad type refused, a cross-site upload refused, then the four picks.
[st, out] = await up(`reel/clip?id=${d.id}&line=${law.id}&ext=wav`, [1, 2]); assert.equal(st, 400);
[st, out] = await up(`reel/clip?id=${d.id}&line=${picks[0]}&ext=exe`, [1, 2]); assert.equal(st, 400);
[st, out] = await up(`reel/clip?id=${d.id}&line=${picks[0]}&ext=wav`, [1, 2], { "X-Scribe": "" }); assert.equal(st, 403);
[st, out] = await rv("reel/start", { id: d.id, lines: picks }); assert.equal(st, 400); assert.match(out.error, /No audio yet/);
for (const id of picks.slice(0, 3)) { [st, out] = await up(`reel/clip?id=${d.id}&line=${id}&ext=wav`, [1, 2, 3]); assert.equal(st, 200, JSON.stringify(out)); }
[st, out] = await rv("reel/start", { id: d.id, lines: [picks[0]] }); assert.equal(st, 400);
[st, out] = await rv("reel/start", { id: d.id, lines: [picks[0], law.id] }); assert.equal(st, 400);
[st, out] = await rv("reel/start", { id: d.id, lines: picks.slice(0, 3) });
assert.equal(st, 200, JSON.stringify(out)); assert.equal(out.job.state, "queued");
const job = jobs[0];
assert.match(job.id, new RegExp(`^post-${d.id}-`));
assert.equal(job.incident.category, "fire");
assert.equal(job.incident.brand.name, "Test Scanner");
assert.equal(job.incident.transmissions.length, 3);
assert.match(job.incident.transmissions[0].startedAt, /^\d{4}-12-19T20:01:00-05:00$/);
assert.ok(job.incident.transmissions.every((t) => /^l[a-z0-9]+\.wav$/.test(t.audio)));
assert.equal(job.incident.viewbox, "-82.6300,38.4300,-82.5700,38.3700");
assert.ok(!/Information is from live scanner/.test(job.incident.summary), "the footer stays out");
[st, out] = await rv("reel/start", { id: d.id, lines: picks.slice(0, 3) }); assert.equal(st, 409, "one reel at a time per post");

// The cron checks it; it finishes; the video plays (Range) and downloads.
await W.scheduled({}, env, { waitUntil: (p) => p });
await new Promise((r) => setTimeout(r, 20));
assert.equal(sq.prepare("SELECT state FROM reels WHERE post_id = ?").get(d.id).state, "picking");
// The draft waits for the owner: nothing renders until Render, with their edits.
jobState = "review";
[st, out] = await rv("reel?id=" + d.id);
assert.equal(out.job.state, "review"); assert.equal(out.draft.clips.length, 2); assert.equal(out.draft.clips[0].text, "Respond ▬"); assert.equal(out.draft.clips[0].file, "000.wav");
assert.equal(renders.length, 0);
let ah; [st, out, ah] = await rv(`reel/clipaudio?id=${d.id}&f=000.wav`, null, { "X-Scribe": "" }); assert.equal(st, 200); assert.equal(ah.get("Content-Type"), "audio/wav");
[st, out] = await rv(`reel/clipaudio?id=${d.id}&f=../x.wav`); assert.equal(st, 404);
const edits = { hook: "Edited headline", clips: [{ src: "incidents/job/000.wav", text: "Respond to the fire", trim_start: 0.5, mutes: [{ start: 1, end: 1.5 }, { start: 2, end: 1 }] }, { src: "incidents/job/001.wav", keep: false }] };
[st, out] = await rv("reel/render", { id: d.id, edits }); assert.equal(st, 200, JSON.stringify(out)); assert.equal(out.job.state, "rendering");
assert.deepEqual(renders[0].edits.clips[0].mutes, [{ start: 1, end: 1.5 }], "the owner's muted spots go through, checked");
assert.equal(renders[0].edits.clips[1].mutes, undefined, "no brackets changed: the suggestions stand");
assert.equal(renders[0].edits.hook, "Edited headline"); assert.equal(renders[0].edits.clips[1].keep, false); assert.equal(renders[0].edits.clips[0].trim_start, 0.5);
[st, out] = await rv("reel/render", { id: d.id, edits }); assert.equal(st, 409, "not while it renders");
[st, out] = await rv("reel?id=" + d.id); assert.equal(out.job.edits.hook, "Edited headline", "the edits come back for the next round");
jobState = "done";
[st, out] = await rv("reel?id=" + d.id);
assert.equal(out.job.state, "done"); assert.equal(out.job.result.muted, 1); assert.equal(out.job.result.dropped, 1);
let hdr; [st, out, hdr] = await rv("reel/video?id=" + d.id, null, { Range: "bytes=2-3", "X-Scribe": "" });
assert.equal(st, 206); assert.equal(out, "23"); assert.equal(hdr.get("Content-Range"), "bytes 2-3/10");
[st, out, hdr] = await rv(`reel/video?id=${d.id}&dl=1`, null, { "X-Scribe": "" });
assert.equal(st, 200); assert.match(hdr.get("Content-Disposition"), /attachment; filename="reel-post-\d+\.mp4"/);

// Call audio from ThinLine: the line with no file is found again on /transcripts (same refs, its minute, closest
// text) and its WAV fetched with the Audio grant; a key without the grant gets a plain error.
env.TLR_HOST = "https://tlr.example"; env.TLR_API_KEY = "k";
const tlrCalls = []; let audioStatus = 200;
globalThis.fetch = async (u) => {
  const url = new URL(String(u)); tlrCalls.push(url.pathname + url.search);
  if (url.host !== "tlr.example") return new Response("{}");
  if (url.pathname.endsWith("/transcripts")) return Response.json({ results: [
    { callId: 501, transcript: "Medic 2 en route" }, { callId: 502, transcript: "Engine 1 is clearing the scene back in service" } ] });
  if (url.pathname === "/api/public/v1/calls/502/audio") return audioStatus === 200 ? new Response(new Uint8Array([9, 9, 9, 9]), { headers: { "Content-Type": "audio/wav" } }) : Response.json({ error: "x" }, { status: audioStatus });
  return Response.json({ error: "not found" }, { status: 404 });
};
[st, out] = await rv("reel?id=" + d.id); assert.equal(out.audio_api, true);
audioStatus = 403;
[st, out] = await rv("reel/start", { id: d.id, lines: picks }); assert.equal(st, 400); assert.match(out.error, /Audio grant/);
audioStatus = 200;
// Hear a line before the draft: the first play pulls the call from ThinLine and keeps it.
let lh; [st, out, lh] = await rv(`reel/lineaudio?id=${d.id}&line=${picks[3]}`, null, { "X-Scribe": "" });
assert.equal(st, 200); assert.equal(lh.get("Content-Type"), "audio/wav"); assert.equal(clips.get(`${d.id}/${picks[3]}.wav`), 4);
assert.equal(lh.get("Accept-Ranges"), "bytes");
[st, out, lh] = await rv(`reel/lineaudio?id=${d.id}&line=${picks[0]}`, null, { "X-Scribe": "", Range: "bytes=0-1" });
assert.equal(st, 206, "Safari's range probe gets a 206"); assert.equal(lh.get("Content-Range"), "bytes 0-1/2");
[st, out] = await rv(`reel/lineaudio?id=${d.id}&line=${picks[0]}`); assert.equal(st, 200, "an uploaded file plays too");
[st, out] = await rv(`reel/lineaudio?id=${d.id}&line=${law.id}`); assert.equal(st, 404, "never a law channel");
clips.delete(`${d.id}/${picks[3]}.wav`);
// A fixed transcript is what the draft gets.
[st, out] = await rv("reel/start", { id: d.id, lines: picks, texts: { [picks[0]]: "Example Fire, respond to a structure fire on Example Road." } }); assert.equal(st, 200, JSON.stringify(out));
assert.equal(jobs[jobs.length - 1].incident.transmissions[0].transcript, "Example Fire, respond to a structure fire on Example Road.");
[st, out] = await rv("reel?id=" + d.id); assert.equal(out.texts[picks[0]], "Example Fire, respond to a structure fire on Example Road.");
const tq = tlrCalls.find((x) => x.includes("/transcripts"));
assert.match(tq, /systemRefs=9&talkgroupRefs=11&dateFrom=\d+&dateTo=\d+&order=asc/);
assert.ok(tlrCalls.includes("/api/public/v1/calls/502/audio?format=wav"));
assert.equal(clips.get(`${d.id}/${picks[3]}.wav`), 4);
assert.equal(jobs[jobs.length - 1].incident.transmissions.length, 4);
delete env.TLR_HOST; delete env.TLR_API_KEY;

// Never a reel: death wording, a medical call. And no REEL_WORKER: the box is off.
const t2 = text.replace("heavy smoke showing.", "heavy smoke showing. The coroner was called.");
const d2 = await mcp("post_create", { text: t2 }); sq.prepare("UPDATE posts SET state = 'published' WHERE id = ?").run(d2.id);
[st, out] = await rv("reel?id=" + d2.id); assert.match(out.why, /Death/);
const d3 = await mcp("post_create", { text: text.replace("🔥 Structure Fire", "🚑 Medical Call") }); sq.prepare("UPDATE posts SET state = 'published' WHERE id = ?").run(d3.id);
[st, out] = await rv("reel?id=" + d3.id); assert.match(out.why, /fires and crashes/);
// Tone-outs: a tones-only ThinLine alert (call ID saved) on the paging channel, offered pre-ticked as the opening,
// its audio pulled by call ID, sent as incident.tones (the AI never sees it), and never counted as a spoken line.
env.TLR_HOST = "https://tlr.example"; env.TLR_API_KEY = "k"; tlrCalls.length = 0;
globalThis.fetch = async (u) => { const url = new URL(String(u)); tlrCalls.push(url.pathname + url.search);
  if (url.pathname === "/api/public/v1/calls/777/audio") return new Response(new Uint8Array(8), { headers: { "Content-Type": "audio/wav" } });
  if (url.pathname.endsWith("/transcripts")) return Response.json({ results: [{ callId: 900, transcript: "Example Fire respond to a structure fire on Example Road, caller reports smoke from the roof" }, { callId: 901, transcript: "Engine 1 on scene, two story residential, heavy smoke showing, establishing command" }] });
  if (/\/calls\/\d+\/audio/.test(url.pathname)) return new Response(new Uint8Array(4), { headers: { "Content-Type": "audio/wav" } });
  return new Response("{}"); };
const d4 = await mcp("post_create", { text, incident_id: inc.id }); sq.prepare("UPDATE posts SET state = 'published', published_at = ? WHERE id = ?").run(now, d4.id);
sq.prepare("INSERT INTO items (kind, call_id, created_at, body) VALUES ('alert', '777', ?, ?)").run(now, '🚨 Example County Fire Tones [9/20]\n🕒 Dec 19, 7:59 PM\n📻 "(tones were sent; no transcript came through within 2 minutes)"');
[st, out] = await rv("reel?id=" + d4.id);
const tl = out.lines.find((l) => l.tone);
assert.ok(tl, "the tone-out is listed although its channel isn't in the tracking record"); assert.equal(tl.tag, "tones"); assert.equal(tl.call_id, "777");
assert.equal(out.picks[0], tl.id, "pre-ticked as the opening");
[st, out] = await rv("reel/start", { id: d4.id, lines: [tl.id, out.picks[1]] }); assert.equal(st, 400); assert.match(out.error, /tones don't count/);
[st, out] = await rv("reel?id=" + d4.id);
[st, out] = await rv("reel/start", { id: d4.id, lines: out.picks.slice(0, 3) }); assert.equal(st, 200, JSON.stringify(out));
const tj = jobs[jobs.length - 1].incident;
assert.equal(tj.tones.length, 1); assert.equal(tj.tones[0].label, "Dispatch tones"); assert.match(tj.tones[0].startedAt, /T19:59:00-05:00$/);
assert.equal(tj.transmissions.length, 2, "the tones are not a transmission");
assert.ok(tlrCalls.includes("/api/public/v1/calls/777/audio?format=wav")); assert.equal(tlrCalls.filter((x) => x.includes("transcripts")).length, 2, "no lookup for the tone call");
// FIND MORE CALLS: the owner's window (radio time) to 9:30 PM pulls the window's calls from ThinLine on the channels
// that are on: the late clearing shows up "from ThinLine", a call the saved traffic has only lends its call ID, and
// law stays off even when asked for. Turning a channel on adds its lines; Reset goes back to the post's own time.
sq.prepare("UPDATE items SET created_at = ? WHERE kind = 'context'").run(Date.UTC(2026, 11, 20, 1, 30));
const et = (h, m) => Date.UTC(2026, 11, 20, h + 5 - 24, m); // Dec 19, h:m PM Eastern
tlrCalls.length = 0;
globalThis.fetch = async (u) => { const url = new URL(String(u)); tlrCalls.push(url.pathname + url.search);
  if (url.pathname.endsWith("/transcripts")) return Response.json({ results: [
    { callId: 951, timestamp: et(20, 20) + 9000, systemRef: 9, talkgroupRef: 11, systemLabel: "Example County", talkgroupLabel: "Example Fire Dispatch", transcript: "Command to dispatch, fire is under control" },
    { callId: 960, timestamp: et(21, 12), systemRef: 9, talkgroupRef: 11, systemLabel: "Example County", talkgroupLabel: "Example Fire Dispatch", transcript: "Command is terminating command, all units are clear of the scene" },
    { callId: 961, timestamp: et(21, 14), systemRef: 9, talkgroupRef: 12, systemLabel: "Example County", talkgroupLabel: "Example Sheriff", transcript: "Sheriff unit clear" }] });
  return new Response("{}"); };
env.TLR_HOST = "https://tlr.example"; env.TLR_API_KEY = "k";
[st, out] = await rv("reel/window", { id: d.id, from: et(21, 0), to: et(20, 0) }); assert.equal(st, 400, "start before end");
[st, out] = await rv("reel/window", { id: d.id, from: et(8, 0) - 86400000 * 3, to: et(9, 0) - 86400000 * 3 }); assert.equal(st, 400, "near the post only");
[st, out] = await rv("reel/window", { id: d.id, from: et(19, 55), to: et(21, 30), chans: { "9/12": true }, find: true });
assert.equal(st, 200, JSON.stringify(out)); assert.equal(out.pulled, 2); assert.equal(out.error, null);
const tq2 = tlrCalls.find((x) => x.includes("/transcripts"));
assert.match(tq2, /systemRefs=9&talkgroupRefs=11&/, "only the channels that are on, never law"); assert.match(tq2, /order=asc/);
[st, out] = await rv("reel?id=" + d.id);
assert.equal(out.window.custom, true); assert.equal(out.window.pulled, 2);
const late = out.lines.find((l) => l.tlr);
assert.ok(late, "the late clearing is listed"); assert.equal(late.call_id, "960"); assert.equal(late.when, "Dec 19, 9:12 PM"); assert.equal(late.tag, "clearing");
assert.equal(out.lines.find((l) => /under control/.test(l.text) && !l.tlr).call_id, "951", "a saved line gets the pulled call's ID");
assert.equal(out.lines.filter((l) => /under control/.test(l.text)).length, 1, "no duplicate");
assert.ok(!out.lines.some((l) => /Sheriff/.test(l.channel)), "law stays off");
[st, out] = await rv("reel/window", { id: d.id, chans: { "9/13": true } }); assert.equal(st, 200);
[st, out] = await rv("reel?id=" + d.id);
assert.ok(out.lines.some((l) => /Other Fire Ops/.test(l.channel)), "a channel turned on"); assert.ok(out.lines.some((l) => l.tlr), "the window is kept");
[st, out] = await rv("reel/window", { id: d.id, from: et(20, 30), to: et(21, 30) });
[st, out] = await rv("reel?id=" + d.id);
assert.ok(!out.lines.some((l) => /structure fire on Example Road/.test(l.text)), "lines before the window are left out");
sq.prepare("UPDATE items SET created_at = ? WHERE kind = 'context'").run(now);
[st, out] = await rv("reel/window", { id: d.id, reset: true });
[st, out] = await rv("reel?id=" + d.id); assert.equal(out.window.custom, false); assert.equal(out.lines.length, 5, "the four lines plus the tone-out saved since");
delete env.TLR_HOST; delete env.TLR_API_KEY;
delete env.REEL_WORKER;
[st, out] = await rv("post?id=" + d.id); assert.equal(out.reels, false);
[st, out] = await rv("reel?id=" + d.id); assert.equal(st, 400);
console.log("reels ok");

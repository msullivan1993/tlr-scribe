/**
 * TLR Scribe: ThinLine Radio companion agent (Cloudflare Worker)
 * https://github.com/msullivan1993/tlr-scribe  ·  PolyForm Shield 1.0.0
 * Works with ThinLine Radio's public API. The profile (public safety, railroad...) lives in the
 * instance repo's rules; this Worker is the same for every profile.
 *
 * ThinLine alerts + transcripts --> this Worker --> D1 --> Claude tasks (Scribe connector)
 *                                              --> /review page --> Facebook Page (Graph API)
 *
 * Deploy: paste into the dashboard, `npx wrangler deploy -c local/wrangler.toml`, or auto-deploy from GitHub
 * (Workers Builds; docs/SETUP.md, step 2 C).
 *
 * Routes
 *   POST /          ThinLine "custom" alert webhook. Header X-Webhook-Secret = TLR_SECRET.
 *                   The alert is saved in D1 and wakes the Claude task.
 *   POST /mcp       Scribe connector for the Claude tasks (Authorization: Bearer MCP_SECRET).
 *   GET  /review    Draft review page (Cloudflare Access). /review/api is its API.
 *   GET  /review/setup  Setup check: bindings, secrets, what the ThinLine key can do and hear, talkgroup changes.
 *   GET  /status    Status report for monitors (header X-Status-Secret: STATUS_SECRET, or TLR_SECRET if unset; never
 *                   in the address). People see it on /review/setup, linked from the Settings tab.
 *                   GET /privacy: privacy page for the Meta app.
 *   GET  /          Health check, returns "ok".
 *
 * Bindings
 *   DB (or WAKELOCK)    D1 database: alerts, radio batches, incidents, run logs, posts, corrections, learned radio IDs.
 *                       Tables are created automatically. Required.
 *   SEEN                KV namespace: poller cursors, wake timing, notice de-dupe. Required.
 *
 * Secrets
 *   TLR_SECRET          Entered in ThinLine's webhook "secret" field.
 *   TLR_API_KEY         ThinLine tlr_... key with the Transcripts capability (poller).
 *   MCP_SECRET          Turns on the Scribe connector. In claude.ai add it as a custom connector with the URL
 *                       https://<worker>/mcp/<MCP_SECRET> (claude.ai sends no custom headers); platforms that
 *                       send headers can use /mcp with Authorization: Bearer <MCP_SECRET>. Attach it to both tasks.
 *   CLAUDE_FIRE_URL / CLAUDE_FIRE_TOKEN  API trigger of the main scheduled task.
 *   CLAUDE_FIRE_URL_BACKUP / CLAUDE_FIRE_TOKEN_BACKUP  (optional) API trigger of a BACKUP main task, on a second
 *                       Claude account. Wakes go there when the main account's trigger refuses a wake or a woken run
 *                       never starts (out of usage), for BACKUP_HOLD_MINUTES; AI_ACCOUNT picks auto, primary or backup.
 *   MCP_SECRET_BACKUP   (optional) a second connector secret for the backup account's connector
 *                       (https://<worker>/mcp/<MCP_SECRET_BACKUP>), so it can be revoked on its own.
 *   CLAUDE_FIRE_URL_LIGHT / CLAUDE_FIRE_TOKEN_LIGHT  (optional) API trigger of the light (Haiku) task.
 *                       Routine radio wakes with no ongoing incident go there; alerts, urgent traffic and
 *                       ongoing incidents go to the main task. A light run that needs the main task writes
 *                       "ESCALATE:" in its run log.
 *   FB_PAGE_ID, FB_PAGE_TOKEN  The Facebook Page and its Page access token (never-expiring Page token).
 *   FB_PAGE_TOKEN_<NAME> (optional) Page token of each extra Page named in FB_PAGES (see "More Pages" below).
 *   PUBLER_KEY          (optional) Publer API key, only with PUBLISHER=publer (docs/PUBLISHING.md).
 *   IMAGE_KEY           The image Worker's key (the Worker builds map image URLs itself).
 *   PUSHOVER_TOKEN, PUSHOVER_USER  (optional) push notices for new drafts, urgent changes and posts.
 *   DISCORD_WEBHOOK_URL (optional) Discord channel for drafts, posts and run logs; split them with
 *                       DISCORD_WEBHOOK_DRAFTS, DISCORD_WEBHOOK_UPDATES (edits; default the drafts one),
 *                       DISCORD_WEBHOOK_POSTS and DISCORD_WEBHOOK_LOG.
 *   REVIEW_TOKEN        (optional) login without Cloudflare Access, for testing: open /review?token=<REVIEW_TOKEN> once.
 *                       Ignored once ACCESS_TEAM/ACCESS_AUD are set, unless REVIEW_TOKEN_FALLBACK=on.
 *   STATUS_SECRET       (optional) secret for /status (default: TLR_SECRET).
 *   SETTINGS_KEY        (optional) 32+ random characters: encrypts secrets saved on the review page's ⚙️ Settings tab.
 *                       To change it: old key in SETTINGS_KEY_OLD, new key in SETTINGS_KEY; the cron re-encrypts, then
 *                       delete SETTINGS_KEY_OLD (docs/SETTINGS.md).
 *
 * Settings panel: most variables below can also be set on the review page's ⚙️ Settings tab (stored in D1, laid over
 * these at the start of every request; a panel value wins). SETTINGS_LOCK (comma-separated names) keeps settings on their
 * Cloudflare values; SETTINGS_PANEL=off ignores the panel. Settings that guard the Worker stay Cloudflare-only.
 * COVERAGE_COUNTIES   ("Boyd County, KY; Scioto County, OH") your counties; weather checks use them when WX_COUNTIES is empty.
 *
 * Variables (type "Text")
 *   --- Alerts ---
 *   SEVERITIES          Only keep these alert severities, e.g. "critical,warning". Empty = all.
 *   TALKGROUPS          Only keep webhook alerts on these talkgroups (same forms as POLL_TALKGROUPS). Empty = use
 *                       POLL_TALKGROUPS, so one list (e.g. whole systems "21019/*") narrows webhook and poller alike.
 *   PREFIX, MAX_CHARS, INCLUDE_TRANSCRIPT  How the alert text stored for the task is built.
 *                       Defaults "🚨", 280, true.
 *   TIMEZONE            Time zone of the times in posts and notices. Default "America/New_York".
 *   WAKE_EVERY_MINUTES  Wake Claude at most this often; alerts in between are batched. Default 3.
 *   WAKE_FIXED_MINUTES  FIXED-TIME RUNS to save usage: wake Claude only on clock slots of this many
 *                       minutes (15 = :00/:15/:30/:45; use a divisor of 60, or 60), once per slot, only when
 *                       work is waiting. Busy periods no longer chain runs back to back: leftover work waits
 *                       for the next slot. Unset or 0 = the usual event-driven wakes. Minimum 5.
 *   WAKE_FIXED_URGENT_MINUTES  With WAKE_FIXED_MINUTES, urgent alerts (structure fire, entrapment, shooting...
 *                       see URGENT_ALERT), strong radio lines (URGENT_CONTEXT: shots fired, working fire...) and
 *                       light-run escalations still wake within this long. Plain keyword traffic waits for the slot.
 *                       Default 3; 0 = they wait for the slot too.
 *   WAKE_FIXED_CATCHUP_MINUTES  With WAKE_FIXED_MINUTES: when a run log arrives and the oldest waiting item
 *                       has already waited this long, the next run starts at once instead of at the next slot
 *                       (busy hours otherwise build a backlog that grows by the hour). Default: the slot length;
 *                       0 = always wait for the slot.
 *   ALERT_URGENT_FIRE_MINUTES  Alerts with an urgent word (structure fire, entrapment, water rescue,
 *                       shooting... see URGENT_ALERT) wake Claude within this long instead. Default 3.
 *                       ALERT_URGENT=off disables; ALERT_URGENT_WORDS (regex) replaces the word list.
 *   PAGE_FIRST_WORDS    Regex that replaces PAGE_FIRST: pages with these words (crash, fire) are read before other
 *                       waiting traffic. Sets the order only; it never wakes a run.
 *   MAX_RUN_MINUTES     A run counts as in progress until its run log arrives, or this long. Default 15.
 *   RUN_MAX_ITEMS       Most alerts plus radio batches one run takes (custody lines for an open shooting, urgent alerts, then crash and fire pages first; tones-only alerts with no
 *                       readable transcript ride along without counting). Work still waiting
 *                       when its run log arrives starts the next run at once. Default 15.
 *   --- Backup transcript poller (catches alerts the webhook missed) ---
 *   POLL                "on" to enable (runs with the cron trigger "* * * * *").
 *   TLR_HOST            Your ThinLine address, e.g. https://scanner.example.com
 *   POLL_TALKGROUPS     Talkgroups to watch, comma-separated: labels, talkgroup refs, "<system ref>/<talkgroup ref>"
 *                       pairs ("21111/41") or whole systems ("21111/*"). Default: every channel.
 *   POLL_KEYWORDS       Words/phrases that make a transcript an alert. Default: DEFAULT_POLL_KEYWORDS.
 *   POLL_LOOKBACK_MINUTES  How far back each check looks. Default 20.
 *   TONE_WAIT_MINUTES   A webhook alert sent on the tones, before its transcript exists, waits this long for the
 *                       transcript (saved as soon as it arrives); after that it is saved as tones-only. Default 2.
 *                       Needs POLL=on, KV and D1.
 *   POLL_MAX_PAGES      Max 200-call pages per check. Default 8.
 *   CORRECTION_WINDOW_MINUTES  Pass on transcripts corrected in TLR up to this long after. Default 45.
 *   JUNK_PHRASES        Extra Whisper hallucinations to drop, comma-separated, each matched as the
 *                       whole transcript. Built-in list in junkReason().
 *   TALKGROUP_CHECK     "off" stops the daily check of ThinLine's talkgroup list (ThinLine 26.12.01+). On by default
 *                       when TLR_HOST and TLR_API_KEY are set: new, renamed and removed talkgroups go to /status,
 *                       /review/setup and the Discord log channel. TALKGROUP_CHECK_HOURS: how often (default 24).
 *   --- Radio IDs (learned labels for 🆔 radio IDs; needs POLL and D1; see "RADIO IDs" below) ---
 *   RADIO_LEARN         "off" stops learning and labelling. Default on.
 *   RADIO_UNIT_LABELS   "on" sends learned unit labels ("~Medic 5") to the bot. Default off: they show on the review
 *                       page's Radios tab only (shadow mode). Learned dispatch labels ("~Dispatch") always go to the bot.
 *   RADIO_EVERY_MINUTES (5), RADIO_HALF_LIFE_DAYS (7)  How often new transcripts are counted; how fast old counts fade.
 *   --- Context (other radio traffic during active incidents; needs POLL) ---
 *   CONTEXT             "on" to save radio traffic batches while an incident is active (an alert within
 *                       CONTEXT_WINDOW_MINUTES); "always" to save all traffic, alert or not (railroad).
 *   CONTEXT_TALKGROUPS  Channels used for context, comma-separated, same forms as POLL_TALKGROUPS. Default: every channel.
 *                       A busy feed that brings more than CONTEXT_MAX_LINES new lines is saved as up to
 *                       CONTEXT_CATCHUP_BATCHES batches at once (default 4), and bundles again the next minute.
 *   NEARBY_ALERTS       "on"/"off": each new radio batch in get_work lists the recent alerts on its systems heard
 *                       during it (NEARBY_ALERT_MINUTES before its first line, default 15, to 5 after its last), so
 *                       an alert read before its follow-up traffic arrived is read again with it. Default on with
 *                       CONTEXT=always.
 *   SAME_NUMBER         "off" to stop get_work adding same_number_earlier: earlier lines (SAME_NUMBER_MINUTES, default
 *                       90) on the same system that say a new item's house number, so a clear page an earlier run
 *                       skipped is read with the garbled one being drafted. Default on.
 *   OUTCOME_LINES       "off" to stop get_work adding outcome_lines to incidents: lines heard in the incident's county
 *                       since its dispatch that sound like how it ended (no injuries, a refusal, a road reopened, units
 *                       clear), and for an incident on a road whose title gives only a range, a block or a road, a unit's
 *                       line naming a cross road ("AT THE MOUTH OF 28TH STREET").
 *                       Until the bot settles them (outcomes_checked) the incident can't time out or end.
 *                       Default on; only for incidents whose title names a county.
 *   CONTEXT_WINDOW_MINUTES (60), CONTEXT_MIN_WORDS (6), CONTEXT_MAX_LINES (60),
 *   CONTEXT_EVERY_MINUTES (5), CONTEXT_FIRE_EVERY_MINUTES (30)  Batching and wake timing.
 *   CONTEXT_URGENT_FIRE_MINUTES  Traffic with an incident keyword wakes Claude within this long. Default 2.
 *   CONTEXT_FOLLOW_MINUTES  For this long after an alert (default 20), a line that gives an address, a
 *                       route or a mile marker on the same system (EMS and law pages often carry the
 *                       address the fire page lacked), or on a state police system, is bundled and
 *                       wakes Claude like urgent traffic. 0 turns it off.
 *                       CONTEXT_URGENT=off disables; CONTEXT_URGENT_WORDS (regex) replaces the word list.
 *   HOT_MINUTES         After any draft/post change, use the _HOT timings for this long. Default 60.
 *   CONTEXT_EVERY_MINUTES_HOT (2), CONTEXT_FIRE_EVERY_MINUTES_HOT (3)
 *   ACTIVE_FIRE_EVERY_MINUTES  While an incident is ongoing, context wakes at most this far apart. Default 2 (also the radio batch interval while an incident is ongoing).
 *   ACTIVE_IDLE_MINUTES An ongoing incident stops speeding things up after this long unchanged. Default 90.
 *   --- Weather (NWS watches/warnings) ---
 *   WEATHER             "off" to stop checking. Default on.
 *   WX_COUNTIES         NWS UGC county codes with names, e.g. "KYC019=Boyd County, KY;KYC089=Greenup County, KY".
 *                       Empty = no weather checks.
 *   WX_EVERY_MINUTES    Default 5 (2 while WX_POST is on). WX_USER_AGENT: contact string NWS asks for.
 *   --- Power outages (utility outage maps) ---
 *   OUTAGE_MAPS         "Kentucky Power=kubra:<stormcenter id>/<view id>; Big Sandy RECC=touchstone:KY:https://outagemap.bigsandyrecc.com;
 *                       Buckeye Rural=coop:OH:buckeyerec"
 *                       Customers out per covered county (COVERAGE_COUNTIES) every OUTAGE_EVERY_MINUTES (5), as get_work
 *                       power_outages. OUTAGE_JUMP_PERCENT (2): a rise of this share of a county's customers over its
 *                       usual count marks it JUMP, for the bot to tie to a radio incident. Empty = off. Errors skip that map quietly.
 *   WX_POST             "off" (default), "draft" or "auto": the Worker posts official NWS alerts itself, cleaned up
 *                       (NWS ALERT POSTS). WX_POST_EVENTS: which (default Tornado/Severe Thunderstorm Watch and
 *                       Warning, Flash Flood and Flood Warning; never Special Weather Statements).
 *                       WX_POST_MAX_PER_HOUR (10), WX_POST_FOOTER.
 *   --- Review page and Facebook ---
 *   REVIEW_URL          Where the review page is reached (links in notices),
 *                       e.g. https://review.example.com
 *   ACCESS_TEAM, ACCESS_AUD  Cloudflare Access team name and the application's audience tag.
 *   REVIEW_EMAILS       Optional comma-separated emails allowed in (on top of Access's own policy).
 *   FB_API_VERSION      Graph API version. Default v25.0.
 *   --- More Pages (optional; one Worker posting to several Pages of the same Meta app, by county) ---
 *   FB_PAGES            Names of the extra Pages, e.g. "SEOH" or "SEOH, NORTH". For each NAME: FB_PAGE_ID_<NAME>,
 *                       the secret FB_PAGE_TOKEN_<NAME>, FB_PAGE_COUNTIES_<NAME> ("Scioto County, OH; Gallia County, OH",
 *                       matched against the post's first line) and optionally FB_PAGE_TITLE_<NAME> and
 *                       FB_PAGE_AREA_<NAME> ("southeast Ohio": the area named in a share's "Follow ... for more incident reports from across" line).
 *   FB_PAGE_COUNTIES    The main Page's counties, same form. Empty = every post no extra Page takes.
 *   FB_PAGE_TITLE       The main Page's name on the review page (default PAGE_NAME).
 *                       A post is published in full on EVERY Page whose counties are in its first line; live updates edit
 *                       every copy (a copy edited on Facebook is left alone for the bot). A post no Page lists goes to the
 *                       main Page. A failed copy never fails the publish: it is retried up to 3 times and shown on /review.
 *                       Auto-post limits (AUTO_POST_COUNTIES, caps) count a post once, however many Pages it reaches.
 *   MAIN_SHARE          "auto": an auto-post published only on an extra Page is shared on the main Page once it is one
 *                       of MAIN_SHARE_TYPES (at most MAIN_SHARE_MAX_PER_DAY, default 6). Default off: only the review
 *                       page's "Share to" button shares. MAIN_SHARE_TAG "on" @mentions the other Page in the share.
 *   PUBLISHER           "facebook" (default: straight to the Page with FB_PAGE_ID/FB_PAGE_TOKEN) or "publer"
 *                       (through Publer: PUBLER_KEY secret, PUBLER_WORKSPACE, PUBLER_ACCOUNTS comma-separated
 *                       account ids, PUBLER_DAILY_LIMIT = your plan's posts per page per day, default 24).
 *                       Read docs/PUBLISHING.md for the drawbacks first.
 *   IMAGE_BASE          Your image Worker's map URL, e.g. https://<name>.<account>.workers.dev/map.png
 *                       (images are off until IMAGE_BASE and IMAGE_KEY are set).
 *   IMAGE_MAP           "off" draws post images with no map: a 1.91:1 banner with the text and logo, the widest shape
 *                       Facebook's phone feed shows whole. Default on. The map point is still looked up and still required for auto-posts.
 *                       "none" posts text only: no image is attached to anything published (Facebook or Publer), while the
 *                       map point is still looked up and still required for auto-posts (IMAGE_BASE + IMAGE_KEY stay set).
 *                       The review page shows the map only on the Fix screen, as a location check.
 *                       Takes effect for everything published (and every review-page preview) after the change.
 *   FB_LINK_COMMENT     "on" moves the post's last line, when it starts with 🎧 (the footer's link line), out of the
 *                       Facebook post and into a Page comment posted right after it. Another value is the start of
 *                       the line to move. Default off. FB_LINK_COMMENT_TEXT: the comment's text instead of that line.
 *                       The stored text keeps the line; live edits keep each post the way it was published. Needs
 *                       pages_manage_engagement on the Page token. A failed comment doesn't fail the publish. Facebook only (not Publer).
 *   IMAGE_SHAPE         "tall" draws post images 4:5 portrait (1080x1350 layout, the shape phone feeds show largest);
 *                       with IMAGE_MAP=off too, a square text card (lines on top, logo centred below). Default square.
 *   FB_PHOTO_MODE       "attach" (default): the map is uploaded unpublished and posted attached, so a redrawn image is
 *                       swapped on the live post (bot or review page) and checked on Facebook. "photo": the older photo
 *                       post, which can't be swapped. Posts published before attach mode keep their photo either way.
 *   IMAGE_WORKER        (optional binding, not a variable) a Service binding to the image Worker; lookups then go straight to it.
 *   CAMERA_IMAGES       "on": an Ohio post whose map point is next to an ODOT traffic camera (OHGO) on the same road shows
 *                       that camera's picture in place of the map (see TRAFFIC CAMERAS below). Default off.
 *                       CAMERA_DISTANCE (300 m), CAMERA_MAX_AGE_MINUTES (180), OHGO_API_KEY (optional secret).
 *   STALE_DRAFT_HOURS   Drafts untouched this long expire. Default 12.
 *   --- Safety limits (enforced by the Worker, whatever the agent does) ---
 *   AUTO_POST           "on" to allow scheduled auto-posts at all. Default off: auto-posts become drafts.
 *   AUTO_POST_DELAY_MINUTES  Minimum delay before an auto-post publishes. Default 5.
 *                       With map images set up (IMAGE_BASE + IMAGE_KEY), a map image is REQUIRED: an auto-post with
 *                       no saved map point when it comes due becomes a draft instead (no switch turns this off).
 *   AUTO_POST_MAX_PER_HOUR (6), AUTO_POST_MAX_PER_DAY (30)  Over the cap, a due auto-post becomes a draft.
 *                       Both are doubled while the storm tracker is ACTIVE.
 *   AUTO_POST_MAX_AGE_MINUTES (60)  An incident first seen longer ago than this never auto-posts (stays a draft).
 *   DUPLICATE_POST_MINUTES (30)  post_create refuses a second post for the same kind of call on the same road and county this soon after the first (0 = off).
 *   AUTO_POST_DRAFT_ONLY_COUNTIES  Counties never auto-posted, separated by ";" ("Raleigh County, WV; Adams County, OH"),
 *                       matched against the post's first line. Default none.
 *   AUTO_POST_COUNTIES  The opposite: when set (same form), ONLY these counties may auto-post; every other county stays a
 *                       draft. Default empty = no limit. Every auto-post is also checked, when
 *                       it is scheduled and again when it is due, for death, LOCKED-topic and phone-number wording
 *                       (autoPostHold); a match keeps it a draft for the owner.
 *   LIVE_EDIT_MAX_ADD (700), LIVE_EDIT_MAX_REMOVE (400, or 20% of the post)  How much one agent edit may
 *                       change a published post; the footer and header emoji must stay. Every live edit is
 *                       announced in Discord and pushed to Pushover (PUSHOVER_LIVE_EDIT_PRIORITY, 0).
 *   LIVE_TIMEOUT_HOURS (3)  A live post quiet this long is never closed by the timeout sweep (the bot is refused).
 *   LIVE_EDIT_MAX_PER_HOUR (3), LIVE_EDIT_TOTAL_ADD (1500), LIVE_EDIT_TOTAL_REMOVE (600, or 35%)  Limits over
 *                       all the bot's edits to one live post: per hour, and in total since a person last
 *                       approved its text (the published version or the owner's latest edit).
 *                       A storm roundup gets twice each one-edit size limit and three times the edits per hour;
 *                       the two totals do not apply to it (only Facebook's own length limit does).
 *   PRAYERS             "on" to turn on the 🙏 prayer tracker, a just-for-fun count of "prayers" comments on your
 *                       posts (needs pages_read_user_content). Default off: no tab, no Facebook comment reads.
 *   PRAYER_EVERY_MINUTES (15), PRAYER_DAYS (3)  How often it checks and how far back posts are recounted.
 *   DISCORD_WEBHOOK_PRAYERS  (secret, optional) a channel where ONE "🙏 Prayers Count" message is kept up to date.
 *   INSIGHTS            "off" stops the 📊 post stats: Facebook views, unique viewers, reactions, comments, shares, clicks
 *                       and Content Monetization earnings for the posts this Worker published, with each post's image
 *                       variant and link-comment use recorded, on the review page's 📊 tab and the post_stats connector
 *                       tool. Default on with Facebook (needs read_insights and pages_read_engagement). Read-only.
 *   INSIGHTS_EVERY_MINUTES (15), INSIGHTS_BATCH (8), INSIGHTS_DAYS (7)  How often due posts are read, how many per
 *                       check, and the age of a post's last read (first at 45 min, every 2 h to 12 h, every 6 h to 48 h, then daily).
 *   D1_KEEP_DAYS        Days to keep alerts and batches. Default 3. CLEANUP_MINUTE: minute of the hour it runs (30).
 *   SYMBOL_PATTERN      Regex for train symbols the traffic_search connector tool lists besides the built-in letter +
 *                       3 digits + origin day ("M57409"), matched on joined-up text, e.g. "\\b(J1[0-9]A|JXTR|C3[0-9]A)\\b".
 *   PROMO               Promo line(s) for the alert text, separated by "||". Default off.
 *   HASHTAGS            Hashtags appended to the stored alert text. Default none.
 *   PRIVACY_NAME, PRIVACY_EMAIL  Name and contact shown on the /privacy page (Meta app requirement).
 *   PAGE_NAME           Your page's name: review page, privacy page and notices. Default "TLR Scribe".
 *   DISCORD_USERNAME    Name the Discord webhooks post as. Default: PAGE_NAME.
 *   --- Notices ---
 *   PUSHOVER_SOUND, PUSHOVER_PRIORITY (0), PUSHOVER_AUTO_PRIORITY (0), PUSHOVER_URGENT_PRIORITY (1)
 *                       New drafts and auto-posts push; routine updates go to Discord only. An auto-post's
 *                       push uses PUSHOVER_AUTO_PRIORITY even when the incident is urgent, and links straight to
 *                       the post, where "Hold as draft" stops it.
 *   NOTIFY_UPDATES      "off" to skip Discord notices for draft and live-post updates.
 *   NOTIFY_URGENT_TYPES / NOTIFY_URGENT_UPDATES  Optional regex overrides for what counts as urgent.
 */


// TIMEZONE: the zone of every time the Worker writes (posts, notices, run logs, weather). Set from env at the start of
// each request and cron run; an unknown zone falls back to Eastern.
const DEFAULT_ZONE = "America/New_York";
let ZONE = DEFAULT_ZONE;
function setZone(env) {
  const z = String((env && env.TIMEZONE) || "").trim();
  try { if (z) new Intl.DateTimeFormat("en-US", { timeZone: z }); ZONE = z || DEFAULT_ZONE; } catch { ZONE = DEFAULT_ZONE; }
}

export default {
  // Cron Trigger "* * * * *": poller, wakes, weather, run-log notices, D1 cleanup, due auto-posts.
  async scheduled(event, cfEnv, ctx) {
    ctx.waitUntil((async () => {
      const env = await withSettings(cfEnv); // values saved on the review page's Settings tab
      loadJunkPhrases(env); setZone(env);
      await Promise.all([
        pollTranscripts(env, ctx)
          .catch((e) => console.error("poll error", e && e.stack ? e.stack : e))
          .then(() => checkRunStarted(env)).catch((e) => console.error("run start check error", e))
          .then(() => flushPendingWake(env))
          .catch((e) => console.error("wake error", e)),
        notifyRunlogs(env).catch((e) => console.error("notify error", e && e.stack ? e.stack : e)),
        weatherCheck(env).catch((e) => console.error("weather error", e && e.stack ? e.stack : e)),
        outageCheck(env).catch((e) => console.error("outage check error", e && e.stack ? e.stack : e)),
        d1Cleanup(env).catch((e) => console.error("d1 cleanup error", e && e.stack ? e.stack : e)),
        postsCron(env).catch((e) => console.error("posts cron error", e && e.stack ? e.stack : e)),
        talkgroupCheck(env).catch((e) => console.error("talkgroup check error", e && e.stack ? e.stack : e)),
        prayerCheck(env).catch((e) => console.error("prayer check error", e && e.stack ? e.stack : e))
          .then(() => prayerBackfill(env)).catch((e) => console.error("prayer scan error", e && e.stack ? e.stack : e)),
        insightsCheck(env).catch((e) => console.error("post stats error", e && e.stack ? e.stack : e)),
        cameraAutoGrab(env).catch((e) => console.error("camera auto grab error", e && e.stack ? e.stack : e)),
        rotateSettings(env).catch((e) => console.error("settings key rotation error", e && e.stack ? e.stack : e)),
      ]);
    })());
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!(request.method === "GET" && url.pathname === "/")) env = await withSettings(env); // review page Settings tab
    loadJunkPhrases(env); setZone(env);

    try {
      if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) {
        return await handleMcp(request, url, env);
      }
      if (url.pathname === "/review" || url.pathname.startsWith("/review/")) {
        return await handleReview(request, url, env, ctx);
      }
      if (request.method === "GET" && (url.pathname === "/privacy" || url.pathname === "/data-deletion")) {
        return privacyPage(env);
      }
      if (request.method === "GET" && url.pathname === "/status") {
        return await handleStatus(request, url, env, ctx);
      }
      if (request.method === "GET") {
        return text("ok");
      }
      if (request.method === "POST") {
        return await handleAlert(request, url, env, ctx);
      }
      return text("method not allowed", 405);
    } catch (err) {
      console.error("relay error", err && err.stack ? err.stack : err);
      return json({ ok: false, error: "internal error (see the Worker logs)" }, 500);
    }
  },
};

// ---------------------------------------------------------------------------
// POST /  — ThinLine alert -> saved in D1, Claude woken
// ---------------------------------------------------------------------------
async function handleAlert(request, url, env, ctx) {
  requireEnv(env, ["TLR_SECRET"]);

  if (!(await secretMatches(request.headers.get("X-Webhook-Secret"), env.TLR_SECRET))) {
    return json({ ok: false, error: "bad or missing X-Webhook-Secret" }, 403);
  }

  let alert;
  try {
    alert = await request.json();
  } catch {
    return json({ ok: false, error: "body is not JSON" }, 400);
  }

  if (!alert || typeof alert !== "object") return json({ ok: false, error: "body is not a JSON object" }, 400);
  const meta = alert.metadata || {};

  // Filters
  const severities = list(env.SEVERITIES);
  if (severities.length && !severities.includes(String(alert.severity || "").toLowerCase())) {
    return json({ ok: true, skipped: `severity "${alert.severity}" not in SEVERITIES` });
  }
  // TALKGROUPS, or else POLL_TALKGROUPS, so one list narrows webhook and poller alike (same forms:
  // labels, talkgroup refs, "system/talkgroup" pairs, whole systems "system/*").
  const ownTgs = list(env.TALKGROUPS);
  const talkgroups = ownTgs.length ? ownTgs : list(env.POLL_TALKGROUPS ?? DEFAULT_POLL_TALKGROUPS);
  if (talkgroups.length && !tgListHas(talkgroups, { talkgroupLabel: meta.talkgroupLabel, talkgroupName: meta.talkgroupName, talkgroupRef: meta.talkgroupRef, systemRef: meta.systemRef })) {
    return json({ ok: true, skipped: `talkgroup "${meta.talkgroupLabel || meta.talkgroupRef}" not in ${ownTgs.length ? "TALKGROUPS" : "POLL_TALKGROUPS"}` });
  }

  const callId = meta.callId;
  if (await alreadySeen(env, callId)) {
    console.log("webhook: call already saved (by the transcript poller), skipping", callId);
    return json({ ok: true, skipped: `call ${callId} already saved` });
  }

  // ThinLine often fires the alert on the tones, before the call is transcribed. Saving it now
  // would give Claude an empty alert and mark the call as done, so the transcript would never
  // arrive. Instead remember it: the poller saves it as soon as the transcript exists, or after
  // TONE_WAIT_MINUTES (default 2) as a tones-only alert so the page is never lost.
  // (Check the raw text: the "unreadable" label below must not hide an empty transcript.)
  const webhookJunk = junkReason(alert.transcription);
  const noTextYet = webhookJunk === "empty" || webhookJunk === "tone placeholder";
  if (noTextYet && callId != null && canWaitForTranscript(env)) {
    await deferTone(env, callId, alert, meta);
    await noteAlert(env);
    console.log("webhook: alert has no transcript yet; waiting for it via the poller", callId, meta.talkgroupLabel);
    return json({ ok: true, deferred: `call ${callId} has no transcript yet; the poller will save it` });
  }
  const rawTranscript = alert.transcription;
  if (webhookJunk) alert.transcription = `(tones were sent, but the transcript was unreadable: ${webhookJunk})`;

  const saved = await saveAlert(alert, env);
  if (saved.skipped) return json({ ok: true, skipped: saved.skipped });

  if (!saved.ok && callId != null && canWaitForTranscript(env)) {
    // The database refused: hand the call to the poller, which saves it next minute.
    await deferTone(env, callId, alert, meta, 0).catch((e) => console.error("webhook: could not hand the call to the poller", String(e)));
    await noteAlert(env);
    console.warn("webhook: the alert was not saved; the poller will retry it", callId, saved.status);
  }
  if (saved.ok) {
    await markSeen(env, callId, "webhook");
    await noteAlert(env, meta.systemLabel);
    // Remember ThinLine's own text (not our "unreadable" label), so a later bundle doesn't take it for a correction.
    await rememberSent(env, [{ callId, transcript: rawTranscript, timestamp: alert.timestamp }]).catch(() => {});
  }

  // Wake Claude's scheduled task (batched: at most once every WAKE_EVERY_MINUTES).
  if (saved.ok) {
    const urgent = alertUrgent(env, alert);
    const wake = requestWake(env, `${urgent ? "URGENT " : ""}alert on ${meta.talkgroupLabel || "unknown talkgroup"}`, urgent ? alertUrgentGap(env) : undefined, false, urgent).catch((e) => console.error("claude fire failed", e));
    if (ctx && ctx.waitUntil) ctx.waitUntil(wake);
    else await wake;
  }

  return json({ ok: saved.ok, saved: saved.text }, saved.ok ? 200 : 503);
}

// Builds the alert text and saves it in D1 for the next run.
async function saveAlert(alert, env) {
  const m = alert.metadata;
  if (m && Array.isArray(m.units) && m.units.length) {
    const [c] = await radioLabelCalls(env, [{ systemRef: m.systemRef, talkgroupRef: m.talkgroupRef, units: m.units }]);
    alert = { ...alert, metadata: { ...m, units: c.units } };
  }
  let postText = buildText(alert, env);
  if (!postText.trim()) return { skipped: "nothing to save (empty message)" };
  // Urgent alerts (structure fire, entrapment, shooting...) are stored urgent, so get_work hands them out ahead of
  // older traffic and urgent radio batches; before, only batches were marked and a fire page could wait behind them.
  const d1 = await storeItem(env, "alert", { callId: (alert.metadata || {}).callId, body: postText, firstTs: alert.timestamp, urgent: alertUrgent(env, alert) });
  if (!d1.ok) console.error("alert: could not save to D1", (alert.metadata || {}).callId);
  return d1.ok ? { ok: true, status: 200, text: d1.duplicate ? "already saved" : `saved as ${d1.id}` } : { ok: false, status: 503, text: "D1 save failed" };
}

// ---------------------------------------------------------------------------
// Backup: poll ThinLine transcripts for alerts the webhook missed
// (e.g. ThinLine's per-talkgroup alert cooldown skips the webhook).
// ---------------------------------------------------------------------------
async function alreadySeen(env, callId) {
  if (!env.SEEN || callId == null) return false;
  const v = await env.SEEN.get(`call:${callId}`);
  return v != null && v !== "webhook-notext"; // a tone alert with no transcript yet is still open
}

async function markSeen(env, callId, source) {
  if (!env.SEEN || callId == null) return;
  await env.SEEN.put(`call:${callId}`, source, { expirationTtl: 3 * 86400 });
}

// TONE-FIRST ALERTS: calls the webhook sent before their transcript existed wait in D1 (pending_tones)
// until the poller finds the transcript, or TONE_WAIT_MINUTES pass and it is saved as tones-only.
// Needs the poller (POLL=on), KV (the call marker) and D1 (the waiting list, read once a minute).
function canWaitForTranscript(env) { return !!(env.SEEN && dbOf(env) && String(env.POLL || "").toLowerCase() === "on"); }
function toneWaitMs(env) { const m = Number(env.TONE_WAIT_MINUTES ?? 2); return (Number.isFinite(m) && m >= 0 ? Math.min(m, 30) : 2) * 60000; }
async function deferTone(env, callId, alert, meta, waitFrom = Date.now()) {
  await markSeen(env, callId, "webhook-notext");
  const data = { message: alert.message || "", toneSetName: meta.toneSetName || "", alertType: meta.alertType || "", timestamp: alert.timestamp || Date.now(),
    systemLabel: meta.systemLabel || "", talkgroupLabel: meta.talkgroupLabel || "", systemRef: meta.systemRef ?? null, talkgroupRef: meta.talkgroupRef ?? null,
    transcript: String(alert.transcription || "") };
  const db = await store(env);
  // at = when the wait started; 0 = no wait (a save the database refused: retry next minute).
  await db.prepare("INSERT OR REPLACE INTO pending_tones (call_id, at, data) VALUES (?1, ?2, ?3)").bind(String(callId), waitFrom, JSON.stringify(data)).run();
}
async function pendingTones(env) {
  const db = await store(env);
  if (!db) return new Map();
  await db.prepare("DELETE FROM pending_tones WHERE at > 0 AND at < ?1").bind(Date.now() - 6 * 3600000).run();
  const r = await db.prepare("SELECT call_id, at, data FROM pending_tones ORDER BY at LIMIT 200").all();
  return new Map((r.results || []).map((x) => [String(x.call_id), { at: Number(x.at), data: safeParse(x.data || "{}") || {} }]));
}
async function donePendingTone(env, callId) {
  const db = await store(env);
  if (db) await db.prepare("DELETE FROM pending_tones WHERE call_id = ?1").bind(String(callId)).run();
}

async function pollTranscripts(env, ctx) {
  if (String(env.POLL || "").toLowerCase() !== "on") return { skipped: "POLL is not on" };
  if (!env.SEEN) {
    console.log("poll: no SEEN KV binding, so the poller is off (it would create duplicates)");
    return { skipped: "no SEEN KV binding" };
  }
  requireEnv(env, ["TLR_HOST", "TLR_API_KEY"]);

  const talkgroups = list(env.POLL_TALKGROUPS ?? DEFAULT_POLL_TALKGROUPS);
  const keywords = list(env.POLL_KEYWORDS ?? DEFAULT_POLL_KEYWORDS); // empty: only tone-first alerts and context
  const lookbackMin = Number(env.POLL_LOOKBACK_MINUTES || 20);

  const host = String(env.TLR_HOST).trim().replace(/\/+$/, "");
  let since = Date.now() - lookbackMin * 60000;
  // Context must not lose lines: reach back to the context cursor (at most 60 min) so a
  // backlog older than the lookback is still fetched.
  if (contextMode(env)) {
    const cursor = Number((await env.SEEN.get("ctx:cursor")) || 0);
    if (cursor) since = Math.max(Date.now() - 60 * 60000, Math.min(since, cursor + 1));
    // On bundle minutes, also look back CORRECTION_WINDOW_MINUTES so transcripts corrected in
    // TLR after they were sent can be passed on as corrections.
    const { every } = await ctxTiming(env);
    const corrWin = Number(env.CORRECTION_WINDOW_MINUTES ?? 45);
    if (corrWin > 0 && Math.floor(Date.now() / 60000) % every === 0) since = Math.min(since, Date.now() - corrWin * 60000);
  }
  // ThinLine returns newest first, at most 200 per request: page back with offset until
  // we reach "since", so busy periods don't silently drop the oldest calls.
  const results = [];
  const maxPages = Number(env.POLL_MAX_PAGES || 8);
  for (let page = 0; page < maxPages; page++) {
    const res = await fetch(`${host}/api/public/v1/transcripts?dateFrom=${since}&limit=200&offset=${page * 200}`, {
      headers: { Authorization: `Bearer ${String(env.TLR_API_KEY).trim()}`, Accept: "application/json" },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) {
      console.error("poll: ThinLine transcripts request failed", res.status, (await res.text()).slice(0, 300));
      if (!results.length) return { error: res.status };
      break;
    }
    const data = safeParse(await res.text());
    const batch = (data && data.results) || [];
    results.push(...batch);
    if (batch.length < 200) break;
    if (page === maxPages - 1) console.warn(`poll: hit POLL_MAX_PAGES (${maxPages}); oldest calls in the window were not fetched`);
  }

  // Oldest first, so items are saved in time order.
  results.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
  await radioLearn(env, results).catch((e) => console.error("radio learn error", e && e.stack ? e.stack : e));
  console.log(`poll: checked ${results.length} transcript(s) from the last ${lookbackMin} min`);
  let saved = 0, urgentSaved = 0, deferred = 0, saveBlocked = false;
  const sentNow = [];
  // Tone-first alerts waiting for their transcript: one D1 read a minute, and they are handled before the
  // talkgroup and keyword filters (the webhook already accepted them).
  const waiting = canWaitForTranscript(env) ? await pendingTones(env).catch((e) => { console.error("poll: pending tones", String(e)); return new Map(); }) : new Map();
  const waitMs = toneWaitMs(env), waitMin = Math.round(waitMs / 60000);
  const inResults = new Set(results.map((r) => String(r.callId)));
  // A waiting call ThinLine no longer lists (outside the lookback) is saved from what the webhook sent.
  for (const [id, w] of waiting) if (!inResults.has(id) && Date.now() - w.at >= waitMs) {
    const d = w.data;
    results.push({ callId: /^\d+$/.test(id) ? Number(id) : id, timestamp: d.timestamp, transcript: d.transcript || "", systemLabel: d.systemLabel, talkgroupLabel: d.talkgroupLabel, systemRef: d.systemRef, talkgroupRef: d.talkgroupRef, _stored: true });
  }
  for (const r of results) {
    const tgLabel = String(r.talkgroupLabel || r.talkgroupName || "");
    const w = r.callId != null ? waiting.get(String(r.callId)) : undefined;
    let pending = null, seenAs = null, noText = false;
    if (w) {
      seenAs = await env.SEEN.get(`call:${r.callId}`);
      if (seenAs === "webhook-notext" || seenAs == null) {
        const j = junkReason(r.transcript);
        noText = j === "empty" || j === "tone placeholder";
        if (noText && Date.now() - w.at < waitMs) continue; // still not transcribed: wait (TONE_WAIT_MINUTES)
        pending = w.data;
      } else { await donePendingTone(env, r.callId); continue; } // already saved another way
    }
    const junk = junkReason(r.transcript);
    let kw = null;
    if (!pending) {
      if (!tgListHas(talkgroups, r)) continue;
      if (junk) continue; // a hallucination that happens to contain a keyword: never an alert
      if (!(kw = findKeyword(r.transcript, keywords))) continue;
      seenAs = r.callId != null ? await env.SEEN.get(`call:${r.callId}`) : null; // only for keyword hits
      if (seenAs != null) continue;
    }
    const hit = pending ? "tone alert" : kw;
    if (saveBlocked) { deferred++; continue; } // a save failed this minute: leave the rest for next minute

    await markSeen(env, r.callId, pending ? "poll-after-tone" : "poll"); // claim first so a late webhook won't duplicate it
    const alert = {
      source: "thinline-radio-poll",
      severity: "info",
      message: (pending && pending.message) || [r.systemLabel, tgLabel].filter(Boolean).join(" / "),
      timestamp: r.timestamp,
      transcription: noText ? `(tones were sent; no transcript came through within ${waitMin} minute${waitMin === 1 ? "" : "s"})`
        : junk ? `(tones were sent, but the transcript was unreadable: ${junk})` : r.transcript,
      metadata: { callId: r.callId, systemLabel: r.systemLabel, talkgroupLabel: tgLabel, systemRef: r.systemRef, talkgroupRef: r.talkgroupRef, alertType: pending ? (pending.alertType || "tone") : "poll", toneSetName: pending ? pending.toneSetName : undefined, units: r.units },
    };
    const out = await saveAlert(alert, env);
    if (out.ok || out.skipped) { if (pending) await donePendingTone(env, r.callId).catch(() => {}); }
    if (!out.ok && !out.skipped) {
      // NEVER LOSE AN ALERT: undo the claim so the next poll (20-minute lookback) saves it.
      // Keyword lines on poll channels are kept out of context bundles, so a dropped save here
      // would mean the bot never sees the line at all.
      if (pending) {
        await markSeen(env, r.callId, "webhook-notext"); // its pending_tones row stays: retried next minute
      } else if (r.callId != null) {
        await kvDelete(env, `call:${r.callId}`);
      }
      saveBlocked = true;
      deferred++;
      console.warn(`poll: could not save call ${r.callId} on ${tgLabel} (${out.status}); will retry next minute`);
      continue;
    }
    if (out.ok) sentNow.push(r);
    if (out.ok && alertUrgent(env, alert)) urgentSaved++;
    console.log(`poll: saved missed call ${r.callId} on ${tgLabel} (keyword "${hit}")`, out.status);
    if (out.ok) saved++;
  }
  if (saved) for (const sys of new Set(sentNow.map((r) => r.systemLabel).filter(Boolean))) await noteAlert(env, sys);
  if (saved && !sentNow.some((r) => r.systemLabel)) await noteAlert(env);

  if (sentNow.length) await rememberSent(env, sentNow);

  // Context: other radio traffic while an incident is active.
  const ctxSaved = await collectContext(env, results, keywords);

  if (saved) await requestWake(env, `${saved} alert(s) caught by the transcript poller${urgentSaved ? " (URGENT)" : ""}`, urgentSaved ? alertUrgentGap(env) : undefined, false, !!urgentSaved);
  else if (ctxSaved) {
    const t = await ctxTiming(env);
    const gap = t.fireGap;
    // Routine radio traffic with no ongoing incident can go to the LIGHT task (if configured).
    const light = !lastBundleUrgent && !t.active;
    await requestWake(env, lastBundleUrgent ? "urgent context radio traffic (incident keyword)" : "new context radio traffic",
      lastBundleUrgent ? Math.min(gap, Number(env.CONTEXT_URGENT_FIRE_MINUTES ?? 2)) : gap, light,
      // FIXED-TIME RUNS: only strong words (URGENT_CONTEXT) skip the slot; a plain keyword (crash, fire...)
      // or follow-up line is on almost every busy minute and would turn the slots back into constant runs.
      fixedEvery(env) ? lastBundleStrong : !!lastBundleUrgent);
  }

  if (saved) console.log(`poll: ${saved} missed alert(s) saved`);
  if (deferred) console.log(`poll: ${deferred} alert(s) left for the next minute (a save failed)`);
  return { saved, deferred, context: ctxSaved };
}

let lastBundleUrgent = false;
let lastBundleStrong = false; // the bundle has an URGENT_CONTEXT line (shots fired, working fire, entrapment...), not just a keyword
// URGENT ALERTS: alerts with one of these words wake Claude within ALERT_URGENT_FIRE_MINUTES (default 3)
// instead of waiting for WAKE_EVERY_MINUTES, so a structure fire or entrapment is never held back by a
// slow routine schedule. ALERT_URGENT=off disables; ALERT_URGENT_WORDS (regex) replaces the list.
const URGENT_ALERT = /\b(STRUCTURE FIRE|HOUSE FIRE|RESIDENTIAL FIRE|COMMERCIAL FIRE|BUILDING FIRE|MOBILE HOME FIRE|TRAILER FIRE|APARTMENT FIRE|WORKING FIRE|FULLY INVOLVED|FIRE SHOWING|FLAMES SHOWING|SMOKE SHOWING|HEAVY SMOKE|MULTIPLE CALLERS|ENTRAP(PED|MENT)|PINNED|EJECTED|WATER RESCUE|SWIFT WATER|IN THE WATER|SHOTS? FIRED|SHOOTING|BEEN SHOT|STABB(ED|ING)|EXPLOSION|PLANE (DOWN|CRASH)|AIRCRAFT (DOWN|CRASH)|OFFICER DOWN|PURSUIT|(?:STRUCK|HIT|RUN OVER) BY (?:A |THE )?(?:TRAIN|LOCOMOTIVE)|TRAIN (?:VS\.?|VERSUS) (?:A |THE )?(?:PEDESTRIAN|PERSON|SUBJECT|VEHICLE|CAR|TRUCK|AUTO|SEMI|TRACTOR)|(?:PEDESTRIAN|PERSON|SUBJECT|VEHICLE|CAR|TRUCK|AUTO|SEMI) (?:VS\.?|VERSUS) (?:A |THE )?TRAIN|TRAIN (?:STRUCK|HIT|COLLISION|CRASH|ACCIDENT)|DERAIL(?:ED|MENT))\b/i;
function alertUrgent(env, alert) {
  if (String(env.ALERT_URGENT || "on").toLowerCase() === "off") return false;
  let re = URGENT_ALERT;
  if (env.ALERT_URGENT_WORDS) { try { re = new RegExp(env.ALERT_URGENT_WORDS, "i"); } catch {} }
  const meta = (alert && alert.metadata) || {};
  return re.test([alert && alert.transcription, alert && alert.message, meta.toneSetName].filter(Boolean).join(" "));
}
// PAGES FIRST: which waiting items a run reads first (get_work). A crash or fire page that has no URGENT_ALERT word
// ("SINGLE VEHICLE 46 US 23", "MVA WITH INJURY") used to wait behind every radio batch with a keyword in it, so on a
// busy night it missed its run and was drafted 10 minutes later (Floyd KY US 23 crash, 2026-12-21). This only sets the
// order inside a run: it never wakes a run or starts an urgent one. The 45/46 codes are Kentucky's crash codes; a
// false match (a house number 1046) costs nothing but the order. PAGE_FIRST_WORDS (regex) replaces the list.
const PAGE_FIRST = /\b(CRASH(?:ED)?|WRECK(?:ED)?|COLLISION|(?:AUTO|CAR|TRAFFIC|VEHICLE|VEHICULAR|MOTORCYCLE|INJURY) ACCIDENT|ACCIDENT (?:WITH|INVOLVING)|MV[ACI]S?|ROLL(?:ED)? ?OVER|OVERTURNED|HEAD ON|(?:VEHICLE|CAR|TRUCK|SEMI|SUV|MOTORCYCLE|ATV) (?:VS\.?|VERSUS|INTO|OVER|HIT|STRUCK)|(?:STRUCK|HIT) BY (?:A |THE )?(?:VEHICLE|CAR|TRUCK|SEMI)|(?:PEDESTRIAN|BICYCLE|BICYCLIST) (?:STRUCK|HIT)|10[- ]?4[56]|(?:A|VEHICLE|CAR) 4[56]|ENTRAP(?:PED|MENT)|TRAPPED|(?:STRUCTURE|HOUSE|HOME|RESIDENTIAL|COMMERCIAL|BUILDING|TRAILER|APARTMENT|GARAGE|BARN|SHED|CHIMNEY|KITCHEN|ELECTRICAL|VEHICLE|CAR|TRUCK|BRUSH|GRASS|WOODS?|FOREST|WILDLAND|DUMPSTER|WORKING) FIRE|ON FIRE|FLAMES|FULLY INVOLVED|SMOKE (?:SHOWING|COMING)|HEAVY SMOKE)\b/i;
function pageFirst(env, body) {
  let re = PAGE_FIRST;
  if (env.PAGE_FIRST_WORDS) { try { re = new RegExp(env.PAGE_FIRST_WORDS, "i"); } catch {} }
  // Only what was said: the header names the channel ("Cabell Fire"), which is not a call type.
  return re.test(String(body || "").split("\n").filter((l) => !l.startsWith("🚨")).join(" "));
}
// CUSTODY FIRST: "THEY HAVE HIM IN CUSTODY NOW" is the line a shooting post waits for, but it has no crash, fire or
// URGENT_CONTEXT word, so its batch waited its turn behind routine traffic while the post was live (Lawrence OH US 52
// shots fired, 2026-12-29). While an incident of a CUSTODY_TYPE is open, a waiting item with a CUSTODY_WORDS line
// heard since its dispatch, on its county's channels, a channel in its record or any state police channel (the
// stop is often another agency's), goes ahead of everything. Order only: it never wakes a run.
const CUSTODY_TYPE = /\b(SHOTS FIRED|SHOOTING|STABBING|HOMICIDE|ARMED|ROBBERY|PURSUIT|HOSTAGE|BARRICADED?)\b/i;
const CUSTODY_WORDS = /\b(?:IN|INTO) CUSTODY\b|\bDETAINED\b|\bAPPREHENDED\b|\bARRESTED\b|\bUNDER ARREST\b|\bIN (?:HAND)?CUFFS\b|\bHANDCUFFED\b|\bFELONY (?:TRAFFIC )?STOP\b|\bSCENE (?:IS |HAS BEEN )?(?:NOW )?SECURED?\b/i;
function custodyScopes(incidents) {
  return incidents.filter((inc) => CUSTODY_TYPE.test(String(inc.title || "").split("·")[0]))
    .map((inc) => ({ id: inc.id, scope: outcomeScope(inc) })).filter((x) => x.scope);
}
// The open incidents a waiting item's custody line may belong to: [{incident_id, when, channel, text}].
function custodyLines(scopes, r) {
  if (!scopes.length || !CUSTODY_WORDS.test(String(r.body || ""))) return [];
  const out = [];
  for (const l of tsLines(r.kind, String(r.body).replace(/^📎[^\n]*\n\n/, ""))) {
    if (!CUSTODY_WORDS.test(l.text)) continue;
    const min = tsMinutes(l.when, r.created_at), label = l.channel.toUpperCase();
    if (min == null) continue;
    for (const { id, scope } of scopes) {
      if (min < scope.from || !(outcomeInCounty(scope, label) || STATE_POLICE_SYS.test(label.split(" / ")[0]))) continue;
      out.push({ incident_id: id, when: l.when, channel: l.channel, text: l.text.length > 240 ? l.text.slice(0, 239) + "…" : l.text });
    }
  }
  return out.slice(0, 10);
}
// 0 = urgent alert, 1 = crash or fire page, 2 = radio batch with an URGENT_CONTEXT line (urgent 2), 3 = the rest.
function workRank(env, r) {
  if (r.kind === "alert") return Number(r.urgent) ? 0 : pageFirst(env, r.body) ? 1 : 3;
  return Number(r.urgent) >= 2 ? 2 : 3;
}
function alertUrgentGap(env) {
  return Math.min(Number(env.ALERT_URGENT_FIRE_MINUTES ?? 3), Number(env.WAKE_EVERY_MINUTES ?? 3));
}

const URGENT_CONTEXT = /\b(SHOTS? FIRED|SHOOTING|SHOT AT|BEEN SHOT|STABB(ED|ING)|WORKING FIRE|FULLY INVOLVED|FIRE SHOWING|FLAMES SHOWING|ENTRAP(PED|MENT)|PINNED|EJECTED|ROLLOVER|ROLLED OVER|HEAD ON|PURSUIT|IN THE WATER|OFFICER DOWN|(?:STRUCK|HIT|RUN OVER) BY (?:A |THE )?(?:TRAIN|LOCOMOTIVE)|TRAIN (?:VS\.?|VERSUS) (?:A |THE )?(?:PEDESTRIAN|PERSON|SUBJECT|VEHICLE|CAR|TRUCK|AUTO|SEMI|TRACTOR)|(?:PEDESTRIAN|PERSON|SUBJECT|VEHICLE|CAR|TRUCK|AUTO|SEMI) (?:VS\.?|VERSUS) (?:A |THE )?TRAIN|TRAIN (?:STRUCK|HIT|COLLISION|CRASH|ACCIDENT)|DERAIL(?:ED|MENT)|(?:HAVE|HAS BEEN|BEEN|WE|THEY|THEYVE|WEVE) (?:LOCATED|FOUND) (?:HIM|HER|THE (?:MISSING|SUBJECT|JUVENILE|CHILD|MALE|FEMALE|GENTLEMAN|LADY|MAN|WOMAN|HUNTER))|MISSING (?:PERSON|SUBJECT|JUVENILE|CHILD|MALE|FEMALE) (?:HAS BEEN |WAS |IS )?(?:LOCATED|FOUND))\b/i;

// CONTEXT_URGENT_WORDS (regex) replaces URGENT_CONTEXT, e.g. for a railroad profile.
function urgentContextRe(env) {
  if (env.CONTEXT_URGENT_WORDS) { try { return new RegExp(env.CONTEXT_URGENT_WORDS, "i"); } catch {} }
  return URGENT_CONTEXT;
}

// Atomic wake lock. With the WAKELOCK D1 binding, one conditional UPDATE decides which invocation
// may wake Claude, so concurrent invocations in different locations can't both fire. Without it,
// falls back to the KV timestamp (fast, but racy).
let wakeTableReady = false;
// The atomic wake lock lives in D1, whichever name it is bound under (DB, as the setup docs say, or WAKELOCK).
async function wakeDb(env) {
  const db = dbOf(env);
  if (!db) return null;
  if (!wakeTableReady) {
    await db.batch([
      db.prepare("CREATE TABLE IF NOT EXISTS wake (id INTEGER PRIMARY KEY, last INTEGER NOT NULL)"),
      db.prepare("INSERT OR IGNORE INTO wake (id, last) VALUES (1, 0)"),
    ]);
    wakeTableReady = true;
  }
  return db;
}
async function tryAcquireWake(env, gapMs) {
  const now = Date.now();
  try {
    const db = await wakeDb(env);
    if (db) {
      const r = await db.prepare("UPDATE wake SET last = ?1 WHERE id = 1 AND last <= ?2 RETURNING last").bind(now, now - gapMs).all();
      const got = (r.results || []).length > 0;
      if (got && env.SEEN) await env.SEEN.put("wake:last", String(now)); // for /status only
      return got;
    }
  } catch (e) { console.log("wakelock: D1 error, using KV", String(e)); }
  const last = Number((await env.SEEN.get("wake:last")) || 0);
  if (now - last < gapMs) return false;
  await env.SEEN.put("wake:last", String(now));
  return true;
}
async function releaseWake(env) {
  // After a failed wake, let the next minute retry.
  try { const db = await wakeDb(env); if (db) await db.prepare("UPDATE wake SET last = 0 WHERE id = 1").run(); } catch (e) { console.log("wakelock: release failed", String(e)); }
  if (env.SEEN) await env.SEEN.put("wake:last", "0");
}

// Batches wake-ups: Claude is woken at most once every WAKE_EVERY_MINUTES (default 3).
// A wake that comes too soon is remembered and sent by the once-a-minute cron.
// SINGLE FLIGHT: a run is "in progress" from the wake until its run log arrives (every run
// writes one) or MAX_RUN_MINUTES (default 15) pass. Only the run log of the task that was woken counts
// ("📋 RUNLOG LIGHT" for the light task). New wakes wait instead of starting a second,
// overlapping run, which can draft the same incident twice.
async function runInProgress(env) {
  if (!env.SEEN) return false;
  const started = Number((await env.SEEN.get("run:started")) || 0);
  if (!started) return false;
  const done = Number((await env.SEEN.get("run:done")) || 0);
  if (done >= started) return false;
  return Date.now() - started < Number(env.MAX_RUN_MINUTES || 15) * 60000;
}

// URGENT RUN: an urgent alert (structure fire, entrapment, shooting... URGENT_ALERT) that arrives while a run is
// going starts a second, short run of the main task at once instead of waiting for the first to finish. The
// first get_work after that wake is the urgent run's: it gets only the waiting urgent alerts and run_as
// "urgent", and its run log (run "urgent") ends it without ending the main run. One at a time; it counts as
// going until its run log or URGENT_RUN_MINUTES (default 10). Only after the main run has read its work
// (otherwise that run gets the alert itself, urgent first). URGENT_RUN=off turns this off.
let urgentTableReady = false;
async function urgentDb(env) {
  const db = dbOf(env) ? await store(env) : null;
  if (!db) return null;
  if (!urgentTableReady) {
    await db.batch([
      db.prepare("CREATE TABLE IF NOT EXISTS urgent_run (id INTEGER PRIMARY KEY, fired INTEGER NOT NULL DEFAULT 0, assigned INTEGER NOT NULL DEFAULT 0, done INTEGER NOT NULL DEFAULT 0)"),
      db.prepare("INSERT OR IGNORE INTO urgent_run (id) VALUES (1)"),
    ]);
    urgentTableReady = true;
  }
  return db;
}
function urgentRunOn(env) { return String(env.URGENT_RUN || "on").toLowerCase() !== "off"; }
function urgentRunMs(env) { return envNum(env, "URGENT_RUN_MINUTES", 10) * 60000; }
async function maybeUrgentRun(env, reason) {
  if (!urgentRunOn(env) || !env.SEEN || !env.CLAUDE_FIRE_URL || !env.CLAUDE_FIRE_TOKEN) return false;
  if (!(await runInProgress(env))) return false;
  const started = Number((await env.SEEN.get("run:started")) || 0);
  if (Number((await env.SEEN.get("run:picked")) || 0) < started) return false; // that run hasn't read its work yet
  const db = await urgentDb(env);
  if (!db) return false;
  const waiting = await db.prepare("SELECT COUNT(*) AS n FROM items WHERE kind = 'alert' AND COALESCE(urgent, 0) = 1 AND status = 'new'").first();
  if (!waiting || !Number(waiting.n)) return false;
  const now = Date.now();
  // Atomic: one wake takes the slot (none going, or the last finished or timed out).
  const got = await db.prepare("UPDATE urgent_run SET fired = MAX(?1, done + 1), assigned = 0 WHERE id = 1 AND (done >= fired OR fired < ?2) RETURNING fired")
    .bind(now, now - urgentRunMs(env)).first();
  if (!got) return false;
  const { ok } = await fireWithFailover(env, `URGENT RUN: ${reason}`, false);
  await logWake(env, `urgent run: ${reason}`, false, ok);
  if (!ok) { await db.prepare("UPDATE urgent_run SET done = ?1 WHERE id = 1").bind(Date.now()).run(); return false; }
  console.log("wake: urgent run started -", reason);
  return true;
}

// BACKUP AI ACCOUNT: CLAUDE_FIRE_URL_BACKUP / CLAUDE_FIRE_TOKEN_BACKUP is a copy of the main task on another
// Claude account. AI_ACCOUNT auto (default): wakes go to the main account; when its trigger refuses a wake, or a
// woken run never reaches get_work within RUN_START_MINUTES (default 6: out of usage, or the task failed), wakes
// switch to the other account for BACKUP_HOLD_MINUTES (default 120), then the main account is tried again.
// primary / backup: always that one. Light wakes go to the main account's light task only while it is in use.
function hasBackup(env) { return !!(env.CLAUDE_FIRE_URL_BACKUP && env.CLAUDE_FIRE_TOKEN_BACKUP); }
function aiMode(env) { const m = String(env.AI_ACCOUNT || "auto").toLowerCase(); return ["primary", "backup"].includes(m) ? m : "auto"; }
async function aiTarget(env) {
  if (!hasBackup(env) || aiMode(env) === "primary") return "primary";
  if (aiMode(env) === "backup") return "backup";
  const until = env.SEEN ? Number((await env.SEEN.get("ai:backup_until")) || 0) : 0;
  return until > Date.now() ? "backup" : "primary";
}
async function switchAi(env, to, why) {
  if (!env.SEEN) return;
  if (to === "backup") await env.SEEN.put("ai:backup_until", String(Date.now() + envNum(env, "BACKUP_HOLD_MINUTES", 120) * 60000), { expirationTtl: 7 * 86400 });
  else await kvDelete(env, "ai:backup_until");
  await aiNotice(env, to === "backup" ? "⚠️ Switched to the backup AI account" : "↩️ Back on the main AI account", why);
}
async function aiNotice(env, title, why) {
  console.log("ai:", title, "-", why);
  const hook = env.DISCORD_WEBHOOK_LOG || env.DISCORD_WEBHOOK_URL;
  if (hook) await sendDiscord(env, title, why, 0xe67e22, hook).catch(() => {});
  if (env.PUSHOVER_TOKEN && env.PUSHOVER_USER) await sendPushover(env, title, why, 0).catch(() => {});
}
// Fires the account in use; if the main account's trigger refuses and a backup is set (auto), fires the backup.
async function fireWithFailover(env, reason, light) {
  let target = await aiTarget(env);
  let ok = false;
  try { ok = await fireClaude(env, { talkgroupLabel: reason }, { timestamp: Date.now() }, light, target); }
  catch (e) { console.log("claude fire error", target, String(e)); }
  if (!ok && target === "primary" && hasBackup(env) && aiMode(env) === "auto") {
    try { ok = await fireClaude(env, { talkgroupLabel: reason }, { timestamp: Date.now() }, false, "backup"); }
    catch (e) { console.log("claude fire error backup", String(e)); }
    if (ok) { target = "backup"; await switchAi(env, "backup", "The main account's task trigger refused a wake; the backup account's task was woken instead."); }
  }
  return { ok, target };
}
async function logWake(env, reason, light, ok) {
  if (!env.SEEN) return;
  try {
    const log = parseList((await env.SEEN.get("wake:log")));
    log.unshift({ at: Date.now(), reason: String(reason).slice(0, 140), light: !!light, ok });
    await env.SEEN.put("wake:log", JSON.stringify(log.slice(0, 20)), { expirationTtl: 3 * 86400 });
  } catch {}
}
// Cron: a woken run that never reached get_work within RUN_START_MINUTES did not start. Free the single-flight
// slot, switch accounts when a backup is set (auto), and wake again at once.
async function checkRunStarted(env) {
  if (!env.SEEN) return;
  const target = await env.SEEN.get("run:target");
  if (!target) return; // woken before this check existed
  const started = Number((await env.SEEN.get("run:started")) || 0);
  if (!started || Number((await env.SEEN.get("run:done")) || 0) >= started || Number((await env.SEEN.get("run:picked")) || 0) >= started) return;
  const mins = envNum(env, "RUN_START_MINUTES", 6);
  if (Date.now() - started < mins * 60000) return;
  await env.SEEN.put("run:done", String(Date.now()), { expirationTtl: 86400 });
  const who = target === "backup" ? "backup" : "main";
  const why = `The ${who} account's run did not start within ${mins} minutes (out of usage, or the task failed to start).`;
  if (hasBackup(env) && aiMode(env) === "auto") await switchAi(env, target === "backup" ? "primary" : "backup", why);
  else await aiNotice(env, "⚠️ A run did not start", why + (hasBackup(env) ? "" : " No backup account is set."));
  await env.SEEN.put("wake:pending", JSON.stringify({ reason: "retry: the last run did not start", gapMin: 0, light: false, urgent: true }));
  if (!fixedEvery(env)) await releaseWake(env);
}

// FIXED-TIME RUNS (WAKE_FIXED_MINUTES): wakes only on clock slots, at most one per slot. Slots are
// counted from the epoch, so 15/20/30/60 line up with the local clock in whole-hour time zones.
function fixedEvery(env) {
  const n = Number(env.WAKE_FIXED_MINUTES || 0);
  return n > 0 ? Math.max(5, n) : 0;
}
// The gap that lets exactly one wake through per slot: the last wake must be before this slot began.
// Urgent wakes (when WAKE_FIXED_URGENT_MINUTES > 0) use that shorter gap instead.
function fixedGapMs(env, urgent, now = Date.now()) {
  const urgentMin = Number(env.WAKE_FIXED_URGENT_MINUTES ?? 3);
  if (urgent && urgentMin > 0) return urgentMin * 60000;
  const slot = fixedEvery(env) * 60000;
  return now - Math.floor(now / slot) * slot + 1;
}

// CATCH-UP: the minutes after which waiting work no longer waits for the next slot (see runlog_write).
function fixedCatchupMs(env) {
  const fixed = fixedEvery(env);
  if (!fixed) return 0;
  const n = env.WAKE_FIXED_CATCHUP_MINUTES == null || env.WAKE_FIXED_CATCHUP_MINUTES === "" ? fixed : Number(env.WAKE_FIXED_CATCHUP_MINUTES);
  return n > 0 ? n * 60000 : 0;
}

async function requestWake(env, reason, minGapMinutes, light = false, urgent = false) {
  if (!env.CLAUDE_FIRE_URL || !env.CLAUDE_FIRE_TOKEN) return;
  if (!env.SEEN) {
    await fireClaude(env, { talkgroupLabel: reason }, { timestamp: Date.now() });
    return;
  }
  const fixed = fixedEvery(env);
  const gap = fixed ? fixedGapMs(env, urgent) : Number(minGapMinutes ?? env.WAKE_EVERY_MINUTES ?? 3) * 60000;
  if (urgent && !light && (await maybeUrgentRun(env, reason).catch((e) => { console.log("urgent run failed", String(e)); return false; }))) return;
  if (!(await runInProgress(env)) && (await tryAcquireWake(env, gap))) {
    await kvDelete(env, "wake:pending");
    if (await wakeWithRetry(env, reason, light)) { await kvDelete(env, "wake:tries"); console.log("wake: Claude woken -", reason, light ? "(light)" : ""); }
  } else {
    // Remember the wake with ITS OWN minimum gap, so a context wake can't ride the faster alert schedule.
    const prev = safeParse((await env.SEEN.get("wake:pending")) || "null");
    const gapMin = fixed ? (urgent ? 0 : fixed) : gap / 60000;
    const keep = prev && typeof prev === "object" && prev.gapMin <= gapMin ? { ...prev } : { reason, gapMin };
    keep.light = !!(light && (!prev || typeof prev !== "object" || prev.light)); // any full wake waiting makes it a full run
    keep.urgent = !!(urgent || (prev && typeof prev === "object" && prev.urgent));
    await env.SEEN.put("wake:pending", JSON.stringify(keep));
    console.log("wake: batched -", reason);
  }
}

async function flushPendingWake(env) {
  if (!env.SEEN || !env.CLAUDE_FIRE_URL || !env.CLAUDE_FIRE_TOKEN) return;
  const raw = await env.SEEN.get("wake:pending");
  if (!raw) return;
  const pending = safeParse(raw);
  const gapMin = pending && typeof pending === "object" ? Number(pending.gapMin) : Number(env.WAKE_EVERY_MINUTES ?? 3);
  const reason = pending && typeof pending === "object" ? pending.reason : String(raw);
  const light = !!(pending && typeof pending === "object" && pending.light);
  if (await runInProgress(env)) return;
  const catchup = !!(pending && typeof pending === "object" && pending.catchup);
  const gapMs = fixedEvery(env) ? (catchup ? 1 : fixedGapMs(env, !!(pending && typeof pending === "object" && pending.urgent))) : gapMin * 60000;
  if (!(await tryAcquireWake(env, gapMs))) return;
  await kvDelete(env, "wake:pending");
  if (await wakeWithRetry(env, String(reason).startsWith("retry") ? reason.replace(/^retry \d+: /, "") : `batched: ${reason}`, light)) {
    await kvDelete(env, "wake:tries");
    console.log("wake: Claude woken for batched wake -", reason);
  }
}

// ---------------------------------------------------------------------------
// Draft notifications: push a Pushover message when an incident draft (a draft
// attached to a social account) is created or its text changes. Runs every cron
// minute. Remembers a short hash per draft in KV, so each change notifies once.
// The first run only records existing drafts, without notifying.
// ---------------------------------------------------------------------------
// Transcripts already sent to Claude in the last CORRECTION_WINDOW_MINUTES, as one KV value
// { callId: [hash, timestamp] }, so a transcript corrected later in TLR can be detected.
async function loadSent(env) {
  return safeParse((await env.SEEN.get("ctx:sent")) || "{}") || {};
}
async function saveSent(env, map) {
  const keepMs = Math.max(15, Number(env.CORRECTION_WINDOW_MINUTES ?? 45)) * 60000 + 10 * 60000;
  const cutoff = Date.now() - keepMs;
  for (const k of Object.keys(map)) if (!Array.isArray(map[k]) || map[k][1] < cutoff) delete map[k];
  await env.SEEN.put("ctx:sent", JSON.stringify(map));
}
async function rememberSent(env, calls) {
  if (!env.SEEN || Number(env.CORRECTION_WINDOW_MINUTES ?? 45) <= 0) return;
  const map = await loadSent(env);
  for (const r of calls) if (r.callId != null) map[r.callId] = [textHash(String(r.transcript || r.text || "").trim()), Number(r.timestamp || Date.now())];
  await saveSent(env, map);
}

function textHash(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

// Posts the FULL post text to a Discord channel webhook, so every draft, auto-post and live
// update is logged in one place.
// Confirmed or serious incidents. The incident type line and new update lines are checked.
// SERIOUS incidents are announced from the run log ("SERIOUS NEW:"), since posts keep their footer.
// Run logs (from runlog_write) go to Discord's log channel; an ESCALATE line wakes the full task
// at once; a "SERIOUS NEW: <post first line>" line sends a high-priority Pushover once.
const NOTHING_NEW = /^[("'*_\s-]*(none|n\/a|nothing|no(ne)? (new|serious|locked)\b|0\b)/i;
async function notifyRunlogs(env) {
  if (!env.SEEN || !dbOf(env)) return;
  const db = await store(env);
  const rows = (await db.prepare("SELECT id, created_at, run, text FROM runlogs WHERE created_at > ?1 ORDER BY id").bind(Date.now() - 6 * 3600000).all()).results || [];
  const logHook = env.DISCORD_WEBHOOK_LOG || env.DISCORD_WEBHOOK_URL;
  for (const r of rows) {
    const key = `runlog:d1-${r.id}`;
    if (await env.SEEN.get(key)) continue;
    const body = String(r.text).split("\n").slice(1).join("\n").trim();
    const esc = body.match(/ESCALATE:\s*([^\n]{0,160})/);
    // Once per run log (its own key), so a Discord retry below doesn't re-wake the main task every minute.
    if (esc && r.created_at > Date.now() - 30 * 60000 && !(await env.SEEN.get(`escalated:d1-${r.id}`))) {
      await env.SEEN.put(`escalated:d1-${r.id}`, "1", { expirationTtl: 86400 });
      await env.SEEN.put("wake:pending", JSON.stringify({ reason: `escalated by light run: ${esc[1]}`, gapMin: 0, light: false, urgent: true }));
      console.log("wake: light run escalated -", esc[1]);
    }
    if (/^no new alerts\.?$/i.test(body)) { await env.SEEN.put(key, "1", { expirationTtl: 7 * 86400 }); continue; }
    for (const m of String(r.text).matchAll(/SERIOUS NEW:\s*([^\n]+)/g)) {
      const what = m[1].trim().slice(0, 200);
      if (NOTHING_NEW.test(what)) continue; // "SERIOUS NEW: none." is the run saying there was nothing
      const sk = `serious:${textHash(what.toLowerCase())}`;
      if (await env.SEEN.get(sk)) continue;
      await env.SEEN.put(sk, "1", { expirationTtl: 7 * 86400 });
      if (env.PUSHOVER_TOKEN && env.PUSHOVER_USER) await sendPushover(env, "‼️ SERIOUS incident", what, Number(env.PUSHOVER_URGENT_PRIORITY ?? 1));
      const postHook = env.DISCORD_WEBHOOK_POSTS || logHook;
      if (postHook) await sendDiscord(env, "‼️ SERIOUS incident", what, 0x8e44ad, postHook);
    }
    // "LOCKED NEW: <post first line>": an incident turned out to be LOCKED (self-harm...) after it was drafted
    // or posted. Urgent do-not-publish notice, once per post line.
    for (const m of String(r.text).matchAll(/LOCKED NEW:\s*([^\n]+)/g)) {
      const what = m[1].trim().slice(0, 200);
      if (NOTHING_NEW.test(what)) continue;
      const lk = `locked:${textHash(what.toLowerCase())}`;
      if (await env.SEEN.get(lk)) continue;
      await env.SEEN.put(lk, "1", { expirationTtl: 7 * 86400 });
      const msg = `${what}\nLOCKED topic: do not publish this draft (a published post gets no more updates).`;
      if (env.PUSHOVER_TOKEN && env.PUSHOVER_USER) await sendPushover(env, "⛔ LOCKED: do not publish", msg, Number(env.PUSHOVER_URGENT_PRIORITY ?? 1));
      const postHook = env.DISCORD_WEBHOOK_POSTS || logHook;
      if (postHook) await sendDiscord(env, "⛔ LOCKED: do not publish", msg, 0xc0392b, postHook);
    }
    if (logHook) {
      const firstLine = String(r.text).split("\n")[0].replace(/^📋\s*RUNLOG\s*/u, "").trim();
      const ok = await sendDiscord(env, `Run log${firstLine ? ` · ${firstLine}` : ""}`, body || "(empty)", 0x7f8c8d, logHook);
      if (!ok) {
        // Retry next minute, at most 5 times (a broken webhook must not resend every run log forever).
        const tk = `runlog:tries-${r.id}`, tries = Number((await env.SEEN.get(tk)) || 0) + 1;
        if (tries < 5) { await env.SEEN.put(tk, String(tries), { expirationTtl: 86400 }); continue; }
        console.warn("run log notice dropped after 5 tries", r.id);
      }
    }
    await env.SEEN.put(key, "1", { expirationTtl: 7 * 86400 });
  }
}

const FAST_TYPE = /(Structure|House|Residential|Apartment|Mobile Home|Trailer|Commercial|Building) Fire|Entrapment|Ejection|Water Rescue|Vehicle in (the )?Water|Explosion/i;
const URGENT_TYPE = /(^|\s)(Structure Fire|Entrapment|Ejection|Water Rescue|Vehicle in (the )?Water|Pedestrian Struck|Struck by (a )?Train|Train vs\.? Vehicle|Train Collision|Shots Fired|Shooting|Stabbing|Armed Robbery|Robbery|Pursuit|Aircraft|Airport Alert|Explosion)\b/i;
const URGENT_UPDATE = /\b(working (structure )?fire|fire showing|flames showing|fully involved|entrap|ejected|ejection|air medical|aeromedical|helicopter|air evac|healthnet|medflight|med flight|life flight|in pursuit|pursuing|pursuit|fighting with|fight with (an )?officer|at gunpoint|shots fired|has been shot|officer down)/i;
function isUrgent(env, header, updates, text) {
  const typeLine = String(header).split("·")[0];
  const re = (src, def) => { if (!src) return def; try { return new RegExp(src, "i"); } catch { return def; } }; // a bad pattern falls back
  const typeRe = re(env.NOTIFY_URGENT_TYPES, URGENT_TYPE);
  const updRe = re(env.NOTIFY_URGENT_UPDATES, URGENT_UPDATE);
  if (!/Possible/i.test(typeLine) && typeRe.test(typeLine)) return true;
  return updates.some((u) => updRe.test(u));
}

// ---------------------------------------------------------------------------
// Weather mode: checks NWS active alerts for the covered counties. When the set of active
// watches/warnings changes, saves a weather note (get_work returns the newest) and sends
// a normal-priority notice. Level 1 = a watch, level 2 = a warning. Posts are never made from it.
const DEFAULT_WX_COUNTIES = ""; // set WX_COUNTIES to turn weather checks on
const WX_EVENTS = /^(Tornado|Severe Thunderstorm|Flash Flood|Flood|Winter Storm|Ice Storm|Blizzard|High Wind|Extreme Wind|Snow Squall|Storm Surge|Hurricane|Tropical Storm) (Watch|Warning)$/;

async function weatherCheck(env) {
  if (!env.SEEN || String(env.WEATHER || "on").toLowerCase() === "off") return;
  const every = Number(env.WX_EVERY_MINUTES || (wxPostMode(env) !== "off" ? 2 : 5)) * 60000;
  const lastAt = Number((await env.SEEN.get("wx:at")) || 0);
  if (Date.now() - lastAt < every) return;
  await env.SEEN.put("wx:at", String(Date.now()));

  const counties = new Map();
  for (const part of String(wxCountiesValue(env) || DEFAULT_WX_COUNTIES).split(";")) {
    const [code, name] = part.split("=").map((x) => (x || "").trim());
    if (code) counties.set(code.toUpperCase(), name || code);
  }
  if (!counties.size) return;
  // By state, then matched to the covered counties by county code (UGC) or county FIPS (SAME): zone-based
  // alerts (winter storms, floods) name forecast zones, not counties, but always carry the counties' SAME codes.
  const states = [...new Set([...counties.keys()].map((c) => c.slice(0, 2)))];
  const sameOf = new Map();
  for (const code of counties.keys()) {
    const c = (countyIndex().get(code.slice(0, 2)) || []).find((x) => x.ugc === code);
    if (c) sameOf.set("0" + c.fips, counties.get(code));
  }
  const labelOf = (p) => [...new Set([
    ...((p.geocode && p.geocode.UGC) || []).map((u) => counties.get(String(u).toUpperCase())),
    ...((p.geocode && p.geocode.SAME) || []).map((x) => sameOf.get(String(x))),
  ].filter(Boolean))];
  const res = await fetch(`https://api.weather.gov/alerts/active?area=${states.join(",")}`, {
    headers: { "User-Agent": wxAgent(env), Accept: "application/geo+json" },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) { console.warn("weather: NWS request failed", res.status); return; }
  const data = safeParse(await res.text());
  const per = new Map(); // county name -> [{event, level, ends}]
  for (const f of (data && data.features) || []) {
    const p = f.properties || {};
    const m = WX_EVENTS.exec(String(p.event || ""));
    if (!m || p.status === "Test" || p.messageType === "Cancel") continue;
    const level = m[2] === "Warning" ? 2 : 1;
    const ends = p.ends || p.expires || "";
    for (const name of labelOf(p)) {
      if (!per.has(name)) per.set(name, []);
      const list = per.get(name);
      if (!list.some((x) => x.event === p.event)) list.push({ event: p.event, level, ends });
    }
  }
  const lines = [...per.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([name, list]) => {
    const level = Math.max(...list.map((x) => x.level));
    const ev = list.sort((a, b) => b.level - a.level).map((x) => `${x.event}${x.ends ? ` (until ${formatLocalTime(x.ends)})` : ""}`).join(", ");
    return `${name}: level ${level}, ${ev}`;
  });
  // Signature ignores end times so extensions don't spam; only the set of county/event pairs.
  const sig = [...per.entries()].map(([n, l]) => n + ":" + l.map((x) => x.event).sort().join("+")).sort().join("|");
  try { await wxPosts(env, (data && data.features) || [], labelOf); } catch (e) { console.error("NWS alert posts", e && e.stack ? e.stack : e); }
  const prevSig = (await env.SEEN.get("wx:sig")) || "";
  await env.SEEN.put("wx:latest", lines.length ? lines.join("\n") : "none");
  if (sig === prevSig) return;

  const now = new Date().toLocaleTimeString("en-US", { timeZone: ZONE, hour: "numeric", minute: "2-digit" });
  const body = lines.length
    ? `Active NWS watches and warnings in covered counties (level 1 = watch, level 2 = warning):\n${lines.join("\n")}\nAll other covered counties: none.`
    : "No NWS watches or warnings are active in any covered county (weather level 0 everywhere).";
  try { await noteSet(env, "weather", `${now}: ${body}`); } catch (e) { console.warn("weather: D1 save failed; will retry", e && e.message); await env.SEEN.put("wx:at", "0"); return; }
  await env.SEEN.put("wx:sig", sig);
  console.log("weather: changed -", sig || "none");
  const summary = lines.length ? lines.join("\n") : "All watches and warnings have ended.";
  if (env.PUSHOVER_TOKEN && env.PUSHOVER_USER) await sendPushover(env, "🌩️ Weather level change", summary.slice(0, 900), 0);
  const hook = env.DISCORD_WEBHOOK_LOG || env.DISCORD_WEBHOOK_URL;
  if (hook) await sendDiscord(env, "🌩️ Weather level change", summary, 0x3498db, hook);
}

// ---------------------------------------------------------------------------
// Power outages (OUTAGE_MAPS): reads utilities' public outage maps every OUTAGE_EVERY_MINUTES (default 5), keeps
// customers out per covered county in an "outages" note (get_work returns it), marking a county JUMP when its count
// rises suddenly over its own usual level (OUTAGE_JUMP_PERCENT of its customers). No notices and no posts come from
// it: the bot uses the numbers to back up a radio incident (power_outage drafts, a crash that took out power). Two map platforms are read:
//   kubra:<stormcenter id>/<view id>       Kubra Storm Center (AEP: Kentucky Power, Appalachian Power, AEP Ohio...)
//   touchstone:<ST>:<https://map host>     Touchstone Web Outage Viewer (many co-ops); <ST> = the co-op's state
//   coop:<ST>:<map id>                     outagemap.coop hosted maps (https://<map id>.outagemap.coop, data on cloud.coop)
// Each entry is "Name=type:..." and entries are separated by ";". These feeds are undocumented: any error is
// logged and that map is skipped for the run, never thrown.
const OUTAGE_MIN_SHOWN = 25; // counties with fewer customers out are left off the note

function outageSources(env) {
  const out = [];
  for (const part of String(env.OUTAGE_MAPS || "").split(/[;\n]/)) {
    const s = part.trim();
    if (!s) continue;
    const eq = s.indexOf("=");
    const name = eq > 0 ? s.slice(0, eq).trim() : s;
    const spec = eq > 0 ? s.slice(eq + 1).trim() : s;
    const m = /^(kubra|touchstone|coop):(?:([A-Za-z]{2}):)?(.+)$/i.exec(spec);
    if (!m) { console.warn("outages: OUTAGE_MAPS entry not understood:", s.slice(0, 80)); continue; }
    out.push({ name, type: m[1].toLowerCase(), state: (m[2] || "").toUpperCase(), rest: m[3].trim() });
  }
  return out;
}

async function outageJson(url) {
  const res = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  const j = safeParse(await res.text());
  if (j == null) throw new Error(`not JSON from ${new URL(url).host}`);
  return j;
}

const titleCase = (s) => String(s || "").toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()).replace(/\bMc([a-z])/g, (_, c) => "Mc" + c.toUpperCase());
const countyLabel = (name, st) => `${titleCase(String(name).replace(/\s+(county|parish)$/i, ""))} County, ${st}`;
const outNum = (v) => { const n = Number(v && typeof v === "object" ? v.val : v); return Number.isFinite(n) ? n : 0; };

// Kubra: currentState names the live data folder and the deployed configuration; the configuration names the county report.
function kubraCountyReport(cfg) {
  // A county report (every county) is preferred; else a county map layer (only counties with outages: FirstEnergy),
  // returned as "layer:<path>" so an empty one is not an error.
  let report = null, layer = null;
  const walk = (o) => {
    if (report || !o || typeof o !== "object") return;
    if (o.areaType === "county" && typeof o.source === "string") { report = o.source; return; }
    if (o.areaType === "county" && !layer && Array.isArray(o.source) && typeof o.source[0] === "string") layer = o.source[0];
    for (const v of Object.values(o)) walk(typeof v === "string" && /^[[{]/.test(v) ? safeParse(v) : v);
  };
  walk(cfg);
  return report || (layer ? "layer:" + layer : null);
}
async function kubraCounties(env, src) {
  const [sc, view] = src.rest.split("/").map((x) => x.trim());
  if (!/^[\w-]+$/.test(sc || "") || !/^[\w-]+$/.test(view || "")) throw new Error("kubra entry needs <stormcenter id>/<view id>");
  const base = `https://kubra.io/stormcenter/api/v1/stormcenters/${sc}/views/${view}/`;
  const cs = await outageJson(base + "currentState?preview=false");
  const folder = cs && cs.data && cs.data.interval_generation_data;
  const deploy = cs && cs.stormcenterDeploymentId;
  if (!/^data\/[\w-]+$/.test(String(folder || "")) || !/^[\w-]+$/.test(String(deploy || ""))) throw new Error("kubra currentState changed shape");
  const ck = `out:kr:${sc}:${deploy}`;
  let rep = env.SEEN ? await env.SEEN.get(ck) : null;
  if (!rep) {
    rep = kubraCountyReport(await outageJson(`${base}configuration/${deploy}?preview=false`));
    if (!rep || !/^(layer:)?[\w./-]+\.json$/.test(rep)) throw new Error("kubra map has no county report");
    if (env.SEEN) await env.SEEN.put(ck, rep, { expirationTtl: 86400 });
  }
  const isLayer = rep.startsWith("layer:");
  const data = await outageJson(`https://kubra.io/${folder}/${rep.replace(/^layer:/, "").replace(/^\/+/, "")}`);
  const rows = [];
  const walk = (o, st) => {
    if (!o || typeof o !== "object") return;
    if (Array.isArray(o)) { for (const x of o) walk(x, st); return; }
    const state = String(o.state || (o.key === "state" ? o.name : "") || st || "").toUpperCase();
    if (o.key === "county" && o.name) {
      rows.push({ county: countyLabel(o.name, state || src.state), out: outNum(o.cust_a), served: outNum(o.cust_s), outages: outNum(o.n_out), etr: o.etr || null });
      return;
    }
    if (typeof o.id === "string" && /\|county$/.test(o.id) && o.desc && o.desc.name) { // map layer: "WV|WEST VIRGINIA|FAYETTE|county"
      const st = o.id.split("|")[0].toUpperCase();
      rows.push({ county: countyLabel(o.desc.name, /^[A-Z]{2}$/.test(st) ? st : src.state), out: outNum(o.desc.cust_a), served: outNum(o.desc.cust_s), outages: outNum(o.desc.n_out), etr: o.desc.etr || null });
      return;
    }
    for (const v of Object.values(o)) if (v && typeof v === "object") walk(v, state);
  };
  walk(data && (data.file_data || data), src.state);
  if (!rows.length && !isLayer) throw new Error("kubra county report had no counties"); // a map layer is empty when nothing is out
  return rows.filter((r) => /, [A-Z]{2}$/.test(r.county));
}

// Touchstone Web Outage Viewer: /data/boundaries.json lists customers out and served per boundary (counties).
async function touchstoneCounties(env, src) {
  let host;
  try { host = new URL(/^https?:\/\//i.test(src.rest) ? src.rest : "https://" + src.rest); } catch { throw new Error("touchstone entry needs the map's address"); }
  if (host.protocol !== "https:") throw new Error("touchstone map must be https");
  if (!src.state) throw new Error("touchstone entry needs a state: touchstone:KY:https://...");
  const sets = await outageJson(`${host.origin}/data/boundaries.json`);
  if (!Array.isArray(sets) || !sets.length) throw new Error("touchstone boundaries changed shape");
  const set = sets.find((x) => /count/i.test(String(x && x.name))) || sets[0];
  const rows = ((set && set.boundaries) || []).filter((b) => b && b.name).map((b) => ({
    county: countyLabel(b.name, src.state), out: outNum(b.customersOutNow), served: outNum(b.customersServed), outages: null, etr: null }));
  if (!rows.length) throw new Error("touchstone map had no counties");
  return rows;
}

// outagemap.coop hosted maps: summary.json lists customers out and served per region set (counties).
async function coopCounties(env, src) {
  const id = src.rest.replace(/^https?:\/\//i, "").replace(/\.outagemap\.coop.*$/i, "").replace(/\/.*$/, "");
  if (!/^[\w-]+$/.test(id)) throw new Error("coop entry needs the map id (the part before .outagemap.coop)");
  if (!src.state) throw new Error("coop entry needs a state: coop:OH:<map id>");
  const sum = await outageJson(`https://outagemap-data.cloud.coop/${id}/Hosted_Outage_Map/summary.json`);
  const sets = (sum && sum.regionDataSets) || [];
  const set = sets.find((x) => /count/i.test(String((x && (x.id || x.description)) || ""))) || sets[0];
  const rows = ((set && set.regions) || []).filter((r) => r && r.id).map((r) => ({
    county: countyLabel(r.id, src.state), out: outNum(r.numberOut), served: outNum(r.numberServed), outages: null, etr: null }));
  if (!rows.length) throw new Error("coop map had no counties");
  return rows;
}

async function outageCheck(env) {
  if (!env.SEEN || !String(env.OUTAGE_MAPS || "").trim() || String(env.OUTAGES || "on").toLowerCase() === "off") return;
  const every = Math.max(2, Number(env.OUTAGE_EVERY_MINUTES || 5)) * 60000;
  const lastAt = Number((await env.SEEN.get("out:at")) || 0);
  if (Date.now() - lastAt < every) return;
  await env.SEEN.put("out:at", String(Date.now()));

  const sources = outageSources(env);
  const cover = new Set(countyList(env.COVERAGE_COUNTIES));
  const per = new Map(); // county -> { out, served, parts: [] }
  const failed = [];
  await Promise.all(sources.map(async (src) => {
    try {
      const rows = src.type === "kubra" ? await kubraCounties(env, src) : src.type === "coop" ? await coopCounties(env, src) : await touchstoneCounties(env, src);
      for (const r of rows) {
        if (cover.size && !cover.has(r.county.toLowerCase())) continue;
        if (!per.has(r.county)) per.set(r.county, { out: 0, served: 0, parts: [] });
        const c = per.get(r.county);
        c.out += r.out; c.served += r.served;
        c.parts.push({ name: src.name, ...r });
      }
    } catch (e) {
      failed.push(src.name);
      console.warn("outages: could not read", src.name, "-", e && e.message ? e.message : e);
    }
  }));
  if (!per.size && failed.length === sources.length) return; // nothing read: keep the last note

  // JUMPS: each county's own baseline (its usual customers out, which follows a drop at once and a rise only slowly)
  // against the current count. A jump of OUTAGE_JUMP_PERCENT of the county's customers (and at least 50 customers)
  // is marked JUMP with when it started, so a run can tie it to an incident in that county (a transformer blowing,
  // a crash into a pole). No notice and no post comes from a jump alone.
  const jumpPct = Math.max(0.1, Number(env.OUTAGE_JUMP_PERCENT || 2));
  const base = safeParse((await env.SEEN.get("out:base")) || "{}") || {};
  const prev = safeParse((await env.SEEN.get("out:jump")) || "{}") || {};
  const now = Date.now(), jumps = {}, ended = [];
  const pct = (c) => (c.served ? (100 * c.out) / c.served : 0);
  for (const [county, c] of per) {
    const b = base[county] == null ? c.out : Number(base[county]);
    const rise = c.out - b;
    const isJump = c.served > 0 && rise >= 50 && (100 * rise) / c.served >= jumpPct;
    const was = prev[county];
    if (isJump || (was && rise >= Math.max(25, was.peak / 4))) jumps[county] = { since: was ? was.since : now, from: was ? was.from : Math.round(b), peak: Math.max(rise, was ? was.peak : 0) };
    else if (was) ended.push(county);
    // While a county is in a jump its baseline holds; otherwise it drops at once and creeps up (about 5% of the gap a poll).
    base[county] = jumps[county] ? jumps[county].from : c.out <= b ? c.out : Math.round(b + (c.out - b) * 0.05);
  }
  for (const county of Object.keys(prev)) if (!per.has(county)) { if (failed.length) jumps[county] = prev[county]; else ended.push(county); }

  const fmt = (n) => Number(n).toLocaleString("en-US");
  const lines = [...per.entries()].filter(([county, c]) => c.out >= OUTAGE_MIN_SHOWN || jumps[county]).sort((a, b) => b[1].out - a[1].out).map(([county, c]) => {
    const parts = c.parts.filter((p) => p.out > 0).sort((a, b) => b.out - a.out).map((p) => {
      const more = [p.outages ? `${p.outages} outage${p.outages === 1 ? "" : "s"}` : "", p.etr && formatLocalTime(p.etr) ? `restore estimate ${formatLocalTime(p.etr)}` : ""].filter(Boolean);
      return `${p.name} ${fmt(p.out)}${more.length ? ` (${more.join(", ")})` : ""}`;
    });
    const jp = jumps[county];
    return `${county}: ${fmt(c.out)} of ${fmt(c.served)} customers out (${pct(c).toFixed(1)}%)${parts.length ? " · " + parts.join(" · ") : ""}${jp ? ` · JUMP since ${formatLocalTime(new Date(jp.since).toISOString())}, from about ${fmt(jp.from)} usually out` : ""}`;
  });
  const t = new Date().toLocaleTimeString("en-US", { timeZone: ZONE, hour: "numeric", minute: "2-digit" });
  const body = `${t}: Power outages in covered counties, from the utilities' outage maps (${sources.map((s) => s.name).join(", ")}). JUMP = a sudden rise of ${jumpPct}%+ of that county's customers over its usual count; use it only to back up an incident heard on the radio:\n`
    + (lines.length ? lines.join("\n") + `\nAll other covered counties: under ${OUTAGE_MIN_SHOWN} customers out.` : `No covered county has ${OUTAGE_MIN_SHOWN} or more customers out.`)
    + (ended.length ? `\nJump over: ${ended.join("; ")}.` : "")
    + (failed.length ? `\nNot read this time: ${failed.join(", ")}.` : "");
  try { await noteSet(env, "outages", body); } catch (e) { console.warn("outages: D1 save failed; will retry", e && e.message); await env.SEEN.put("out:at", "0"); return; }
  await env.SEEN.put("out:jump", JSON.stringify(jumps));
  await env.SEEN.put("out:base", JSON.stringify(base));
}

// ---------------------------------------------------------------------------
// NWS ALERT POSTS (WX_POST "draft" or "auto"): the Worker itself turns official NWS alerts for the covered
// counties into posts, in the NWS's own words with the product formatting removed (asterisks, "...", "&&",
// wrapped lines, all-caps county lists, "915 PM EST" times). The bot never writes, sees or edits these posts.
// LEGITIMATE ONLY: fetched by the Worker from api.weather.gov, status Actual, sent by the NWS, not expired, an
// event the owner chose (WX_POST_EVENTS), never a Special Weather Statement, and confirmed by fetching the alert
// again by its own id. "auto" publishes at once (no delay: a late warning is useless) when AUTO_POST is on, a
// county is in AUTO_POST_COUNTIES and WX_POST_MAX_PER_HOUR is not reached; otherwise it is a draft.
// ONE POST PER ALERT: NWS updates (references) extend, shrink, grow or cancel it as UPDATE lines on the same post;
// when it ends, a last line says so. Pages: every Page whose counties the alert covers.
const WX_POST_DEFAULT_EVENTS = "Tornado Warning, Severe Thunderstorm Warning, Flash Flood Warning, Flood Warning, Tornado Watch, Severe Thunderstorm Watch";
const WX_NEVER = /^(Special Weather Statement|Hazardous Weather Outlook|Short Term Forecast|Test Message|Administrative Message|Child Abduction Emergency|Law Enforcement Warning|Local Area Emergency)$/i;
const WX_EMOJI = [[/Tornado/i, "🌪️"], [/Thunderstorm/i, "⛈️"], [/Flood/i, "🌊"], [/Winter|Snow|Ice|Blizzard|Freez|Sleet/i, "❄️"], [/Wind/i, "💨"]];
const WX_FOOTER = "Source: National Weather Service (weather.gov).";
// The alert types offered on the Settings tab (NWS event names), by group. Any other NWS event name may be added by hand.
// Marine alerts are not offered: they cover marine zones, never counties, so they could not match your counties.
const WX_EVENT_CATALOG = [
  ["Tornado and severe storms", ["Tornado Warning", "Tornado Watch", "Severe Thunderstorm Warning", "Severe Thunderstorm Watch", "Extreme Wind Warning"]],
  ["Flooding", ["Flash Flood Warning", "Flash Flood Watch", "Flood Warning", "Flood Watch", "Flood Advisory", "Coastal Flood Warning", "Coastal Flood Watch", "Coastal Flood Advisory", "Lakeshore Flood Warning"]],
  ["Winter", ["Winter Storm Warning", "Winter Storm Watch", "Winter Weather Advisory", "Blizzard Warning", "Ice Storm Warning", "Snow Squall Warning", "Lake Effect Snow Warning", "Extreme Cold Warning", "Extreme Cold Watch", "Cold Weather Advisory", "Freeze Warning", "Freeze Watch", "Frost Advisory"]],
  ["Wind", ["High Wind Warning", "High Wind Watch", "Wind Advisory"]],
  ["Heat", ["Extreme Heat Warning", "Extreme Heat Watch", "Heat Advisory"]],
  ["Fire and smoke", ["Fire Warning", "Red Flag Warning", "Fire Weather Watch", "Dense Smoke Advisory", "Air Quality Alert"]],
  ["Fog and dust", ["Dense Fog Advisory", "Dust Storm Warning", "Blowing Dust Advisory"]],
  ["Tropical", ["Hurricane Warning", "Hurricane Watch", "Tropical Storm Warning", "Tropical Storm Watch", "Storm Surge Warning", "Storm Surge Watch"]],
  ["Emergencies (issued through the NWS)", ["Evacuation Immediate", "Shelter In Place Warning", "Civil Emergency Message", "Hazardous Materials Warning", "Nuclear Power Plant Warning", "Radiological Hazard Warning", "Earthquake Warning", "911 Telephone Outage Emergency"]],
];
const WX_MODES = ["off", "draft", "auto"];
function wxPostMode(env) { const v = String(env.WX_POST || "off").trim().toLowerCase(); return v === "auto" || v === "draft" ? v : "off"; }
// WX_POST_EVENTS: "Tornado Warning=auto; Flood Warning=draft; ..." A name with no "=mode" follows WX_POST. Returns event (lower case) -> draft | auto.
function wxPostEvents(env) {
  const out = new Map(), base = wxPostMode(env) === "auto" ? "auto" : "draft";
  for (const raw of String(env.WX_POST_EVENTS || WX_POST_DEFAULT_EVENTS).split(/[,;\n]/)) {
    const [name, m] = raw.split("=").map((x) => (x || "").trim());
    const mode = m ? m.toLowerCase() : base;
    if (name && name.toLowerCase() !== "none" && !WX_NEVER.test(name) && (mode === "draft" || mode === "auto")) out.set(name.toLowerCase(), mode);
  }
  return out;
}
function wxEmoji(event) { const m = WX_EMOJI.find(([re]) => re.test(event)); return m ? m[1] : "⚠️"; }
// "915 PM EST" -> "9:15 PM", "2 AM EDT" -> "2 AM".
function wxTimes(s) {
  return String(s)
    .replace(/\b(\d{1,2})(\d{2}) ?(AM|PM)(?:\s+[ECMPA][SD]T)?\b/gi, (m, h, mi, ap) => `${+h}:${mi} ${ap.toUpperCase()}`)
    .replace(/\b(\d{1,2}) ?(AM|PM)\s+[ECMPA][SD]T\b/gi, (m, h, ap) => `${+h} ${ap.toUpperCase()}`)
    .replace(/\b(noon|midnight)\s+[ECMPA][SD]T\b/gi, "$1");
}
function wxShouting(p) { const l = p.replace(/[^A-Za-z]/g, ""); return l.length >= 12 && l.replace(/[^A-Z]/g, "").length / l.length > 0.8; }
// The NWS text as plain paragraphs. Labels ("* WHAT...", "HAZARD...") become "What: ", "Hazard: ".
function wxParagraphs(raw, event) {
  const t = String(raw || "").replace(/\r/g, "").replace(/^\s*(?:&&|\$\$)\s*$/gm, "").replace(/^\s*PRECAUTIONARY\/PREPAREDNESS ACTIONS\.{3}\s*$/gim, "");
  const out = [];
  for (let p of t.split(/\n\s*\n/)) {
    p = p.replace(/\s*\n\s*/g, " ").replace(/^\s*\*\s*/, "").trim();
    if (!p || wxShouting(p)) continue; // all-caps county lists and tag lines: the post's first sentence covers them
    if (/^The National Weather Service in .{2,60} has issued an?$/i.test(p) || /^Until \d/i.test(p)) continue; // the first sentence says these
    p = p.replace(/^([A-Za-z][A-Za-z /'-]{1,60}?)\.{3}\s*/, (m, l) => (/^[A-Z /'-]+$/.test(l) ? l.charAt(0) + l.slice(1).toLowerCase() : l) + ": ");
    if (event && p.toLowerCase().startsWith(event.toLowerCase() + " for: ")) p = "Areas: " + p.slice(event.length + 6);
    p = wxTimes(p).replace(/\s*\.{3,}\s*/g, ", ").replace(/\s+([,.;:])/g, "$1").replace(/,\s*,/g, ",").replace(/[ \t]{2,}/g, " ").replace(/[,;:]\s*$/, ".").trim();
    if (p && !/[.!?)]$/.test(p)) p += ".";
    if (p) out.push(p);
  }
  return out;
}
function wxCountyText(labels) {
  const by = new Map();
  for (const l of labels) { const m = /^(.+?) County, ([A-Z]{2})$/.exec(l) || [null, l, ""]; if (!by.has(m[2])) by.set(m[2], []); by.get(m[2]).push(m[1]); }
  const and = (a) => a.length < 2 ? a.join("") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1];
  const parts = [...by.entries()].map(([st, names]) => `${and(names)} ${names.length > 1 ? "counties" : "County"}${st ? ", " + st : ""}`);
  return parts.length < 2 ? parts.join("") : parts.slice(0, -1).join(", ") + ", and " + parts[parts.length - 1];
}
function wxEnds(p) { return Date.parse(p.ends || p.expires || "") || 0; }
// "9:15 PM", or "7:00 AM Monday" when it ends on a later day.
function wxUntil(ms) {
  const day = (t) => new Date(t).toLocaleDateString("en-US", { timeZone: ZONE });
  return localTime(ms) + (day(ms) !== day(Date.now()) ? " " + new Date(ms).toLocaleDateString("en-US", { timeZone: ZONE, weekday: "long" }) : "");
}
// One watch, one post: the local offices each issue their part of an SPC watch as a separate alert; the watch's
// type and number (VTEC "SV.A.0615", or "WATCH 615" in the text) tie them together.
function wxWatchKey(p) {
  if (!/Watch$/i.test(String(p.event || ""))) return null;
  const v = ((p.parameters && p.parameters.VTEC) || []).map((x) => /\.([A-Z]{2})\.A\.(\d{4})\./.exec(String(x))).find(Boolean);
  const n = v ? Number(v[2]) : Number((/\bWATCH (\d{1,4})\b/i.exec(String(p.description || "")) || [])[1] || 0);
  return n ? `watch:${p.event}:${n}:${new Date(Date.parse(p.sent || "") || Date.now()).getUTCFullYear()}` : null;
}
function wxOffice(p) { if (/Watch$/i.test(String(p.event || ""))) return ""; const m = /^NWS (.+?)(?: [A-Z]{2})?$/.exec(String(p.senderName || "")); return m && !/Storm Prediction/i.test(m[1]) ? m[1] : ""; }
function wxPostText(env, p, labels) {
  const area = wxCountyText(labels), until = wxUntil(wxEnds(p));
  const a = /^[AEIOU]/i.test(p.event) ? "an" : "a";
  const lead = p.messageType === "Alert"
    ? `The National Weather Service${wxOffice(p) ? " in " + wxOffice(p) : ""} has issued ${a} ${p.event} for ${area} until ${until}.`
    : `${a.charAt(0).toUpperCase() + a.slice(1)} ${p.event} is in effect for ${area} until ${until}.`;
  const watchList = /Watch$/i.test(p.event) && /\bwatch (?:\d+ )?(?:remains valid|includes|is in effect)\b/i.test(String(p.description || ""));
  const body = [lead, ...(watchList ? [] : wxParagraphs(p.description, p.event)), ...wxParagraphs(p.instruction, p.event)];
  return `${wxEmoji(p.event)} ${p.event} · ${area} · Until ${until}\n\n${body.join("\n\n")}\n\n${String(env.WX_POST_FOOTER || WX_FOOTER).trim()}`;
}
function wxImage(env, p, labels) {
  if (!imagesOn(env)) return null;
  const short = labels.length === 1 ? labels[0].replace(/ County, /, " Co, ") : wxCountyText(labels).replace(/ count(?:y|ies), /g, " Co, ");
  return { e: wxEmoji(p.event), l1: String(p.event).toUpperCase(), l2: `Until ${wxUntil(wxEnds(p))}`, l3: short.slice(0, 60), mode: "county", q: labels[0] };
}
// Legitimacy: the alert as listed, then fetched again by its own id from api.weather.gov.
function wxLegit(p, now) {
  if (p.status !== "Actual") return `status ${p.status}`;
  if (!["Alert", "Update", "Cancel"].includes(p.messageType)) return `message type ${p.messageType}`;
  if (!/^NWS\b/.test(String(p.senderName || "")) && String(p.sender || "").toLowerCase() !== "w-nws.webmaster@noaa.gov") return "not sent by the NWS";
  if (WX_NEVER.test(String(p.event || ""))) return "never posted";
  if (wxEnds(p) <= now) return "already ended";
  return null;
}
async function wxConfirm(env, f) {
  const url = String(f.id || "");
  if (!url.startsWith("https://api.weather.gov/alerts/")) return "no api.weather.gov id";
  try {
    const r = await fetch(url, { headers: { "User-Agent": wxAgent(env), Accept: "application/geo+json" }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) return `confirm fetch ${r.status}`;
    const q = (safeParse(await r.text()) || {}).properties || {};
    const p = f.properties || {};
    if (q.id !== p.id || q.event !== p.event || q.status !== "Actual" || q.messageType !== p.messageType) return "confirm mismatch";
    return null;
  } catch (e) { return "confirm failed: " + String(e && e.message || e).slice(0, 60); }
}
function wxAgent(env) { return String(env.WX_USER_AGENT || `TLR Scribe (${env.REVIEW_URL || "github.com/msullivan1993/tlr-scribe"})`); }
async function wxRows(db, ids) {
  ids = ids.map(Number).filter(Boolean);
  if (!ids.length) return new Map();
  const r = await db.prepare(`SELECT * FROM wx_posts WHERE post_id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all();
  return new Map((r.results || []).map((x) => [x.post_id, x]));
}
// Which Pages: an NWS post routes by its counties (its first line names them in short form). A storm roundup routes by
// its first line and the county lines above its bullets, so one across many counties, whose first line names only the
// region, still reaches every Page that covers one of them.
function routeText(row, wx) {
  if (wx) return safeParse(wx.counties || "[]").join("; ");
  const lines = String(row.text || "").split("\n");
  if (!/ · Multiple locations · /i.test(lines[0])) return row.text;
  return [lines[0], ...lines.slice(1).map((l) => l.trim()).filter((l) => /^[^,•]{1,40} (?:County|Parish|Borough), [A-Z]{2}$/.test(l))].join("; ");
}
async function wxAppend(env, postId, line, header) {
  for (let i = 0; i < 2; i++) {
    const cur = await (await postsDb(env)).prepare("SELECT * FROM posts WHERE id = ?1").bind(postId).first();
    if (!cur || !["draft", "scheduled", "failed", "published"].includes(cur.state)) return null;
    const parts = String(cur.text).split("\n");
    if (header) parts[0] = header;
    const foot = String(env.WX_POST_FOOTER || WX_FOOTER).trim();
    const body = parts.join("\n").replace(/\s+$/, "");
    const text = body.endsWith(foot) ? body.slice(0, -foot.length).replace(/\s+$/, "") + `\n\n${line}\n\n${foot}` : `${body}\n\n${line}`;
    try {
      const row = cur.state === "published" ? await updateLivePost(env, cur, "nws", text, "NWS update") : await changePost(env, cur.id, "nws", null, { text }, "NWS update");
      await notifyPost(env, row, "updated", null, cur.text);
      return row;
    } catch (e) { if (i) throw e; } // edited on Facebook meanwhile: read it again and add the line to the current text
  }
  return null;
}
async function wxPosts(env, features, labelOf) {
  const mode = wxPostMode(env);
  if (mode === "off" || !reviewOn(env)) return;
  const db = await postsDb(env);
  const now = Date.now(), events = wxPostEvents(env);
  const known = ((await db.prepare("SELECT * FROM wx_posts WHERE closed = 0 OR updated_at > ?1").bind(now - 2 * 86400000).all()).results || [])
    .map((row) => ({ row, ids: new Set(safeParse(row.ids || "[]")), msgs: [] }));
  const fresh = [];
  const list = (features || []).filter((f) => f && f.properties && events.has(String(f.properties.event || "").toLowerCase()))
    .sort((a, b) => Date.parse(a.properties.sent || 0) - Date.parse(b.properties.sent || 0));
  for (const f of list) {
    const p = f.properties;
    const labels = labelOf(p);
    if (!labels.length) continue;
    const wkey = wxWatchKey(p);
    const refs = [...(p.references || []).map((r) => r.identifier), ...(wkey ? [wkey] : [])];
    const msg = { f, p, labels, refs, wkey };
    const hit = known.find((c) => c.ids.has(p.id) || refs.some((x) => c.ids.has(x)))
      || fresh.find((c) => c.msgs.some((m) => m.p.id === p.id || refs.includes(m.p.id) || m.refs.includes(p.id) || (wkey && m.wkey === wkey)));
    if (hit) hit.msgs.push(msg); else fresh.push({ row: null, ids: new Set(), msgs: [msg] });
  }
  const checked = new Map();
  const legit = async (m) => {
    if (!checked.has(m.p.id)) checked.set(m.p.id, wxLegit(m.p, now) || await wxConfirm(env, m.f));
    const why = checked.get(m.p.id);
    if (why) console.warn("NWS alert not posted:", m.p.event, m.p.id, why);
    return !why;
  };
  const stamp = () => localTime(Date.now());
  // New alerts: one post each.
  for (const c of fresh) {
    const ok = [];
    for (const m of c.msgs) if (m.p.messageType !== "Cancel" && await legit(m)) ok.push(m);
    if (!ok.length) continue;
    const last = ok[ok.length - 1];
    const labels = [...new Set(ok.flatMap((m) => m.labels))];
    const text = wxPostText(env, last.p, labels);
    let img = wxImage(env, last.p, labels);
    if (img) img = (await locateImage(env, img)).img;
    const r = await db.prepare(`INSERT INTO posts (incident_id, state, text, image, auto_post_at, created_at, updated_at, version, last_by)
      VALUES (NULL, 'draft', ?1, ?2, NULL, ?3, ?3, 1, 'nws') RETURNING *`).bind(text, img ? JSON.stringify(img) : null, now).first();
    await savePostVersion(db, r.id, 1, "nws", text, `NWS ${last.p.event} (${last.p.id})`);
    const ids = [...new Set(c.msgs.flatMap((m) => [m.p.id, ...m.refs]))];
    await db.prepare("INSERT INTO wx_posts (post_id, ids, event, counties, ends, closed, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?6)")
      .bind(r.id, JSON.stringify(ids), last.p.event, JSON.stringify(labels), wxEnds(last.p), now).run();
    const allowed = countyList(env.AUTO_POST_COUNTIES);
    const inArea = !allowed.length || labels.some((l) => allowed.includes(l.toLowerCase()));
    const perHour = Number(env.WX_POST_MAX_PER_HOUR || 10);
    const recent = Number(((await db.prepare("SELECT COUNT(*) AS n FROM posts WHERE published_by = 'nws' AND published_at > ?1").bind(now - 3600000).first()) || {}).n || 0);
    const evMode = events.get(String(last.p.event).toLowerCase());
    const why = evMode !== "auto" ? null : String(env.AUTO_POST || "off").toLowerCase() !== "on" ? "AUTO_POST is off" : !inArea ? "no county in AUTO_POST_COUNTIES" : recent >= perHour ? "WX_POST_MAX_PER_HOUR reached" : !publisherReady(env) ? "publisher not connected" : null;
    if (evMode === "auto" && !why) {
      try { await publishPost(env, r.id, "nws"); console.log("NWS alert published", r.id, last.p.event); continue; }
      catch (e) { console.error("NWS alert publish failed", r.id, String(e)); }
    }
    if (why) await changePost(env, r.id, "nws", null, { note: `held: ${why}` }, `held: ${why}`);
    await notifyPost(env, await db.prepare("SELECT * FROM posts WHERE id = ?1").bind(r.id).first(), "created", why ? `held: ${why}` : "");
  }
  // Known alerts: extended, shortened, grown, shrunk, cancelled or ended.
  for (const c of known) {
    const row = c.row;
    const ids = new Set(c.ids);
    const newMsgs = c.msgs.filter((m) => !ids.has(m.p.id));
    for (const m of c.msgs) { ids.add(m.p.id); m.refs.forEach((x) => ids.add(x)); }
    if (row.closed) { if (newMsgs.length) await db.prepare("UPDATE wx_posts SET ids = ?1, updated_at = ?2 WHERE post_id = ?3").bind(JSON.stringify([...ids]), now, row.post_id).run(); continue; }
    const good = [];
    for (const m of newMsgs) if (await legit(m)) good.push(m);
    const oldLabels = safeParse(row.counties || "[]");
    const live = c.msgs.filter((m) => m.p.messageType !== "Cancel" && wxEnds(m.p) > now && (!newMsgs.includes(m) || good.includes(m)));
    const latest = live.length ? live.reduce((a, b) => (Date.parse(b.p.sent || 0) > Date.parse(a.p.sent || 0) ? b : a)) : null;
    let line = null, closed = 0, labels = oldLabels, ends = row.ends, header = null;
    if (good.length && !live.length && good.some((m) => m.p.messageType === "Cancel")) {
      line = `UPDATE ${stamp()}: The National Weather Service has cancelled the ${row.event}.`; closed = 1;
    } else if (!c.msgs.length || (!live.length && !good.length)) {
      if (now < Number(row.ends || 0)) continue; // missing from one check before its end: wait for the end time
      line = `UPDATE ${localTime(Number(row.ends) || now)}: The ${row.event} has expired.`; closed = 1;
    } else if (good.length && latest) {
      labels = [...new Set(live.flatMap((m) => m.labels))];
      ends = wxEnds(latest.p);
      const gone = oldLabels.filter((l) => !labels.includes(l)), added = labels.filter((l) => !oldLabels.includes(l));
      const said = [];
      if (added.length) said.push(`The ${row.event} now also includes ${wxCountyText(added)}.`);
      if (gone.length) said.push(`The ${row.event} has been cancelled for ${wxCountyText(gone)}.`);
      if (ends && row.ends && Math.abs(ends - row.ends) >= 60000) said.push(ends > row.ends ? `The ${row.event} has been extended until ${wxUntil(ends)}.` : `The ${row.event} now ends at ${wxUntil(ends)}.`);
      if (said.length) {
        line = `UPDATE ${stamp()}: ${said.join(" ")}`;
        header = `${wxEmoji(row.event)} ${row.event} · ${wxCountyText(labels)} · Until ${wxUntil(ends)}`;
      }
    }
    if (line) {
      let updated;
      try { updated = await wxAppend(env, row.post_id, line, header); }
      catch (e) { console.error("NWS update failed", row.post_id, String(e)); continue; }
      // Grown into another Page's counties (another office's part of the same watch): post it on that Page too.
      if (updated && updated.state === "published" && multiPage(env) && !closed) {
        const have = new Set(((await db.prepare("SELECT page FROM post_pages WHERE post_id = ?1").bind(updated.id).all()).results || []).map((x) => x.page));
        if (((await shareOf(db, updated.id)) || {}).fb_id) have.add("main");
        for (const pg of pagesFor(env, labels.join("; "))) if (!have.has(pg.key)) await publishCopy(env, db, updated, pg);
      }
    }
    await db.prepare("UPDATE wx_posts SET ids = ?1, counties = ?2, ends = ?3, closed = ?4, updated_at = ?5 WHERE post_id = ?6")
      .bind(JSON.stringify([...ids]), JSON.stringify(labels), ends || row.ends, closed, now, row.post_id).run();
  }
}

async function sendDiscord(env, title, text, color, hookUrl, link) {
  const payload = {
    username: env.DISCORD_USERNAME || env.PAGE_NAME || "TLR Scribe",
    embeds: [{
      title: title.slice(0, 256),
      description: String(text || "").slice(0, 4000),
      color: color || 0x95a5a6,
      ...((link || env.REVIEW_URL) ? { url: link || String(env.REVIEW_URL).replace(/\/+$/, "") + "/review" } : {}),
      timestamp: new Date().toISOString(),
    }],
  };
  try {
    const res = await fetch(String(hookUrl || env.DISCORD_WEBHOOK_URL).trim(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) console.warn("discord failed", res.status, (await res.text()).slice(0, 200));
    return res.ok;
  } catch (e) {
    console.warn("discord error", String(e));
    return false;
  }
}

// Review page banner: the NWS watches and warnings the Worker last saw for the covered counties,
// and the storm tracker the bot keeps (only while it changed in the last 6 hours).
async function weatherOut(env) {
  const out = { weather: null, storm: null };
  try {
    const w = env.SEEN ? await env.SEEN.get("wx:latest") : null;
    if (w && w !== "none") out.weather = w;
    const st = await noteGet(env, "storm");
    if (st && st.text && Date.now() - Number(st.updated_at || 0) < 6 * 3600000) {
      const lines = String(st.text).split("\n").filter((x) => x.trim());
      out.storm = { status: lines[0] || "", calls: Math.max(0, lines.length - 1), updated: localTime(st.updated_at), text: st.text };
    }
  } catch (e) { console.warn("weatherOut", e && e.message); }
  return out;
}

function formatLocalTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d)) return "";
  return d.toLocaleTimeString("en-US", { timeZone: ZONE, hour: "numeric", minute: "2-digit" });
}

async function sendPushover(env, title, message, priority, link) {
  const form = new URLSearchParams({
    token: String(env.PUSHOVER_TOKEN).trim(),
    user: String(env.PUSHOVER_USER).trim(),
    title,
    message,
    ...(link && link.url ? { url: link.url, url_title: link.title || "Open" } : env.REVIEW_URL ? { url: String(env.REVIEW_URL).replace(/\/+$/, "") + "/review", url_title: "Open the review page" } : {}),
  });
  if (env.PUSHOVER_SOUND) form.set("sound", String(env.PUSHOVER_SOUND).trim());
  const prio = priority != null ? priority : env.PUSHOVER_PRIORITY;
  if (prio) form.set("priority", String(prio).trim());
  try {
    const res = await fetch("https://api.pushover.net/1/messages.json", {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) console.warn("pushover failed", res.status, (await res.text()).slice(0, 200));
    return res.ok;
  } catch (e) {
    console.warn("pushover error", String(e));
    return false;
  }
}

// Deletes a KV key only if it exists. A delete counts toward KV's daily limit even
// when the key is missing; a read is far cheaper on that limit.
async function kvDelete(env, key) {
  if (env.SEEN && (await env.SEEN.get(key)) != null) await env.SEEN.delete(key);
}

// "Hot" mode: while an incident post was created or changed recently (seen by the notifier),
// bundle context and wake Claude faster so live updates keep up with the radio.
async function ctxTiming(env) {
  const hotMin = Number(env.HOT_MINUTES ?? 60);
  const hotAt = env.SEEN && hotMin > 0 ? Number((await env.SEEN.get("ctx:hot")) || 0) : 0;
  const hot = hotAt && Date.now() - hotAt < hotMin * 60000;
  // "active": an incident post labelled "active" was seen in the last few minutes.
  const actAt = env.SEEN ? Number((await env.SEEN.get("ctx:active")) || 0) : 0;
  const active = actAt && Date.now() - actAt < 5 * 60000;
  let every = Math.max(1, Number(hot ? env.CONTEXT_EVERY_MINUTES_HOT ?? 2 : env.CONTEXT_EVERY_MINUTES || 5));
  let fireGap = Number(hot ? env.CONTEXT_FIRE_EVERY_MINUTES_HOT ?? 3 : env.CONTEXT_FIRE_EVERY_MINUTES || 30);
  if (active) {
    const cap = Number(env.ACTIVE_FIRE_EVERY_MINUTES ?? 2);
    fireGap = Math.min(fireGap, cap);
    every = Math.min(every, cap);
  }
  return { hot: !!hot, active: !!active, every, fireGap };
}

const INCIDENT_START = /^(🔥|🚗|🚓|🌊|⚠️)/u;
// Header: one line "<emoji> <type> · <location> · <place> · <date>" (current), or two lines
// "<emoji> <type> · <place>" + "<location> · <date>" (posts made before Nov 28, 2026).
const HEAD_DATE = /^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2} [AP]M$/;
const OLD_HEAD2 = /· [A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2} [AP]M\s*$/;
// Update lines: "UPDATE 4:53 AM: ..." (current format) or "🔄 4:53 AM: ..." (older posts).
const UPDATE_LINE = /^(🔄\s*(?=\d)|UPDATE\s+(?=\d))/u;
function isUpdateLine(x) { return UPDATE_LINE.test(String(x || "")); }
const CLOSED_WORDS = /\b(cleared|clear(ed)? the scene|command (is |has been )?terminated|terminated command|back in (service|quarters)|returning to (the )?station|returning to quarters|units? (are |were )?returning|disregard|cancell?ed|nothing (was )?found|placed? back in service)\b/i;
function isOngoingText(text) {
  const lines = String(text || "").split("\n").map((x) => x.trim()).filter(Boolean);
  if (!lines.length || !INCIDENT_START.test(lines[0])) return false; // not an incident post (or superseded/pending)
  const summary = lines.find((x, i) => i >= 1 && !isUpdateLine(x) && !x.startsWith("📍") && !(i === 1 && OLD_HEAD2.test(x))) || "";
  if (/\b(responded|was dispatched|were dispatched)\b/i.test(summary)) return false;
  const upd = lines.filter(isUpdateLine);
  if (upd.length && closesPost(upd[upd.length - 1])) return false;
  return true;
}
// "Morehead FD was asked to disregard, and a wrecker was requested" is a partial cancel, not the end:
// disregard/cancelled/nothing found close the post only when the line says nothing is still going on.
const STRONG_CLOSED = /\b(cleared|clear(ed)? the scene|command (is |has been )?terminated|terminated command|back in (service|quarters)|returning to (the )?station|returning to quarters|units? (are |were )?returning|placed? back in service)\b/i;
const STILL_GOING = /\b(requested|responding|en route|on scene|still|working|shut down|closed|blocked|backing up|searching|looking for|remains?)\b/i;
function closesPost(line) {
  if (STRONG_CLOSED.test(line)) return true;
  return CLOSED_WORDS.test(line) && !STILL_GOING.test(line);
}
function postSummary(text) {
  const lines = String(text || "").split("\n").map((x) => x.trim()).filter(Boolean);
  return lines.find((x, i) => i >= 1 && !isUpdateLine(x) && !x.startsWith("📍") && !(i === 1 && OLD_HEAD2.test(x))) || "";
}
// What an edit changed, for the owner's notices: "update" (new UPDATE lines), "timeout" (an ongoing post closed
// with nothing added: the TIMEOUT SWEEP's past-tense switch), "header" (first line changed) or "reworded".
function postChange(prevText, text) {
  const old = new Set(String(prevText || "").split("\n").map((x) => x.trim()).filter(isUpdateLine));
  const added = String(text || "").split("\n").map((x) => x.trim()).filter((x) => isUpdateLine(x) && !old.has(x));
  if (added.length) return { kind: "update", lines: added };
  if (isOngoingText(prevText) && !isOngoingText(text)) return { kind: "timeout" };
  if (String(prevText || "").split("\n")[0] !== String(text || "").split("\n")[0]) return { kind: "header" };
  return { kind: "reworded" };
}

async function noteAlert(env, systemLabel) {
  if (!env.SEEN) return;
  await env.SEEN.put("ctx:lastAlertAt", String(Date.now()));
  if (systemLabel) {
    // Which systems had an alert recently (FOLLOW-UP traffic below), kept for an hour.
    const m = safeParse((await env.SEEN.get("ctx:alertSys")) || "{}") || {};
    const now = Date.now();
    m[String(systemLabel).toLowerCase()] = now;
    for (const k of Object.keys(m)) if (now - m[k] > 3600000) delete m[k];
    await env.SEEN.put("ctx:alertSys", JSON.stringify(m));
  }
}

// FOLLOW-UP TRAFFIC: the fire page often has only a landmark; the EMS or law page on the same system, or a
// state police unit, gives the address minutes later. Such a line is bundled and wakes Claude at once.
const FOLLOW_PLACE = /\b\d{1,6}\s+(?:[A-Z0-9'.-]+\s+){0,4}(?:ROAD|RD|STREET|ST|DRIVE|DR|AVENUE|AVE|LANE|LN|HIGHWAY|HWY|ROUTE|RT|PIKE|BRANCH|HOLLOW|HOLLER|FORK|CREEK|COURT|CT|CIRCLE|WAY|BOULEVARD|BLVD|LOOP|PLACE|TRAIL|RIDGE|BOTTOM|PARKWAY|TERRACE|TER|ALLEY|SPUR|HEIGHTS|ESTATES|TURNPIKE)\b|\b(?:US|KY|WV|OH|VA|STATE ROUTE|STATE HIGHWAY|ROUTE|INTERSTATE|I)[- ]?\d{1,3}\b.{0,40}\b(?:MILE ?MARKER|MM|EXIT|AT|AND|NEAR)\b|\bMILE ?MARKER\s+\d+/i;
const STATE_POLICE_SYS = /state police|highway patrol|\bksp\b|\bwvsp\b|\bvsp\b|\boshp\b/i;
async function followUpCheck(env) {
  const mins = Number(env.CONTEXT_FOLLOW_MINUTES ?? 20);
  if (!(mins > 0) || !env.SEEN) return () => false;
  const m = safeParse((await env.SEEN.get("ctx:alertSys")) || "{}") || {};
  const now = Date.now();
  const recent = new Set(Object.keys(m).filter((k) => now - m[k] < mins * 60000));
  if (!recent.size) return () => false;
  return (r) => {
    const sys = String(r.systemLabel || "").toLowerCase();
    if (!recent.has(sys) && !STATE_POLICE_SYS.test(sys)) return false;
    return FOLLOW_PLACE.test(String(r.transcript || ""));
  };
}

// CONTEXT "on": radio traffic is kept only while an incident is active (an alert within
// CONTEXT_WINDOW_MINUTES). CONTEXT "always": all traffic on CONTEXT_TALKGROUPS is kept, alert or not,
// for profiles where ordinary traffic is the data (railroad).
function contextMode(env) {
  const v = String(env.CONTEXT || "").toLowerCase();
  return v === "on" || v === "always" ? v : "";
}

// Saves non-alert radio traffic from CONTEXT_TALKGROUPS as ONE context batch per
// minute, but only while an incident is active (an alert within CONTEXT_WINDOW_MINUTES),
// or all the time with CONTEXT=always.
// Claude attaches lines that belong to an active incident and ignores the rest.
async function collectContext(env, results, keywords) {
  const mode = contextMode(env);
  if (!mode || !env.SEEN) return 0;
  const windowMs = Number(env.CONTEXT_WINDOW_MINUTES || 60) * 60000;
  const lastAlertAt = Number((await env.SEEN.get("ctx:lastAlertAt")) || 0);
  if (mode === "on" && (!lastAlertAt || Date.now() - lastAlertAt > windowMs)) return 0;
  // Bundle context every CONTEXT_EVERY_MINUTES (default 5) instead of every minute:
  // fewer KV writes and fewer context batches for Claude to read. The poller's 20-minute
  // lookback means nothing is missed in between.
  const { every } = await ctxTiming(env);
  const ctxTalkgroups = list(env.CONTEXT_TALKGROUPS ?? DEFAULT_CONTEXT_TALKGROUPS);
  const pollTgs = list(env.POLL_TALKGROUPS ?? DEFAULT_POLL_TALKGROUPS);
  const minWords = Number(env.CONTEXT_MIN_WORDS || 6);
  // Calls already bundled are remembered by call id, so a call transcribed late (after newer
  // calls were bundled) still gets in.
  const bundled = await bundledCallIds(env, results.map((r) => r.callId));
  // Nothing older than ~10 min before the alert (CONTEXT=always: the poller's window, at most 60 min).
  const floor = mode === "always" ? Date.now() - 60 * 60000 : lastAlertAt - 10 * 60000;
  const isNewCall = (r) => Number(r.timestamp || 0) > floor && !(r.callId != null && bundled.has(String(r.callId)));
  // URGENT CONTEXT: a new line with an incident keyword (crash, fire, shooting...) on a channel the
  // poller doesn't turn into alerts (law, tac, fireground) is bundled right away instead of waiting
  // for the next CONTEXT_EVERY_MINUTES tick, and wakes Claude within CONTEXT_URGENT_FIRE_MINUTES.
  lastBundleUrgent = false;
  lastBundleStrong = false;
  const followUp = await followUpCheck(env);
  let urgentNow = false;
  if (String(env.CONTEXT_URGENT || "on").toLowerCase() !== "off") {
    for (const r of results) {
      if (!isNewCall(r)) continue;
      if (!tgListHas(ctxTalkgroups, r)) continue;
      if (junkReason(String(r.transcript || "").trim())) continue;
      const strong = urgentContextRe(env).test(String(r.transcript || ""));
      if (!(strong || findKeyword(String(r.transcript || "").toLowerCase(), keywords) || followUp(r))) continue;
      if (await alreadySeen(env, r.callId)) continue; // already an alert: it will not be in the bundle
      urgentNow = true;
      if (strong) { lastBundleStrong = true; break; }
    }
  }
  const backlog = (await env.SEEN.get("ctx:backlog")) === "1";
  if (!urgentNow && !backlog && Math.floor(Date.now() / 60000) % every !== 0) return 0;
  if (urgentNow) lastBundleUrgent = true;

  const picked = [];
  let junkDropped = 0;
  for (const r of results) {
    if (!isNewCall(r)) continue;
    const tgLabel = String(r.talkgroupLabel || r.talkgroupName || "");
    if (!tgListHas(ctxTalkgroups, r)) continue;
    const text = String(r.transcript || "").trim();
    if (text.split(/\s+/).length < minWords) continue;
    if (junkReason(text)) { junkDropped++; continue; } // Whisper hallucinations and acknowledgment-only lines
    const lower = text.toLowerCase();
    // Keyword hits on channels the poller watches become alerts there; on any other
    // channel (e.g. KFD3 FTAC) nothing else picks them up, so keep them as context.
    if (findKeyword(lower, keywords) && pollTgs.length && tgListHas(pollTgs, r)) continue;
    if (await alreadySeen(env, r.callId)) continue; // already sent by the webhook
    picked.push({ ...r, tgLabel, text });
  }
  // Corrections: a transcript sent earlier whose text has since changed in TLR (a person
  // corrected it and submitted it for training).
  const corrWin = Number(env.CORRECTION_WINDOW_MINUTES ?? 45);
  const sentMap = corrWin > 0 ? await loadSent(env) : {};
  const corrections = [];
  if (corrWin > 0) {
    for (const r of results) {
      const prev = r.callId != null ? sentMap[r.callId] : null;
      const now = String(r.transcript || "").trim();
      if (prev && now && prev[0] !== textHash(now)) corrections.push({ ...r, tgLabel: String(r.talkgroupLabel || r.talkgroupName || ""), text: now });
    }
  }
  if (!picked.length && !corrections.length) {
    if (backlog) await env.SEEN.delete("ctx:backlog");
    return 0;
  }

  // Oldest first; anything over the limit waits for the next bundle instead of being dropped.
  // CATCH-UP: a busy feed that brings more than one batch's worth is saved as up to CONTEXT_CATCHUP_BATCHES
  // batches in the same minute (default 4), so batches don't fall half an hour behind the radio.
  const maxLines = Number(env.CONTEXT_MAX_LINES || 60);
  const catchUp = Math.min(Math.max(Number(env.CONTEXT_CATCHUP_BATCHES || 4), 1), 10);
  const chunks = [];
  for (let i = 0; i < picked.length && chunks.length < catchUp; i += maxLines) chunks.push(picked.slice(i, i + maxLines));
  if (!chunks.length) chunks.push([]);
  const leftOver = picked.length > maxLines * catchUp;
  // More waiting than this minute's batches hold: bundle again next minute instead of next tick, so a busy
  // feed can't build a backlog older than the poller's 60-minute reach (those lines would be lost).
  if (leftOver) {
    console.warn(`context: ${picked.length} new lines, over ${catchUp} x CONTEXT_MAX_LINES (${maxLines}); the rest go in next minute's batch`);
    await env.SEEN.put("ctx:backlog", "1");
  } else if (backlog) await env.SEEN.delete("ctx:backlog");
  const fmtLine = (r) => {
    const t = r.text.length > 500 ? r.text.slice(0, 499) + "…" : r.text;
    const u = unitsText(r.units);
    const refs = refsText(r.systemRef, r.talkgroupRef);
    return `🎙️ ${[r.systemLabel, r.tgLabel].filter(Boolean).join(" / ")}${refs ? " " + refs : ""} · 🕒 ${formatWhen(r.timestamp, env)}${u ? ` · 🆔 ${u}` : ""}\n📻 "${t}"`;
  };
  let savedLines = 0;
  for (let c = 0; c < chunks.length; c++) {
    const batch = chunks[c];
    const corr = c === 0 ? corrections : [];
    if (!batch.length && !corr.length) continue;
    await radioLabelCalls(env, [...batch, ...corr]);
    const lines = batch.map(fmtLine);
    if (corr.length) {
      lines.push("📝 CORRECTED TRANSCRIPTS (checked and fixed by a person in ThinLine; they replace the earlier machine versions of the same calls)");
      lines.push(...corr.map((r) => "📝 " + fmtLine(r)));
    }
    const text = `📎 CONTEXT (radio traffic, not an alert)\n\n${lines.join("\n\n")}`;
    const d1 = await storeItem(env, "context", { body: text, firstTs: batch.length ? Number(batch[0].timestamp || 0) : null, urgent: lastBundleUrgent ? (urgentContextRe(env).test(batch.map((r) => r.text).join("\n")) ? 2 : 1) : 0 });
    if (!d1.ok) {
      console.warn("context: the radio batch was not saved (will retry next minute)");
      if (c > 0) await env.SEEN.put("ctx:backlog", "1");
      break;
    }
    await rememberBundled(env, [...batch, ...corr]);
    if (batch.length) {
      const newest = Math.max(...batch.map((r) => Number(r.timestamp || 0)));
      await env.SEEN.put("ctx:cursor", String(newest));
    }
    if (corrWin > 0) {
      for (const r of [...batch, ...corr]) if (r.callId != null) sentMap[r.callId] = [textHash(r.text), Number(r.timestamp || Date.now())];
      await saveSent(env, sentMap);
    }
    savedLines += lines.length;
  }
  if (savedLines) console.log(`context: saved ${savedLines} line(s) of radio traffic in ${chunks.length} batch(es)${junkDropped ? ` (${junkDropped} junk line(s) dropped)` : ""}`);
  return savedLines;
}

function formatWhen(ts, env) {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: ZONE,
      hour: "numeric", minute: "2-digit", month: "short", day: "numeric",
    }).format(new Date(Number(ts)));
  } catch {
    return "";
  }
}

// Channels polled for alerts and for context. Empty = every channel the TLR key can see. Set POLL_TALKGROUPS / CONTEXT_TALKGROUPS to a comma-separated list of labels to narrow it.
const DEFAULT_CONTEXT_TALKGROUPS = "";
// A talkgroup list entry is a label ("aar041 lirc road"), a talkgroup ref ("41"), a system/talkgroup
// ref pair ("21111/41") or a whole system ("21111/*"). Pairs keep two systems' AAR channels apart.
function tgListHas(listed, r) {
  if (!listed.length) return true;
  const label = String(r.talkgroupLabel || r.talkgroupName || "").toLowerCase();
  const tg = String(r.talkgroupRef ?? "");
  const sys = String(r.systemRef ?? "");
  return listed.includes(label) || (tg && listed.includes(tg)) || (sys && (listed.includes(`${sys}/${tg}`) || listed.includes(`${sys}/*`)));
}
const DEFAULT_POLL_TALKGROUPS = "";

// Whole-word keyword match, so short codes like "atl" don't match inside other words.
function findKeyword(text, keywords) {
  const t = " " + String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, " ") + " ";
  return keywords.find((k) => {
    const kk = String(k).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    return kk && t.includes(" " + kk + " ");
  });
}


// Words that make a transcript worth posting. Override with POLL_KEYWORDS (comma-separated).
// From the ThinLine keyword lists "Traffic and Fire Incidents" and "Critical",
// minus private medical/mental-health calls. Override with POLL_KEYWORDS (comma-separated).
const DEFAULT_POLL_KEYWORDS =
  "traffic accident,traffic accidents,traffic collision,vehicle collision,crash unknown injuries,crash with reported injuries,crash with entrapment,crash with fatality,hit and run,pedestrian struck,motor vehicle accident,mva,rollover,vehicle rollover,head-on collision,motorcycle accident,bicycle struck,vehicle into structure,vehicle into building,vehicle in water,multi-vehicle,semi rollover,jaws of life,entrapment,ejection,freeway closed,lanes blocked,structure fire,residential structure fire,commercial structure fire,apartment fire,house fire,vehicle fire,brush/grass fire,brush fire,grass fire,wildfire,wildland fire,appliance fire,chimney fire,dumpster fire,electrical fire,transformer fire,explosion,smoke investigation,working fire,fully involved,flames showing,smoke showing,heavy smoke,second alarm,third alarm,defensive operations,offensive attack,fire attack,primary search,knockdown,fire under control,mayday,mutual aid fire,pursuit,subject pursuit,vehicle pursuit,foot pursuit,in pursuit,fleeing vehicle,fleeing suspect,evading,refused to stop,failed to stop,spike strips,stop sticks,pit maneuver,terminate pursuit,pursuit terminated,wrong way driver,reckless driver,stolen vehicle,attempt to locate,atl,active shooter,active shooter incident,officer down,assist officer,shots fired,shooting,stabbing,homicide,homicide or possible homicide,hostage situation,barricaded subject,bomb threat,abduction or kidnapping,amber alert,home invasion,person with gun,person with knife,swat,mass casualties incident,drowning,water rescue,building collapse,aircraft crash,train derailment,hazmat,electrocution,shots being heard,officer needs assistance,officer injured,suspicious package,prisoner escape,civil disturbance/riot,missing juvenile,endangered missing adult,firefighter down,emergency traffic,trapped,gas leak,confined space rescue,trench rescue,high angle rescue,struck by a train,struck by train,hit by a train,hit by train,train vs pedestrian,train vs person,train vs vehicle,train vs car,train versus,pedestrian vs train,person vs train,vehicle vs train,car vs train,vehicle struck by train,train collision";

// ---------------------------------------------------------------------------
// GET /status — health check for every piece, for monitors only: header X-Status-Secret (never in the
// address, so the secret stays out of logs and browser history). People read the same report on the
// setup page (/review/setup, behind the review sign-in), linked from the Settings tab.
// ---------------------------------------------------------------------------
async function handleStatus(request, url, env, ctx) {
  const given = request.headers.get("X-Status-Secret");
  if (!given || !(await secretMatches(given, env.STATUS_SECRET || env.TLR_SECRET))) {
    return json({ ok: false, error: "forbidden" }, 403);
  }
  return json(await statusReport(env));
}
async function statusReport(env) {
  const out = { checkedAt: new Date().toISOString() };

  const flag = (v) => String(v || "").toLowerCase() === "on";

  out.settings = {
    POLL: flag(env.POLL) ? "on" : "OFF",
    CONTEXT: contextMode(env) || "OFF",
    SEEN_kv_binding: env.SEEN ? "connected" : "MISSING (Settings -> Bindings -> KV namespace, name SEEN)",
    TLR_HOST: env.TLR_HOST ? String(env.TLR_HOST) : "MISSING",
    TLR_API_KEY: env.TLR_API_KEY ? "set" : "MISSING",
    CLAUDE_FIRE: env.CLAUDE_FIRE_URL && env.CLAUDE_FIRE_TOKEN ? "set" : "MISSING",
    CLAUDE_FIRE_BACKUP: hasBackup(env) ? `set (AI_ACCOUNT ${aiMode(env)}, in use: ${await aiTarget(env)})` : "not set",
    REVIEW_URL: env.REVIEW_URL || "not set (notice links go nowhere)",
    REVIEW_ACCESS: env.ACCESS_TEAM && env.ACCESS_AUD ? (env.REVIEW_TOKEN && String(env.REVIEW_TOKEN_FALLBACK || "").toLowerCase() === "on" ? "Cloudflare Access + REVIEW_TOKEN fallback" : "Cloudflare Access") : env.REVIEW_TOKEN ? "token only" : "NOT PROTECTED: set ACCESS_TEAM and ACCESS_AUD",
    IMAGE_KEY: env.IMAGE_KEY ? "set" : "MISSING (no map images)",
    PUSHOVER: env.PUSHOVER_TOKEN && env.PUSHOVER_USER ? "set" : "OFF",
    DISCORD: env.DISCORD_WEBHOOK_URL ? "set" : "OFF",
    DISCORD_DRAFTS: env.DISCORD_WEBHOOK_DRAFTS ? "set" : "default",
    DISCORD_UPDATES: env.DISCORD_WEBHOOK_UPDATES ? "set" : "drafts",
    DISCORD_POSTS: env.DISCORD_WEBHOOK_POSTS ? "set" : "default",
    DISCORD_LOG: env.DISCORD_WEBHOOK_LOG ? "set" : "default",
    WAKES: fixedEvery(env) ? `fixed every ${fixedEvery(env)} min, urgent within ${Number(env.WAKE_FIXED_URGENT_MINUTES ?? 3) || "the slot"}` : `event-driven (every ${env.WAKE_EVERY_MINUTES ?? 3} min at most)`,
    recent_wakes: env.SEEN ? (parseList((await env.SEEN.get("wake:log")))).map((w) => `${localTime(w.at)} ${w.ok ? "" : "FAILED "}${w.light ? "(light) " : ""}${w.reason}`) : [],
    ACTIVE_INCIDENT: env.SEEN ? (Date.now() - Number((await env.SEEN.get("ctx:active")) || 0) < 300000 ? "yes (wakes every " + (env.ACTIVE_FIRE_EVERY_MINUTES ?? 2) + " min or faster)" : "no") : "n/a",
  };

  // Facebook
  if (fbReady(env)) {
    try { const me = await fbCall(env, String(env.FB_PAGE_ID), { fields: "name" }, "GET"); out.facebook = `ok (${me.name || env.FB_PAGE_ID})`; }
    catch (e) { out.facebook = `ERROR: ${String(e.message || e).slice(0, 150)}`; }
    if (multiPage(env)) {
      out.facebook_pages = {};
      for (const pg of fbPages(env).slice(1)) {
        const where = `counties: ${pg.counties.length ? pg.counties.join("; ") : `none (set FB_PAGE_COUNTIES_${pg.key})`}`;
        if (!pageReady(pg)) { out.facebook_pages[pg.key] = `not connected (set ${pg.idVar} and ${pg.tokenVar}); ${where}`; continue; }
        try { const me = await fbCall(env, pg.id, { fields: "name" }, "GET", pg); out.facebook_pages[pg.key] = `ok (${me.name || pg.id}); ${where}`; }
        catch (e) { out.facebook_pages[pg.key] = `ERROR: ${String(e.message || e).slice(0, 150)}`; }
      }
      out.facebook_main_counties = fbPages(env)[0].counties.length ? fbPages(env)[0].counties.join("; ") : "every post no other Page takes";
    }
  } else out.facebook = usePubler(env) ? "not used (PUBLISHER=publer)" : "not connected (set FB_PAGE_ID and FB_PAGE_TOKEN)";
  if (insightsOn(env) && env.SEEN) { const st = safeParse((await env.SEEN.get("ins:status")) || "null"); out.post_stats = st ? { last: localTime(st.at), read: st.read, errors: st.errors, error: st.error, skipped_metrics: st.skipped_metrics } : "on, no check yet"; }
  if (usePubler(env)) {
    if (!publerReady(env)) out.publer = "not connected (set PUBLER_KEY, PUBLER_WORKSPACE and PUBLER_ACCOUNTS)";
    else {
      try { await publerCall(env, "/accounts", { method: "GET" }); out.publer = `ok (${publerAccounts(env).length} account(s), daily limit ${Number(env.PUBLER_DAILY_LIMIT || 24)})`; }
      catch (e) { out.publer = `ERROR: ${String(e.message || e).slice(0, 150)}`; }
    }
  }

  // ThinLine transcripts
  if (env.TLR_HOST && env.TLR_API_KEY) {
    try {
      const host = String(env.TLR_HOST).trim().replace(/\/+$/, "");
      const since = Date.now() - 60 * 60000;
      const tr = await fetch(`${host}/api/public/v1/transcripts?dateFrom=${since}&limit=200`, {
        headers: { Authorization: `Bearer ${String(env.TLR_API_KEY).trim()}`, Accept: "application/json" },
        signal: AbortSignal.timeout(15000),
      });
      if (!tr.ok) {
        out.thinline = `ERROR ${tr.status}: ${(await tr.text()).slice(0, 150)}`;
      } else {
        const data = safeParse(await tr.text());
        const results = (data && data.results) || [];
        const tgs = list(env.POLL_TALKGROUPS ?? DEFAULT_POLL_TALKGROUPS);
        const kws = list(env.POLL_KEYWORDS ?? DEFAULT_POLL_KEYWORDS);
        const watched = results.filter((r) => !tgs.length || tgs.includes(String(r.talkgroupLabel || r.talkgroupName || "").toLowerCase()));
        const matches = watched.filter((r) => findKeyword(r.transcript, kws));
        out.thinline = "ok";
        out.lastHour = {
          transcripts: results.length,
          onWatchedChannels: watched.length,
          matchingAlertKeywords: matches.length,
          channelsSeen: [...new Set(results.map((r) => r.talkgroupLabel || r.talkgroupName))].slice(0, 40),
          newestTranscriptAt: results[0] ? new Date(Number(results[0].timestamp)).toISOString() : null,
        };
        if (env.SEEN) {
          const notSaved = [];
          for (const r of matches.slice(0, 20)) if (!(await alreadySeen(env, r.callId))) notSaved.push(r.callId);
          out.lastHour.matchesNotYetSaved = notSaved;
        }
      }
    } catch (e) {
      out.thinline = `ERROR: ${e && e.name === "TimeoutError" ? "timed out" : e}`;
    }
  } else {
    out.thinline = "not configured (TLR_HOST / TLR_API_KEY)";
  }

  out.talkgroupCheck = await talkgroupCheckInfo(env);

  // KV memory
  if (env.SEEN) {
    const keys = await env.SEEN.list({ prefix: "call:", limit: 1000 });
    const t = async (k) => {
      const v = await env.SEEN.get(k);
      return v ? new Date(Number(v)).toISOString() : null;
    };
    out.memory = {
      callsRemembered: keys.list_complete === false ? `${keys.keys.length}+` : keys.keys.length,
      lastAlertSavedAt: await t("ctx:lastAlertAt"),
      contextCursor: await t("ctx:cursor"),
      lastClaudeWake: await t("wake:last"),
      weather: (await env.SEEN.get("wx:latest")) || "not checked yet",
      wakeLock: dbOf(env) ? "D1 (atomic)" : "KV only (can double-wake; bind a D1 database as DB)",
      store: { d1: dbOf(env) ? await d1Counts(env) : "MISSING: bind a D1 database as DB or WAKELOCK", connector: env.MCP_SECRET ? "on (/mcp, header Authorization: Bearer <MCP_SECRET>)" : "off (set MCP_SECRET)" },
    };
  }
  return out;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
// SYSTEM AND TALKGROUP REFS: the IDs ThinLine gives each system and talkgroup ("[21019/1234]").
// Names can be renamed in TLR; refs don't, so the rules match channels.csv by ref first.
function refsText(sysRef, tgRef) {
  const ok = (x) => x != null && String(x).trim() !== "" && String(x) !== "0";
  if (!ok(sysRef) && !ok(tgRef)) return "";
  return `[${ok(sysRef) ? String(sysRef).trim() : "?"}/${ok(tgRef) ? String(tgRef).trim() : "?"}]`;
}

// ---------------------------------------------------------------------------
// Radio unit IDs (P25 radio ID / MDC / FleetSync) from ThinLine, when it provides them.
// Accepts [{unitRef,label,learned}] or plain numbers. Returns e.g. "894 (BRAVO 71), 6 (~Dispatch), 1605" or "".
function unitsText(units) {
  if (!Array.isArray(units) || !units.length) return "";
  const out = [];
  for (const u of units) {
    const ref = u && typeof u === "object" ? u.unitRef : u;
    if (ref == null || ref === 0 || ref === "0") continue;
    // Labels can be free text from a radio's talker alias: keep only short unit-like text (letters, digits, - . /),
    // so a label can't carry instructions to the agent.
    let label = u && typeof u === "object" ? cleanRadioLabel(u.label) : "";
    if (label && u.learned) label = "~" + label; // learned by the Worker (RADIO IDs below), not confirmed
    const t = label ? `${ref} (${label})` : String(ref);
    if (!out.includes(t)) out.push(t);
  }
  return out.join(", ");
}

// ---------------------------------------------------------------------------
// RADIO IDs: the Worker learns who is behind each 🆔 radio ID.
// Every RADIO_EVERY_MINUTES (default 5) the poller's new transcripts are counted per radio: which talkgroups it
// talks on, how often it uses dispatcher wording (callers, "respond to", plate returns) or field-unit wording (en
// route, on scene, show me clear), and which unit number it says at the start or end of its transmissions.
//  - DISPATCH: a radio that carries a large share of a talkgroup, talks like a dispatcher and addresses many
//    different unit numbers is the dispatch console ON THAT TALKGROUP (a console patched onto another talkgroup
//    is not called dispatch there). These labels go to the bot as "(~Dispatch)".
//  - UNIT: a radio that keeps saying the same number ("816 BASE WERE CLEAR") is probably that unit. Shadow mode:
//    shown on the review page's Radios tab only, unless RADIO_UNIT_LABELS=on.
// Labels come only from digits and a fixed word list, never from transcript names. The owner confirms, renames
// or ignores radios on the Radios tab; those choices win and are never relearned. ThinLine's own unit labels
// beat learned ones. Counts fade with a half-life of RADIO_HALF_LIFE_DAYS (default 7), so a radio moved to
// another unit relearns. RADIO_LEARN=off turns all of it off.
// NETWORKS: radio IDs belong to the radio network, not the ThinLine system: one statewide network (WVSIRN,
// MARCS) can span many ThinLine systems, and one ThinLine system can mix two networks. The Radios tab keeps a
// network map (a ThinLine system ref, or system/talkgroup, to a network name; a talkgroup rule beats a system
// rule); anything unmapped is its own network ("sys:<ref>").
// ---------------------------------------------------------------------------
const RADIO_DISPATCH_WORDS = /\b(RESPOND|RESPONSE|CALLERS?|COMPLAINANT|REPORTING PARTY|IN REFERENCE|COMES BACK|COMING BACK|RETURNS|VALID|NO WANTS|NCIC|PAGER|NEED (?:YOU|A UNIT|UNITS) TO|BE ADVISED|ADVISING|ADVISES|ADVISED|STATES|STATING|STATED|YEAR OLD|DISREGARD|SHOW (?:YOU|YOUR)|HAVE YOU|COPY YOU|YOUR TRIP|NUMBER IS)\b/;
const RADIO_UNIT_WORDS = /\b(EN ?ROUTE|ON SCENE|ON LOCATION|ARRIVED|ARRIVING|TRANSPORTING|RESPONDING|SHOW (?:ME|US)|MARK (?:ME|US)|GET ME|PUT ME|IM OUT|ILL BE OUT|OUT WITH|MYSELF|WERE GOING TO BE|ILL BE|IM GOING|WE ARE|WERE|IM|I AM)\b/;
const RADIO_APPARATUS = /^(MEDIC|MED|ENGINE|RESCUE|SQUAD|LADDER|TRUCK|TANKER|BRUSH|CHIEF|BATTALION|CAR|UNIT|AIR|TROOP|AMBULANCE|PATROL)$/;
const RADIO_TEN_CODES = new Set(["10", "104", "108", "1010", "1023", "1097", "1098", "1076"]);

function radiosOn(env) { return !!dbOf(env) && String(env.RADIO_LEARN || "on").trim().toLowerCase() !== "off"; }
function radioUnitLabelsOn(env) { return String(env.RADIO_UNIT_LABELS || "").trim().toLowerCase() === "on"; }
function radioHalfLife(env) { return Math.max(0.5, Number(env.RADIO_HALF_LIFE_DAYS || 7)) * 86400000; }
function radioRef(u) {
  const ref = u && typeof u === "object" ? u.unitRef : u;
  if (ref == null || ref === 0 || ref === "0") return "";
  const s = String(ref).trim();
  return /^[A-Za-z0-9-]{1,16}$/.test(s) ? s : "";
}
function radioTgKey(sysRef, tgRef) { return `${String(sysRef ?? "?").trim() || "?"}/${String(tgRef ?? "?").trim() || "?"}`; }
function cleanNetName(x) { return String(x || "").replace(/[^A-Za-z0-9 _.-]/g, "").replace(/\s+/g, " ").trim().slice(0, 40); }
function cleanRadioLabel(x) { return String(x || "").replace(/[^A-Za-z0-9 .\/-]/g, "").replace(/\s+/g, " ").trim().slice(0, 16); }

let radioSchemaReady = null;
async function radioDb(env) {
  const db = await store(env);
  if (!db) return null;
  if (!radioSchemaReady) {
    radioSchemaReady = db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS radio_ids (k TEXT PRIMARY KEY, network TEXT NOT NULL, unit_ref TEXT NOT NULL,
        system_label TEXT, n REAL NOT NULL DEFAULT 0, first_seen INTEGER, last_seen INTEGER, stats TEXT NOT NULL DEFAULT '{}',
        learned_role TEXT, learned_label TEXT, learned_tgs TEXT, owner_state TEXT, owner_role TEXT, owner_label TEXT, owner_at INTEGER)`),
      db.prepare("CREATE INDEX IF NOT EXISTS radio_ids_seen ON radio_ids(last_seen)"),
      db.prepare("CREATE TABLE IF NOT EXISTS radio_networks (rule TEXT PRIMARY KEY, network TEXT NOT NULL, created_at INTEGER NOT NULL)"),
    ]).catch((e) => { radioSchemaReady = null; throw e; });
  }
  await radioSchemaReady;
  return db;
}

// Network map: { "5454": "WVSIRN", "54011/4109": "WVSIRN" }. Cached for a minute per isolate.
let radioNetCache = null, radioNetAt = 0;
async function radioNetworks(env, fresh) {
  if (!fresh && radioNetCache && Date.now() - radioNetAt < 60000) return radioNetCache;
  const db = await radioDb(env);
  const rows = db ? await db.prepare("SELECT rule, network FROM radio_networks").all() : { results: [] };
  radioNetCache = Object.fromEntries((rows.results || []).map((r) => [String(r.rule), String(r.network)]));
  radioNetAt = Date.now();
  return radioNetCache;
}
function radioNetworkOf(map, sysRef, tgRef) {
  return map[radioTgKey(sysRef, tgRef)] || map[String(sysRef ?? "").trim()] || `sys:${String(sysRef ?? "?").trim() || "?"}`;
}

// Unit numbers said at the start (first 3 words) or end (last 2 words) of a transmission, with an apparatus word
// when one comes first ("MEDIC 5"). 10-codes ("10 4" heard as 104) are skipped.
function radioEdgeNumbers(text) {
  const w = String(text || "").toUpperCase().replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  const out = new Set();
  const pick = (from, to) => {
    for (let i = from; i < to; i++) {
      const x = w[i];
      if (!/^\d{1,5}$/.test(x) || RADIO_TEN_CODES.has(x) || (i > 0 && w[i - 1] === "10")) continue;
      const app = i > 0 && RADIO_APPARATUS.test(w[i - 1]) ? w[i - 1] : "";
      out.add(app ? `${app} ${x}` : x);
      return;
    }
  };
  pick(0, Math.min(3, w.length));
  pick(Math.max(0, w.length - 2), w.length);
  return [...out];
}

function radioDecay(x, f) { return Math.round(x * f * 1000) / 1000; }
function radioDecayStats(s, now, hl) {
  const f = s.t ? Math.pow(0.5, Math.max(0, now - s.t) / hl) : 1;
  if (f < 1) {
    s.d = radioDecay(s.d || 0, f); s.u = radioDecay(s.u || 0, f); s.e = radioDecay(s.e || 0, f);
    for (const k of Object.keys(s.nums || {})) s.nums[k] = radioDecay(s.nums[k], f);
    for (const v of Object.values(s.tg || {})) { v.n = radioDecay(v.n || 0, f); v.d = radioDecay(v.d || 0, f); v.u = radioDecay(v.u || 0, f); }
  }
  s.t = now;
  return f;
}
function radioTop(obj, keep, by = (v) => v) {
  const e = Object.entries(obj || {}).sort((a, b) => by(b[1]) - by(a[1])).slice(0, keep);
  return Object.fromEntries(e);
}

// Decides a radio's learned role from its (decayed) counts and the talkgroup totals.
function radioJudge(row, s, tgTotals) {
  // Count "114" and "MEDIC 114" as the same number; the label uses the apparatus word when one was heard.
  const byNum = {};
  for (const [k, v] of Object.entries(s.nums || {})) {
    const num = k.split(" ").pop(), app = k.includes(" ") ? k.split(" ")[0] : "";
    const x = (byNum[num] = byNum[num] || { w: 0, app: "", appW: 0 });
    x.w += v;
    if (app && v > x.appW) { x.app = app; x.appW = v; }
  }
  const nums = Object.entries(byNum).map(([num, x]) => [x.app ? `${x.app} ${num}` : num, x.w]).sort((a, b) => b[1] - a[1]);
  const top = nums[0];
  const topf = top && s.e > 0 ? top[1] / s.e : 0;
  const spread = s.e >= 5 ? 1 - topf : 0.5;
  const dispTgs = [];
  if (row.n >= 15) {
    for (const [tg, v] of Object.entries(s.tg || {})) {
      if (!(v.n >= 8)) continue;
      const total = Math.max(v.n, (tgTotals[tg] && tgTotals[tg][0]) || 0);
      const share = total > 0 ? v.n / total : 0;
      const score = (v.d - v.u) / v.n + share + 0.5 * spread;
      if (score >= 0.75) dispTgs.push(tg);
    }
  }
  if (dispTgs.length) return { role: "dispatch", label: "Dispatch", tgs: dispTgs };
  if (top && s.e >= 5 && top[1] >= 4 && topf >= 0.5) {
    const [app, num] = top[0].includes(" ") ? top[0].split(" ") : ["UNIT", top[0]];
    return { role: "unit", label: cleanRadioLabel(`${app.charAt(0)}${app.slice(1).toLowerCase()} ${num}`), tgs: [] };
  }
  return { role: null, label: null, tgs: [] };
}

// Called by the poller with its transcripts (oldest first). Counts only calls not counted before (a cursor in
// KV), and only those at least 3 minutes old, so most have their transcript by then.
async function radioLearn(env, results) {
  if (!radiosOn(env) || !env.SEEN) return 0;
  const every = Math.max(1, Number(env.RADIO_EVERY_MINUTES || 5));
  if (Math.floor(Date.now() / 60000) % every !== 0) return 0;
  const now = Date.now(), upto = now - 3 * 60000, hl = radioHalfLife(env);
  const cursor = Number((await env.SEEN.get("radio:cursor")) || 0);
  const fresh = results.filter((r) => { const ts = Number(r.timestamp || 0); return ts > cursor && ts <= upto; });
  if (!fresh.length) return 0;
  const db = await radioDb(env);
  const nets = await radioNetworks(env);
  const tgNote = await noteGet(env, "radio:tg");
  const tgTotals = (tgNote && safeParse(tgNote.text)) || {};
  const seen = new Map(); // key -> { network, ref, sys, calls: [...] }
  const dupSeen = new Map();
  for (const r of fresh) {
    const tg = radioTgKey(r.systemRef, r.talkgroupRef);
    const tot = tgTotals[tg] || [0, now];
    tot[0] = radioDecay(tot[0], Math.pow(0.5, Math.max(0, now - tot[1]) / hl)) + 1;
    tot[1] = now;
    tot[2] = String(r.talkgroupLabel || r.talkgroupName || tot[2] || "").slice(0, 40);
    tgTotals[tg] = tot;
    const refs = [...new Set((Array.isArray(r.units) ? r.units : []).map(radioRef).filter(Boolean))];
    if (!refs.length) continue;
    const net = radioNetworkOf(nets, r.systemRef, r.talkgroupRef);
    // One transmission can reach ThinLine twice (a master feed plus a sub-system of the same network, e.g. a
    // statewide trunk and a county site): the same radio, network and words within 10 s count once.
    const dupKey = `${net}|${refs.join(",")}|${String(r.transcript || "").trim().toUpperCase()}`;
    const ts = Number(r.timestamp || now);
    if (String(r.transcript || "").trim() && dupSeen.has(dupKey) && Math.abs(ts - dupSeen.get(dupKey)) < 10000) continue;
    dupSeen.set(dupKey, ts);
    const text = refs.length === 1 && !junkReason(String(r.transcript || "").trim()) ? String(r.transcript || "").toUpperCase() : "";
    for (const ref of refs) {
      const k = `${net}|${ref}`;
      if (!seen.has(k)) seen.set(k, { network: net, ref, sys: String(r.systemLabel || ""), calls: [] });
      seen.get(k).calls.push({ tg, tgLabel: tot[2], text, ts: Number(r.timestamp || now) });
    }
  }
  const keys = [...seen.keys()];
  const old = new Map();
  for (let i = 0; i < keys.length; i += 90) {
    const part = keys.slice(i, i + 90);
    const rows = await db.prepare(`SELECT * FROM radio_ids WHERE k IN (${part.map((_, j) => "?" + (j + 1)).join(",")})`).bind(...part).all();
    for (const row of rows.results || []) old.set(row.k, row);
  }
  const writes = [];
  for (const [k, x] of seen) {
    const prev = old.get(k);
    const s = (prev && safeParse(prev.stats)) || {};
    s.nums = s.nums || {}; s.tg = s.tg || {};
    const f = radioDecayStats(s, now, hl);
    let n = radioDecay(prev ? Number(prev.n || 0) : 0, f);
    for (const c of x.calls) {
      n += 1;
      const t = (s.tg[c.tg] = s.tg[c.tg] || { n: 0, d: 0, u: 0 });
      t.n += 1; t.l = c.tgLabel;
      if (!c.text) continue;
      const d = RADIO_DISPATCH_WORDS.test(c.text) ? 1 : 0, u = RADIO_UNIT_WORDS.test(c.text) ? 1 : 0;
      t.d += d; t.u += u; s.d = (s.d || 0) + d; s.u = (s.u || 0) + u;
      const nums = radioEdgeNumbers(c.text);
      if (nums.length) { s.e = (s.e || 0) + 1; for (const v of nums) s.nums[v] = (s.nums[v] || 0) + 1; }
    }
    s.nums = radioTop(s.nums, 12);
    s.tg = radioTop(s.tg, 8, (v) => v.n);
    n = Math.round(n * 1000) / 1000;
    const j = radioJudge({ n }, s, tgTotals);
    const last = Math.max(...x.calls.map((c) => c.ts)), first = Math.min(...x.calls.map((c) => c.ts));
    writes.push(db.prepare(`INSERT INTO radio_ids (k, network, unit_ref, system_label, n, first_seen, last_seen, stats, learned_role, learned_label, learned_tgs)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
      ON CONFLICT(k) DO UPDATE SET system_label = excluded.system_label, n = excluded.n, last_seen = excluded.last_seen, stats = excluded.stats,
        learned_role = excluded.learned_role, learned_label = excluded.learned_label, learned_tgs = excluded.learned_tgs`)
      .bind(k, x.network, x.ref, x.sys.slice(0, 60), n, prev ? prev.first_seen : first, last, JSON.stringify(s), j.role, j.label, j.tgs.length ? JSON.stringify(j.tgs) : null));
  }
  // Talkgroup totals: drop ones that faded out, keep the busiest 400.
  const tgKeep = Object.entries(tgTotals).filter(([, v]) => v[0] >= 0.5).sort((a, b) => b[1][0] - a[1][0]).slice(0, 400);
  const done = () => env.SEEN.put("radio:cursor", String(Math.max(...fresh.map((r) => Number(r.timestamp || 0)))));
  for (let i = 0; i < writes.length; i += 50) {
    try { await db.batch(writes.slice(i, i + 50)); }
    catch (e) {
      // Earlier chunks are saved: move the cursor anyway, so the next run doesn't count those calls twice
      // (missing a few calls' worth of learning is better than inflating the scores).
      if (i > 0) await done().catch(() => {});
      throw e;
    }
  }
  await noteSet(env, "radio:tg", JSON.stringify(Object.fromEntries(tgKeep)));
  await done();
  return writes.length;
}

// Adds labels to calls' units for the bot: [{unitRef, label, learned}]. Owner choices first, then ThinLine's own
// label, then learned dispatch (only on the talkgroups where it was learned), then learned unit labels
// (RADIO_UNIT_LABELS=on). Never throws: on any error the calls keep their units as they were.
async function radioLabelCalls(env, calls) {
  if (!radiosOn(env) || !calls || !calls.length) return calls;
  try {
    const db = await radioDb(env);
    const nets = await radioNetworks(env);
    const want = new Set();
    for (const r of calls) for (const u of Array.isArray(r.units) ? r.units : []) {
      const ref = radioRef(u);
      if (ref) want.add(`${radioNetworkOf(nets, r.systemRef, r.talkgroupRef)}|${ref}`);
    }
    if (!want.size) return calls;
    const keys = [...want], rows = new Map();
    for (let i = 0; i < keys.length; i += 90) {
      const part = keys.slice(i, i + 90);
      const res = await db.prepare(`SELECT k, learned_role, learned_label, learned_tgs, owner_state, owner_role, owner_label FROM radio_ids WHERE k IN (${part.map((_, j) => "?" + (j + 1)).join(",")})`).bind(...part).all();
      for (const row of res.results || []) rows.set(row.k, row);
    }
    const unitsOn = radioUnitLabelsOn(env);
    for (const r of calls) {
      if (!Array.isArray(r.units) || !r.units.length) continue;
      const net = radioNetworkOf(nets, r.systemRef, r.talkgroupRef), tg = radioTgKey(r.systemRef, r.talkgroupRef);
      r.units = r.units.map((u) => {
        const ref = radioRef(u);
        const tlrLabel = u && typeof u === "object" ? u.label : "";
        const row = ref ? rows.get(`${net}|${ref}`) : null;
        if (!row) return u;
        if (row.owner_state === "ignored") return { unitRef: ref };
        if (row.owner_state === "set") return { unitRef: ref, label: row.owner_label || (row.owner_role === "dispatch" ? "Dispatch" : "") };
        if (tlrLabel) return u;
        if (row.learned_role === "dispatch" && (parseList(row.learned_tgs)).includes(tg)) return { unitRef: ref, label: "Dispatch", learned: true };
        if (row.learned_role === "unit" && unitsOn && row.learned_label) return { unitRef: ref, label: row.learned_label, learned: true };
        return u;
      });
    }
  } catch (e) {
    console.warn("radio labels skipped:", e && e.message ? e.message : e);
  }
  return calls;
}

// Radios tab: radios that look like they belong to one network but are mapped to two (the same long radio IDs
// heard on both). Lists the talkgroups on each side where they were heard; the page maps those into one named network.
async function radioSuggestions(env, db) {
  const res = await db.prepare("SELECT network, unit_ref, stats FROM radio_ids WHERE length(unit_ref) >= 5 AND last_seen > ?1").bind(Date.now() - 14 * 86400000).all();
  const byRef = new Map(), size = new Map();
  for (const r of res.results || []) {
    size.set(r.network, (size.get(r.network) || 0) + 1);
    if (!byRef.has(r.unit_ref)) byRef.set(r.unit_ref, []);
    byRef.get(r.unit_ref).push(r);
  }
  const pairs = new Map();
  for (const [ref, list] of byRef) {
    if (list.length < 2) continue;
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      let [a, b] = [list[i], list[j]];
      if ((size.get(b.network) || 0) > (size.get(a.network) || 0)) [a, b] = [b, a]; // a = the bigger network
      const key = `${a.network}\u0000${b.network}`;
      if (!pairs.has(key)) pairs.set(key, { into: a.network, from: b.network, refs: [], tgs: {}, intoTgs: {} });
      const p = pairs.get(key);
      p.refs.push(ref);
      for (const [row, into] of [[b, p.tgs], [a, p.intoTgs]]) {
        const st = safeParse(row.stats) || {};
        for (const [tg, v] of Object.entries(st.tg || {})) if (/^\d+\/\d+$/.test(tg)) into[tg] = into[tg] || (v && v.l) || "";
      }
    }
  }
  return [...pairs.values()].filter((p) => p.refs.length >= 3).sort((x, y) => y.refs.length - x.refs.length).slice(0, 10)
    .map((p) => ({ into: p.into, from: p.from, shared: p.refs.length, examples: p.refs.slice(0, 4), talkgroups: Object.entries(p.tgs).slice(0, 12).map(([tg, label]) => ({ tg, label })),
      intoTalkgroups: Object.entries(p.intoTgs).slice(0, 12).map(([tg, label]) => ({ tg, label })) }));
}

async function radioReviewApi(route, request, url, body, env) {
  const db = await radioDb(env);
  const ok = (o) => json(o);
  if (route === "radios" && request.method === "GET") {
    const q = String(url.searchParams.get("q") || "").trim().slice(0, 40);
    const show = String(url.searchParams.get("show") || "");
    const where = [], args = [];
    if (q) { args.push(`%${q}%`); where.push(`(unit_ref LIKE ?${args.length} OR network LIKE ?${args.length} OR system_label LIKE ?${args.length} OR learned_label LIKE ?${args.length} OR owner_label LIKE ?${args.length} OR stats LIKE ?${args.length})`); }
    if (show === "dispatch") where.push("(learned_role = 'dispatch' OR owner_role = 'dispatch')");
    if (show === "unit") where.push("learned_role = 'unit' AND owner_state IS NULL");
    if (show === "owner") where.push("owner_state IS NOT NULL");
    const sql = `SELECT * FROM radio_ids ${where.length ? "WHERE " + where.join(" AND ") : ""}
      ORDER BY (owner_state IS NULL AND learned_role = 'dispatch') DESC, (owner_state IS NULL AND learned_role = 'unit') DESC, n DESC LIMIT 2000`;
    const rows = await db.prepare(sql).bind(...args).all();
    const totals = await db.prepare("SELECT count(*) AS radios, sum(learned_role = 'dispatch') AS dispatch, sum(learned_role = 'unit') AS units, sum(owner_state IS NOT NULL) AS owner FROM radio_ids").first();
    const nets = await db.prepare("SELECT rule, network FROM radio_networks ORDER BY network, rule").all();
    return ok({
      on: radiosOn(env), unitLabels: radioUnitLabelsOn(env), totals,
      networks: nets.results || [],
      suggestions: await radioSuggestions(env, db),
      radios: (rows.results || []).map((r) => {
        const st = safeParse(r.stats) || {};
        const tgs = Object.entries(st.tg || {}).sort((a, b) => b[1].n - a[1].n).slice(0, 4).map(([tg, v]) => ({ tg, label: v.l || "", n: Math.round(v.n) }));
        const top = Object.entries(st.nums || {}).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k} ×${Math.round(v)}`);
        return { k: r.k, network: r.network, unit_ref: r.unit_ref, system: r.system_label, heard: Math.round(r.n), last: r.last_seen ? localTime(r.last_seen) : "", last_ms: r.last_seen || 0,
          learned_role: r.learned_role, learned_label: r.learned_label, learned_tgs: parseList(r.learned_tgs),
          owner_state: r.owner_state, owner_role: r.owner_role, owner_label: r.owner_label, talkgroups: tgs, says: top };
      }),
    });
  }
  // Systems and talkgroups for the network map dropdowns: ThinLine's list from the daily talkgroup check, plus
  // any talkgroup the radio learner has heard (labels from the transcripts).
  if (route === "radios/channels" && request.method === "GET") {
    const snap = (env.SEEN && safeParse((await env.SEEN.get("tg:snap")) || "null")) || {};
    const heard = safeParse(((await noteGet(env, "radio:tg")) || {}).text || "{}") || {};
    const sys = new Map(), tgs = new Map();
    for (const [k, v] of Object.entries(snap)) {
      if (!/^\d+\/\d+$/.test(k)) continue;
      const [sr] = k.split("/");
      if (!sys.has(sr)) sys.set(sr, v[0] || "");
      tgs.set(k, v[1] || v[2] || "");
    }
    for (const [k, v] of Object.entries(heard)) {
      if (!/^\d+\/\d+$/.test(k)) continue;
      const [sr] = k.split("/");
      if (!sys.has(sr)) sys.set(sr, "");
      if (!tgs.get(k)) tgs.set(k, (v && v[2]) || "");
    }
    const rows = await db.prepare("SELECT DISTINCT network, system_label, stats FROM radio_ids WHERE network LIKE 'sys:%' LIMIT 3000").all();
    for (const r of rows.results || []) { const sr = r.network.slice(4); if (sys.has(sr) && !sys.get(sr) && r.system_label) sys.set(sr, r.system_label); }
    return ok({
      systems: [...sys].map(([ref, label]) => ({ ref, label })).sort((a, b) => (a.label || "~").localeCompare(b.label || "~") || Number(a.ref) - Number(b.ref)),
      talkgroups: [...tgs].map(([key, label]) => ({ key, label })).sort((a, b) => a.key.split("/")[0].localeCompare(b.key.split("/")[0]) || String(a.label).localeCompare(String(b.label))),
      fromThinLine: Object.keys(snap).length > 0,
    });
  }
  // One radio's recent lines, from the alerts and radio batches this Worker already saved (D1_KEEP_DAYS).
  // Nothing is fetched from ThinLine. Lines are matched by exact radio ID and by network.
  if (route === "radios/lines" && request.method === "GET") {
    const k = String(url.searchParams.get("k") || "");
    const row = await db.prepare("SELECT network, unit_ref FROM radio_ids WHERE k = ?1").bind(k).first();
    if (!row) return json({ error: "radio not found" }, 404);
    const nets = await radioNetworks(env);
    const items = await db.prepare("SELECT kind, body FROM items WHERE body LIKE ?1 ORDER BY id DESC LIMIT 300").bind(`%🆔%${row.unit_ref}%`).all();
    const hasRef = (ids) => String(ids || "").replace(/\([^)]*\)/g, "").split(",").map((x) => x.trim()).includes(row.unit_ref);
    const out = [];
    for (const it of items.results || []) {
      if (out.length >= 60) break;
      const body = String(it.body || "");
      if (it.kind === "context") {
        for (const blk of body.split("\n\n")) {
          const m = blk.replace(/^📝 /, "").match(/^🎙️ (.*?)(?: \[(\d+|\?)\/(\d+|\?)\])? · 🕒 ([^·\n]*?)(?: · 🆔 ([^\n]*))?\n📻 "([\s\S]*)"$/);
          if (!m || !hasRef(m[5]) || radioNetworkOf(nets, m[2], m[3]) !== row.network) continue;
          out.push({ when: m[4].trim(), channel: m[1].trim(), text: m[6], kind: "radio" });
          if (out.length >= 60) break;
        }
      } else {
        const lines = body.split("\n");
        const head = lines[0] || "", units = (lines.find((l) => l.startsWith("🆔 Units: ")) || "").slice(10);
        const refs = head.match(/\[(\d+|\?)\/(\d+|\?)\]\s*$/);
        if (!hasRef(units) || !refs || radioNetworkOf(nets, refs[1], refs[2]) !== row.network) continue;
        const tx = (lines.find((l) => l.startsWith("📻 ")) || "").replace(/^📻 "?|"$/g, "");
        out.push({ when: ((lines.find((l) => l.startsWith("🕒 ")) || "").slice(2)).trim(), channel: head.replace(/^\S+\s+/, "").replace(/\s*\[[^\]]*\]\s*$/, ""), text: tx, kind: "alert" });
      }
    }
    return ok({ lines: out, keep_days: Number(env.D1_KEEP_DAYS || 3) });
  }
  // Labels per ThinLine system and radio ID, for importing into ThinLine's unit settings or a spreadsheet.
  // Default: only labels you set. ?learned=1 adds learned ones (marked "learned"). One row per ThinLine system
  // the radio was heard on, since ThinLine keeps units per system.
  if (route === "radios/export" && request.method === "GET") {
    const learned = url.searchParams.get("learned") === "1";
    const rows = await db.prepare(`SELECT network, unit_ref, stats, learned_role, learned_label, owner_state, owner_role, owner_label FROM radio_ids
      WHERE owner_state = 'set'${learned ? " OR (owner_state IS NULL AND learned_role IS NOT NULL)" : ""} ORDER BY network, unit_ref`).all();
    const csv = (v) => /[",\n]/.test(String(v ?? "")) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? "");
    const lines = ["system_ref,unit_ref,label,role,source,network"];
    for (const r of rows.results || []) {
      const st = safeParse(r.stats) || {};
      const systems = [...new Set(Object.keys(st.tg || {}).map((k) => k.split("/")[0]).filter((s) => /^\d+$/.test(s)))];
      if (!systems.length && r.network.startsWith("sys:")) systems.push(r.network.slice(4));
      const own = r.owner_state === "set";
      const label = own ? (r.owner_label || (r.owner_role === "dispatch" ? "Dispatch" : "")) : r.learned_label;
      for (const s of systems) lines.push([s, r.unit_ref, label, own ? r.owner_role : r.learned_role, own ? "owner" : "learned", r.network].map(csv).join(","));
    }
    return new Response(lines.join("\n") + "\n", { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="radio-labels${learned ? "-all" : ""}.csv"`, "Cache-Control": "no-store" } });
  }
  if (route === "radios/set" && request.method === "POST") {
    const k = String(body.k || "");
    const row = await db.prepare("SELECT * FROM radio_ids WHERE k = ?1").bind(k).first();
    if (!row) return json({ error: "radio not found" }, 404);
    let state = null, role = null, label = null;
    if (body.action === "confirm") {
      if (!row.learned_role) return json({ error: "Nothing learned to confirm yet. Use Rename instead." }, 400);
      state = "set"; role = row.learned_role; label = row.learned_label;
    } else if (body.action === "rename") {
      label = cleanRadioLabel(body.label);
      if (!label) return json({ error: "Type a unit or role, e.g. Medic 5 or Dispatch." }, 400);
      state = "set"; role = /^dispatch$/i.test(label) ? "dispatch" : "unit";
      if (role === "dispatch") label = "Dispatch";
    } else if (body.action === "ignore") {
      state = "ignored";
    } else if (body.action !== "reset") return json({ error: "unknown action" }, 400);
    await db.prepare("UPDATE radio_ids SET owner_state = ?1, owner_role = ?2, owner_label = ?3, owner_at = ?4 WHERE k = ?5").bind(state, role, label, state ? Date.now() : null, k).run();
    return ok({ ok: true });
  }
  if (route === "radios/network" && request.method === "POST") {
    const rule = String(body.rule || "").trim();
    if (!/^\d{1,12}(\/\d{1,12})?$/.test(rule)) return json({ error: "Give a ThinLine system ref (e.g. 5454) or system/talkgroup (e.g. 54011/4109)." }, 400);
    if (body.remove) await db.prepare("DELETE FROM radio_networks WHERE rule = ?1").bind(rule).run();
    else {
      const network = cleanNetName(body.network);
      if (!network || /^\s*sys:/i.test(String(body.network || ""))) return json({ error: "Give the network a name, e.g. WVSIRN." }, 400);
      await db.prepare("INSERT INTO radio_networks (rule, network, created_at) VALUES (?1, ?2, ?3) ON CONFLICT(rule) DO UPDATE SET network = excluded.network").bind(rule, network, Date.now()).run();
    }
    await radioNetworks(env, true);
    return ok({ ok: true });
  }
  return null;
}

function buildText(alert, env) {
  const meta = alert.metadata || {};

  const prefix = env.PREFIX ?? "🚨";
  const headline = alert.message || [meta.systemLabel, meta.talkgroupLabel].filter(Boolean).join(" / ");
  const refs = refsText(meta.systemRef, meta.talkgroupRef);
  const head = [prefix, headline].filter(Boolean).join(" ") + (refs ? " " + refs : "");

  let when = "";
  if (alert.timestamp) {
    try {
      when = new Intl.DateTimeFormat("en-US", {
        timeZone: ZONE,
        hour: "numeric",
        minute: "2-digit",
        month: "short",
        day: "numeric",
      }).format(new Date(Number(alert.timestamp)));
    } catch {
      when = ""; /* bad timezone or timestamp: skip the time line */
    }
  }

  const hashtags = (env.HASHTAGS || "").trim();
  const max = parseInt(env.MAX_CHARS || "280", 10) || 280;
  if (when) when = `🕒 ${when}`;
  const uText = unitsText(meta.units);
  const unitsLine = uText ? `🆔 Units: ${uText}` : "";
  const fixed = [head, when, unitsLine, hashtags].filter(Boolean).join("\n");

  // The transcript gets whatever room is left, so the headline/time/hashtags always survive.
  let transcript = "";
  const includeTranscript = String(env.INCLUDE_TRANSCRIPT ?? "true").toLowerCase() !== "false";
  const raw = includeTranscript && alert.transcription ? String(alert.transcription).trim() : "";
  if (raw) {
    const room = max - fixed.length - 6; // newline + "📻" (2 UTF-16 units) + space + two quote marks
    if (room >= 20) {
      transcript = raw.length > room ? raw.slice(0, room - 1).trimEnd() + "…" : raw;
      transcript = `📻 "${transcript}"`;
    }
  }

  let out = [head, transcript, when, unitsLine, hashtags].filter(Boolean).join("\n");
  if (out.length > max) out = out.slice(0, max - 1) + "…";

  // Promo line is always added at the end and does not count toward MAX_CHARS.
  // One line is picked at random from the list, so posts rotate through them.
  // PROMO can hold your own lines separated by "||", or "off" to disable.
  const promoSetting = (env.PROMO ?? "").trim();
  if (promoSetting.toLowerCase() !== "off") {
    const options = promoSetting ? promoSetting.split("||").map((x) => x.trim()).filter(Boolean) : [];
    if (options.length) out += `\n\n${options[Math.floor(Math.random() * options.length)]}`;
  }
  return out;
}

async function fireClaude(env, meta, alert, light = false, target = "primary") {
  // LIGHT runs (a second scheduled task on a smaller model) handle routine radio-traffic wakes only.
  // BACKUP: the backup account's main task (no light task there).
  const backup = target === "backup" && hasBackup(env);
  const useLight = !backup && light && env.CLAUDE_FIRE_URL_LIGHT && env.CLAUDE_FIRE_TOKEN_LIGHT;
  const url = backup ? env.CLAUDE_FIRE_URL_BACKUP : useLight ? env.CLAUDE_FIRE_URL_LIGHT : env.CLAUDE_FIRE_URL;
  const token = backup ? env.CLAUDE_FIRE_TOKEN_BACKUP : useLight ? env.CLAUDE_FIRE_TOKEN_LIGHT : env.CLAUDE_FIRE_TOKEN;
  const res = await fetch(String(url).trim(), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${String(token).trim()}`,
      "anthropic-beta": "experimental-cc-routine-2026-04-01",
      "anthropic-version": "2023-06-01",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      text: `New scanner traffic to process (${meta.talkgroupLabel || "unknown talkgroup"}, ${new Date(Number(alert.timestamp) || Date.now()).toISOString()}). Wake-up notice only.`,
    }),
    signal: AbortSignal.timeout(20000), // a hung trigger must not stall wakes (the caller retries)
  });
  console.log(backup ? "claude fire (backup)" : useLight ? "claude fire (light)" : "claude fire", res.status, (await res.text()).slice(0, 300));
  return res.ok;
}

// Wakes Claude; if Claude is busy or down, queues a retry for the next cron minute (up to 10 tries).
async function wakeWithRetry(env, reason, light = false) {
  const { ok, target } = await fireWithFailover(env, reason, light);
  // Last 20 wakes with their reason, for /status (why did Claude run at 6:41?).
  await logWake(env, target === "backup" ? `(backup) ${reason}` : reason, light, ok);
  if (ok && env.SEEN) {
    // Remember WHICH task was woken: only that task's run log ends the run (a light run's log, or a
    // manual run of the other task, must not let a second run start while this one is still going).
    const usedLight = !!(target !== "backup" && light && env.CLAUDE_FIRE_URL_LIGHT && env.CLAUDE_FIRE_TOKEN_LIGHT);
    await env.SEEN.put("run:kind", usedLight ? "light" : "main", { expirationTtl: 86400 });
    await env.SEEN.put("run:target", target, { expirationTtl: 86400 });
    await env.SEEN.put("run:started", String(Date.now()), { expirationTtl: 86400 });
  }
  if (ok || !env.SEEN) return ok;
  const tries = Number((await env.SEEN.get("wake:tries")) || 0) + 1;
  if (tries > 10) {
    console.log("wake: gave up after 10 tries -", reason);
    await kvDelete(env, "wake:tries");
    return false;
  }
  await env.SEEN.put("wake:tries", String(tries));
  // FIXED-TIME RUNS: keep the failed attempt as the last wake, so the retry waits WAKE_FIXED_URGENT_MINUTES.
  // A fire that reports an error can still have started a run; resetting here caused runs 2 minutes apart.
  if (!fixedEvery(env)) await releaseWake(env);
  await env.SEEN.put("wake:pending", JSON.stringify({ reason: `retry ${tries}: ${reason}`, gapMin: 1, light, urgent: true }));
  console.log(`wake: failed, will retry next minute (try ${tries}) -`, reason);
  return false;
}

async function secretMatches(given, expected) {
  if (!given || !expected) return false;
  given = String(given).trim();
  expected = String(expected).trim(); // ignore stray spaces/newlines from copy-paste
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(given)),
    crypto.subtle.digest("SHA-256", enc.encode(expected)),
  ]);
  // Compare fixed-length digests in constant time
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

function requireEnv(env, names) {
  const missing = names.filter((n) => !env[n]);
  if (missing.length) throw new Error(`missing Worker variable(s): ${missing.join(", ")}`);
}

function list(value, lower = true) {
  return String(value || "")
    .split(",")
    .map((s) => (lower ? s.trim().toLowerCase() : s.trim()))
    .filter(Boolean);
}

function safeParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}
// Strict versions: null (or []) on bad JSON, never the raw string.
function strictParse(s) { try { return JSON.parse(s); } catch { return null; } }
function parseList(s) { const v = strictParse(s || "[]"); return Array.isArray(v) ? v : []; }

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj, null, 2), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function text(s, status = 200) {
  return new Response(s, { status, headers: { "Content-Type": "text/plain" } });
}

// ---------------------------------------------------------------------------
// D1 STORE: alerts, radio batches, incidents (tracking), run logs and notes live in the Worker's
// own D1 database.
// Uses the DB binding, or the WAKELOCK binding if there is no DB binding. Tables are created
// automatically on first use.
// ---------------------------------------------------------------------------
let d1SchemaReady = null;
// A number setting; anything blank, 0-as-unset or not a number (e.g. "60m" typed in Cloudflare) is the default,
// so a malformed safety limit never fails open.
function envNum(env, key, def) { const n = Number(env[key]); return env[key] !== undefined && env[key] !== "" && Number.isFinite(n) && n > 0 ? n : def; }
function dbOf(env) { return env.DB || env.WAKELOCK || null; }
async function store(env) {
  const db = dbOf(env);
  if (!db) return null;
  if (!d1SchemaReady) {
    d1SchemaReady = db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, call_id TEXT,
        created_at INTEGER NOT NULL, first_ts INTEGER, urgent INTEGER NOT NULL DEFAULT 0, body TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'new', claimed_by TEXT, claimed_at INTEGER, outcome TEXT, done_at INTEGER)`),
      db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS items_call ON items(kind, call_id) WHERE call_id IS NOT NULL"),
      db.prepare("CREATE INDEX IF NOT EXISTS items_status ON items(status, created_at)"),
      db.prepare(`CREATE TABLE IF NOT EXISTS incidents (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'open', title TEXT NOT NULL, post_ref TEXT,
        track TEXT NOT NULL DEFAULT '', ended_at INTEGER)`),
      db.prepare(`CREATE TABLE IF NOT EXISTS runlogs (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL,
        run TEXT NOT NULL, text TEXT NOT NULL)`),
      db.prepare("CREATE TABLE IF NOT EXISTS notes (key TEXT PRIMARY KEY, text TEXT NOT NULL, updated_at INTEGER NOT NULL)"),
      db.prepare("CREATE TABLE IF NOT EXISTS ctx_calls (call_id TEXT PRIMARY KEY, ts INTEGER NOT NULL)"),
      db.prepare("CREATE TABLE IF NOT EXISTS pending_tones (call_id TEXT PRIMARY KEY, at INTEGER NOT NULL, data TEXT NOT NULL)"),
    ]).catch((e) => { d1SchemaReady = null; throw e; });
  }
  await d1SchemaReady;
  return db;
}

async function storeItem(env, kind, { callId = null, body, firstTs = null, urgent = false }) {
  try {
    const db = await store(env);
    if (!db) return { ok: false };
    const row = await db.prepare(`INSERT OR IGNORE INTO items (kind, call_id, created_at, first_ts, urgent, body) VALUES (?1, ?2, ?3, ?4, ?5, ?6) RETURNING id`)
      .bind(kind, callId == null ? null : String(callId), Date.now(), firstTs == null ? null : Number(firstTs), Number(urgent) || 0, String(body)).first();
    return { ok: true, id: row ? row.id : null, duplicate: !row };
  } catch (e) {
    console.error("d1: could not save", kind, e && e.message ? e.message : e);
    return { ok: false };
  }
}

async function noteGet(env, key) {
  const db = await store(env);
  const row = db ? await db.prepare("SELECT text, updated_at FROM notes WHERE key = ?1").bind(key).first() : null;
  return row || null;
}
// THE STORM TRACKER is one line per call. It used to be replaced whole and cut at 8,000 characters without a word, so
// a busy storm lost its last lines and later runs stopped saving (2026-12-27). Now runs send only the lines that
// change, and a tracker that is too long is refused, never cut.
const STORM_MAX = 60000;
function stormEdit(cur, a) {
  const one = (s) => String(s ?? "").replace(/\s*\n\s*/g, " ").trim();
  // A client that still holds the old tool list sends the lists as one JSON string.
  const list = (v) => {
    if (typeof v === "string") { try { v = JSON.parse(v); } catch { v = v.split("\n"); } }
    return v == null ? [] : Array.isArray(v) ? v : [v];
  };
  const byLine = a.status != null || a.add != null || a.replace != null;
  if (a.text != null && byLine) throw new Error("refused: send either text (the whole tracker) or status/add/replace, not both.");
  if (a.text == null && !byLine) throw new Error("refused: nothing to save. Send add, replace or status; text \"\" clears the tracker.");
  let out;
  if (!byLine) out = String(a.text).trim();
  else {
    const lines = String(cur || "").split("\n").filter((l) => l.trim());
    for (const r of list(a.replace)) {
      const find = one(r && r.find);
      const hits = find ? lines.map((l, i) => (l.startsWith(find) ? i : -1)).filter((i) => i >= 0) : [];
      if (hits.length !== 1) throw new Error(`refused: "${find.slice(0, 80)}" starts ${hits.length} tracker lines, it must start exactly one. Nothing was saved.`);
      const line = one(r.line);
      if (line) lines[hits[0]] = line; else lines.splice(hits[0], 1);
    }
    if (one(a.status)) {
      // Exactly one status line, the first. Sent without its "🌩️ STORM ·" ("ACTIVE since 7:05 PM") it used to pile up
      // under a first line that went on saying "watching", so nothing that reads the status saw the storm.
      const bare = (l) => /^(ACTIVE since|ENDED|watching)\b/i.test(l) && !/^[^|]*\|/.test(l);
      const st = one(a.status);
      while (lines.length && (/^🌩/u.test(lines[0]) || bare(lines[0]))) lines.shift();
      lines.unshift(/^🌩/u.test(st) ? st : `🌩️ STORM · ${st.replace(/^STORM\s*·\s*/i, "")}`);
    }
    if (!/^🌩/u.test(lines[0] || "")) lines.unshift("🌩️ STORM · watching");
    // The same line sent twice (a retry) is kept once.
    for (const l of list(a.add)) if (one(l) && !lines.includes(one(l))) lines.push(one(l));
    out = lines.join("\n");
  }
  if (out.length > STORM_MAX) throw new Error(`refused: the storm tracker would be ${out.length} characters (limit ${STORM_MAX}). Nothing was saved. Delete lines of calls cleared long ago, then send it again.`);
  return out;
}

// A run log line that puts storm calls off: "NOT DONE: storm calls ... Next run should add them."
const STORM_LEFT = /^(?=.*\bstorm calls?\b)(?=.*\b(?:roundup|tracker)\b)(?=.*(?:\bNOT DONE\b|\bcarried over\b|\bnext run should\b|\bfor the next run\b)).*$/im;
async function noteSet(env, key, text) {
  const db = await store(env);
  if (!db) return false;
  await db.prepare("INSERT INTO notes (key, text, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at")
    .bind(key, String(text), Date.now()).run();
  return true;
}

// Call ids already put in a radio batch (so a late transcription still gets in, once).
async function bundledCallIds(env, ids) {
  const db = await store(env);
  const out = new Set();
  const list = [...new Set(ids.filter((x) => x != null).map(String))];
  for (let i = 0; db && i < list.length; i += 90) {
    const part = list.slice(i, i + 90);
    const rows = await db.prepare(`SELECT call_id FROM ctx_calls WHERE call_id IN (${part.map((_, j) => "?" + (j + 1)).join(",")})`).bind(...part).all();
    for (const r of rows.results || []) out.add(String(r.call_id));
  }
  return out;
}
async function rememberBundled(env, calls) {
  const db = await store(env);
  const rows = calls.filter((r) => r.callId != null);
  if (!db || !rows.length) return;
  await db.batch(rows.map((r) => db.prepare("INSERT OR IGNORE INTO ctx_calls (call_id, ts) VALUES (?1, ?2)").bind(String(r.callId), Number(r.timestamp || Date.now()))));
}

async function d1Cleanup(env) {
  if (!dbOf(env) || !env.SEEN) return;
  const hourKey = new Date().toISOString().slice(0, 13);
  const cm = Number(env.CLEANUP_MINUTE ?? 30);
  if (new Date().getUTCMinutes() < (Number.isFinite(cm) ? Math.min(Math.max(Math.floor(cm), 0), 59) : 30)) return;
  if ((await env.SEEN.get("d1clean:last")) === hourKey) return;
  await env.SEEN.put("d1clean:last", hourKey, { expirationTtl: 7200 });
  const db = await store(env);
  const now = Date.now(), days = (n) => now - n * 86400000;
  const keep = Number(env.D1_KEEP_DAYS || 3);
  await db.batch([
    db.prepare("DELETE FROM items WHERE created_at < ?1").bind(days(keep)),
    db.prepare("DELETE FROM incidents WHERE status = 'ended' AND updated_at < ?1").bind(days(7)),
    db.prepare("DELETE FROM incidents WHERE status = 'open' AND updated_at < ?1").bind(days(2)),
    db.prepare("DELETE FROM runlogs WHERE created_at < ?1").bind(days(7)),
    db.prepare("DELETE FROM ctx_calls WHERE ts < ?1").bind(days(1)),
  ]);
  // Weather-post tracking is only read for recent posts; photo-swap records only matter while a post is
  // still being edited. Post history (post_versions) and post_stats are kept: they're the owner's record.
  try {
    const pdb = await postsDb(env);
    await pdb.batch([
      pdb.prepare("DELETE FROM wx_posts WHERE updated_at < ?1").bind(days(30)),
      pdb.prepare("DELETE FROM fb_photo_posts WHERE updated_at < ?1").bind(days(90)),
    ]);
    // Frames no post uses go after 3 days (D1's free plan caps a database at 500 MB); a picked frame stays 30 days.
    const gdb = await grabDb(env);
    await gdb.prepare("DELETE FROM cam_grabs WHERE at < ?1").bind(days(GRAB_DAYS)).run();
    await gdb.prepare(`DELETE FROM cam_grabs WHERE at < ?1 AND NOT EXISTS (SELECT 1 FROM posts p WHERE p.id = cam_grabs.post_id AND p.image LIKE '%"camf":"' || cam_grabs.k || '"%')`).bind(days(3)).run();
  } catch (e) { console.warn("d1 cleanup: posts tables", String(e)); }
  if (radiosOn(env)) {
    const rdb = await radioDb(env);
    await rdb.prepare("DELETE FROM radio_ids WHERE owner_state IS NULL AND last_seen < ?1").bind(days(30)).run();
  }
  console.log("d1: hourly cleanup done");
}

async function d1Counts(env) {
  try {
    const db = await store(env);
    if (!db) return null;
    const r = await db.prepare(`SELECT
      (SELECT COUNT(*) FROM items WHERE status = 'new' AND kind = 'alert') AS new_alerts,
      (SELECT COUNT(*) FROM items WHERE status = 'new' AND kind = 'context') AS new_batches,
      (SELECT COUNT(*) FROM items WHERE status = 'claimed') AS claimed,
      (SELECT COUNT(*) FROM items) AS items,
      (SELECT COUNT(*) FROM incidents WHERE status = 'open') AS open_incidents,
      (SELECT MAX(created_at) FROM runlogs) AS last_runlog`).first();
    return r;
  } catch (e) { return { error: String(e && e.message ? e.message : e) }; }
}

// ---------------------------------------------------------------------------
// SCRIBE CONNECTOR: a small MCP server (Streamable HTTP, JSON responses) that the Claude tasks use. Its only
// auth is MCP_SECRET: an Authorization header when the client can send one, else the secret in the path.
// Add it in claude.ai as a custom connector: https://<worker>/mcp/<MCP_SECRET>
// ---------------------------------------------------------------------------
// MODULE HINTS: get_work tags an item whose text looks like it needs a rules module the bot loads only on
// demand, so the code, not the bot's judgment, decides when that module is read. "mile marker" = a mile
// marker, exit, interstate, radio marker shorthand ("64 eastbound at the 181", "the 172 marker", "181 yard")
// or a distance along a road ("2 miles up Ritter Hollow"): RULES.md LOCATION 8, modules/mile-markers.md.
const HINT_MILE = new RegExp([
  "\\bmile ?(?:markers?|marks?|posts?|points?)\\b", "\\bmm ?\\d", "\\bm\\.m\\.", "\\bmarker\\b", "\\bexits?\\b", "\\bramps?\\b",
  "\\binterstates?\\b", "\\bi[- ]?(?:64|77|79|70|71|73|74|75|81|275|470|564)\\b", "\\bturnpike\\b",
  "\\b(?:64|77|79)\\s+(?:east|west|north|south)",
  "\\b(?:east|west|north|south)(?:bound)?\\s+(?:at|near|by|close to)\\s+(?:the\\s+)?\\d{1,3}\\b",
  "\\b(?:at|near|past|close to|between) the \\d{1,3}(?:\\s+(?:and|to) (?:the )?\\d{1,3})?\\b(?!\\s*(?:block|street|st|road|rd|avenue|ave|drive|dr|lane|ln))",
  "\\b\\d{1,3} yard\\b",
  "\\b(?:\\d+(?:\\.\\d+)?|a|one|two|three|four|five|six|seven|eight|nine|ten|half a|a half|a quarter|quarter)(?: and a half)?(?: or so)? miles? (?:up|out|down|in|past|from|off|on|beyond|east|west|north|south|before|after)\\b",
].join("|"), "i");
function itemHints(text) {
  const t = String(text || "");
  const h = [];
  if (HINT_MILE.test(t)) h.push("mile marker");
  return h;
}
function withHints(o, text) { const h = itemHints(text); if (h.length) o.hints = h; return o; }
const OUTCOMES_CHECKED = { type: "array", items: { type: "string" }, description: "Keys of outcome_lines this run settled for this incident: put in the post, or ruled out as another call" };

const MCP_TOOLS = [
  {
    name: "get_work",
    description: "Everything a run needs to start: new alerts and new radio-traffic batches (oldest first; an item may carry hints: the rules modules its text calls for, and custody_lines: lines that may say someone is in custody for the open incident named; check that they belong to it, then handle them first), items another run has claimed, open incidents with their tracking notes, the latest weather levels, the storm tracker and the last run log. Read-only.",
    inputSchema: { type: "object", properties: { max_items: { type: "integer", description: "Most alerts plus batches to return (default RUN_MAX_ITEMS, 15). Custody lines for an open shooting, urgent alerts and crash and fire pages come first." } } },
  },
  {
    name: "claim",
    description: "Claim alerts or batches for this run so no other run handles them. Returns the ids you got and the ids another run already holds. A claim older than 15 minutes counts as abandoned and can be taken.",
    inputSchema: { type: "object", required: ["ids", "run"], properties: { ids: { type: "array", items: { type: "integer" } }, run: { type: "string", enum: ["main", "light", "urgent"] } } },
  },
  {
    name: "mark",
    description: "Mark alerts or batches as handled, each with a one-line outcome (e.g. \"skipped, medical call\" or \"new private draft: Structure Fire, Ashland\"). Handled items never come back in get_work.",
    inputSchema: { type: "object", required: ["items"], properties: { items: { type: "array", items: { type: "object", required: ["id", "outcome"], properties: { id: { type: "integer" }, outcome: { type: "string" } } } }, run: { type: "string", enum: ["main", "light", "urgent"], description: "this run; with it, items another run is holding are left alone (returned in held_by_another_run)" } } },
  },
  {
    name: "release",
    description: "Give back claimed items without handling them (they become new again).",
    inputSchema: { type: "object", required: ["ids"], properties: { ids: { type: "array", items: { type: "integer" } }, run: { type: "string", enum: ["main", "light", "urgent"], description: "this run; with it, only this run's own claims are released" } } },
  },
  {
    name: "recent_items",
    description: "Alerts and batches handled in the last N minutes with their outcomes, for late matches (default 60, at most 240). Read-only. To look further back (tracing an older post), give ending_minutes_ago: the window then ends that many minutes ago (up to D1_KEEP_DAYS), and contains narrows it to items whose text includes a word (a town, road or channel).",
    inputSchema: { type: "object", properties: { minutes: { type: "integer" }, kind: { type: "string", enum: ["alert", "context"] }, ending_minutes_ago: { type: "integer" }, contains: { type: "string" } } },
  },
  {
    name: "traffic_search",
    description: "Read-only. Search the radio traffic this Worker saved (alerts and batches, up to D1_KEEP_DAYS) for a locomotive number, symbol, job or crew call, to fill in what a transcript left out (a train's symbol, its lead unit). Numbers match even when the transcript split them (\"72 76\" = 7276). Returns each matching line plus the lines around it on the same channel (within around_minutes), oldest first, and symbol_candidates: train symbols those lines name (letter + 3 digits + optional origin day, or SYMBOL_PATTERN), counted. refs narrows to system/talkgroup refs (\"21111/51\") or whole systems (\"21111/*\"): use the train's area. WINDOW: give at (a radio time, \"1:59 PM\" or \"Dec 12, 1:59 PM\") to read every line from before_minutes before it to after_minutes after it (default 10 each, at most 60) on refs, with or without terms: the wide read around an event (an emergency, a defect, an unnamed call). window.batched_through says how far saved traffic reaches: lines after it are not saved yet.",
    inputSchema: { type: "object", properties: { terms: { type: "array", items: { type: "string" }, description: "1-5 things to find: \"7276\", \"CSX 7276\", \"M574\", \"JXTR\" (optional with at)" }, hours: { type: "integer", description: "How far back (default 12, at most 72)" }, refs: { type: "array", items: { type: "string" } }, around_minutes: { type: "integer", description: "Neighbor lines on the same channel within this many minutes (default 3, 0 = matches only, at most 15)" }, at: { type: "string", description: "Radio time to read around (\"1:59 PM\", \"Dec 12, 1:59 PM\"); today unless a date is given" }, before_minutes: { type: "integer" }, after_minutes: { type: "integer" } } },
  },
  {
    name: "incident_save",
    description: "Create or update an incident's tracking record (stations, units, channels). Give id to update; leave it out to create. title is the post's first line; track is the full tracking text (stations, units, channels, last traffic); both are required except when only sending {id, outcomes_checked}. Returns the id.",
    inputSchema: { type: "object", properties: { id: { type: "integer" }, title: { type: "string" }, post_ref: { type: "string" }, track: { type: "string" }, outcomes_checked: OUTCOMES_CHECKED } },
  },
  {
    name: "incident_end",
    description: "Mark an incident as ended (it stops showing as open). Refused while it has outcome_lines nobody has settled.",
    inputSchema: { type: "object", required: ["id"], properties: { id: { type: "integer" }, note: { type: "string" }, outcomes_checked: OUTCOMES_CHECKED } },
  },
  {
    name: "runlog_read",
    description: "Read-only. Past run logs, newest first (kept 7 days), to trace why an incident was or wasn't drafted or auto-posted. contains narrows to logs whose text includes a word or post id (e.g. \"post 931\"); hours limits how far back (default 24, at most 168); limit caps how many (default 5, at most 20). Not part of a normal run.",
    inputSchema: { type: "object", properties: { contains: { type: "string" }, hours: { type: "integer" }, limit: { type: "integer" } } },
  },
  {
    name: "runlog_write",
    description: "Write this run's log (step 8). run is \"main\", \"light\" or \"urgent\" (get_work's run_as). The text is the log body; the Worker adds the heading and time. Writing it tells the Worker the run has finished.",
    inputSchema: { type: "object", required: ["run", "text"], properties: { run: { type: "string", enum: ["main", "light", "urgent"] }, text: { type: "string" } } },
  },
  {
    name: "talkgroups",
    description: "ThinLine's own list of systems and talkgroups this Worker's API key can hear (ThinLine 26.12.01+ /systems and /talkgroups), for building or checking local/channels.csv. With no system_ref: every system with its ref and talkgroup count. With system_ref (one or more system refs): their talkgroups as \"[systemRef/talkgroupRef] label | name | tag | groups\", quiet channels included. search narrows by label, name, tag or group. Read-only.",
    inputSchema: { type: "object", properties: { system_ref: { type: "array", items: { type: "integer" } }, search: { type: "string" } } },
  },
  {
    name: "storm_save",
    description: "Change the storm tracker (WEATHER MODE). Usual way, line by line, every other line stays as it is: status = the new first line; add = new call lines, put at the end; replace = [{find, line}], find = the start of one existing line (enough of it to match only that line), line = what it becomes (\"\" deletes it). All of a call's changes are saved, or none. text replaces the WHOLE tracker (a new one; \"\" clears it at the end of the storm): never send it to add or update lines. The answer says how many lines the tracker now has.",
    inputSchema: { type: "object", properties: {
      status: { type: "string" },
      add: { type: "array", items: { type: "string" } },
      replace: { type: "array", items: { type: "object", required: ["find", "line"], properties: { find: { type: "string" }, line: { type: "string" } } } },
      text: { type: "string" },
    } },
  },
];

// TRAFFIC SEARCH (connector tool traffic_search): look back through saved alerts and radio batches for a
// locomotive, symbol or job, so a run can fill in a train's symbol from an earlier call. Read-only.
const TS_MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
// Transcripts split numbers and symbols ("M 574 09", "CSXT 72 76"): join a lone letter to the digits after
// it, digits to digits and a lone letter between digits ("J 12 A 09" = J12A09), so "7276" and "M57409" can be
// found in either form.
function tsSquash(t) {
  return String(t || "").toUpperCase().replace(/[^A-Z0-9 ]+/g, " ").replace(/\s+/g, " ")
    .replace(/(\d) ([A-Z]) (?=\d)/g, "$1$2").replace(/\b([A-Z]) (?=\d)/g, "$1").replace(/(\d) (?=\d)/g, "$1").trim();
}
// "Dec 9, 8:16 PM" (local) to minutes on one scale; the year comes from when the item was saved.
function tsMinutes(when, savedAt) {
  const m = String(when || "").match(/([A-Z][a-z]{2}) (\d{1,2}), (\d{1,2}):(\d{2})\s*(AM|PM)/);
  if (!m || TS_MONTHS[m[1]] == null) return null;
  const saved = new Date(Number(savedAt) || Date.now());
  let year = saved.getUTCFullYear();
  if (TS_MONTHS[m[1]] > saved.getUTCMonth() + 1) year--; // a December line saved in January
  const h = (Number(m[3]) % 12) + (m[5] === "PM" ? 12 : 0);
  return Math.round(Date.UTC(year, TS_MONTHS[m[1]], Number(m[2]), h, Number(m[4])) / 60000);
}
// One saved item's radio lines: { when, channel, ref, text }.
function tsLines(kind, body) {
  const out = [];
  body = String(body || "");
  if (kind === "context") {
    for (const blk of body.split("\n\n")) {
      const m = blk.replace(/^📝 /, "").match(/^🎙️ (.*?)(?: \[(\d+|\?)\/(\d+|\?)\])? · 🕒 ([^·\n]*?)(?: · 🆔 ([^\n]*))?\n📻 "([\s\S]*)"$/);
      if (m) out.push({ when: m[4].trim(), channel: m[1].trim(), ref: m[2] && m[3] ? `${m[2]}/${m[3]}` : "", text: m[6], ...(m[5] ? { radio: (m[5].match(/\d{3,}/) || [""])[0] } : {}) });
    }
  } else {
    const lines = body.split("\n");
    const head = lines[0] || "";
    const refs = head.match(/\[(\d+|\?)\/(\d+|\?)\]\s*$/);
    const tx = (lines.find((l) => l.startsWith("📻 ")) || "").replace(/^📻 "?|"$/g, "");
    if (tx) out.push({ when: ((lines.find((l) => l.startsWith("🕒 ")) || "").slice(2)).trim(), channel: head.replace(/^\S+\s+/, "").replace(/\s*\[[^\]]*\]\s*$/, ""), ref: refs ? `${refs[1]}/${refs[2]}` : "", text: tx });
  }
  return out;
}
function tsRefOk(ref, wanted) {
  if (!wanted.length) return true;
  const [s, t] = String(ref || "").split("/");
  return wanted.some((w) => w === `${s}/${t}` || w === `${s}/*`);
}
// Symbols named in a line. Default: a letter, three digits and an optional two-digit origin day (CSX, NS
// manifest style: "M57409" = M574-09). SYMBOL_PATTERN (a regular expression, matched on the joined-up
// text) adds others, such as a short line's "J12A".
function tsSymbols(sq, env) {
  const found = [];
  for (const m of sq.matchAll(/\b([A-Z])(\d{3})(\d{2})?\b/g)) {
    const day = m[3] ? Number(m[3]) : null;
    if (day != null && (day < 1 || day > 31)) continue;
    found.push(m[1] + m[2] + (m[3] ? "-" + m[3] : ""));
  }
  const extra = String(env.SYMBOL_PATTERN || "").trim();
  if (extra) {
    try { for (const m of sq.matchAll(new RegExp(extra, "g"))) if (m[0]) found.push(m[0].replace(/\s+/g, "")); } catch { /* a bad pattern is ignored */ }
  }
  return found;
}
// "1:59 PM" (today, local) or "Dec 12, 1:59 PM" on tsMinutes' scale; a bare time later than now is yesterday's.
function tsAt(at, now) {
  const s = String(at || "").trim();
  if (!s) return null;
  const nowMin = tsMinutes(formatWhen(now), now);
  if (/^[A-Z][a-z]{2} \d{1,2},/.test(s)) return tsMinutes(s, now);
  const today = String(formatWhen(now)).match(/^([A-Z][a-z]{2} \d{1,2}),/);
  if (!today || !/^\d{1,2}:\d{2}\s*(AM|PM)$/i.test(s)) return null;
  let m = tsMinutes(`${today[1]}, ${s.toUpperCase()}`, now);
  if (m != null && nowMin != null && m > nowMin + 5) m -= 1440;
  return m;
}
// Every saved radio line since a time, on the wanted refs, once each, oldest first.
async function tsLoad(db, sinceMs, wanted, untilMs) {
  const rows = untilMs
    ? await db.prepare("SELECT id, kind, created_at, body FROM items WHERE created_at >= ?1 AND created_at <= ?2 ORDER BY id DESC LIMIT 1500").bind(sinceMs, untilMs).all()
    : await db.prepare("SELECT id, kind, created_at, body FROM items WHERE created_at >= ?1 ORDER BY id DESC LIMIT 1500").bind(sinceMs).all();
  const seen = new Set(), all = [];
  for (const r of (rows.results || []).reverse()) {
    for (const l of tsLines(r.kind, r.body)) {
      if (!tsRefOk(l.ref, wanted)) continue;
      const key = `${l.ref}|${l.when}|${l.text}`;
      if (seen.has(key)) continue; // overlapping batches and corrected copies repeat a call
      seen.add(key);
      l.min = tsMinutes(l.when, r.created_at);
      l.sq = tsSquash(l.text);
      l.up = String(l.text).toUpperCase().replace(/[^A-Z0-9 ]+/g, " ");
      l.kind = r.kind;
      all.push(l);
    }
  }
  all.sort((x, y) => (x.min ?? 0) - (y.min ?? 0));
  return all;
}
// WINDOW (traffic_search with at): every saved line from before_minutes before a radio time to after_minutes
// after it, so a run can read what was said around an event, not only lines naming a train. Lines with a
// term are marked; alerts are marked too. Batches arrive late on busy feeds: batched_through tells the run
// whether the minutes after the event are in yet.
async function trafficWindow(db, a, env, now, { terms, atMin, before, after, keepH }) {
  const wanted = (Array.isArray(a.refs) ? a.refs : a.refs ? [a.refs] : []).map((r) => String(r).trim()).filter((r) => /^\d+\/(\d+|\*)$/.test(r));
  const nowMin = tsMinutes(formatWhen(now), now);
  // Lines are saved after they were heard (batches can run 30+ minutes behind): look from the window's start on.
  const agoMin = nowMin != null ? Math.max(nowMin - (atMin - before), 0) : before + 60;
  if (agoMin > keepH * 60) throw new Error("at: older than the saved traffic (D1_KEEP_DAYS)");
  // Bounded on both sides (batches are saved up to about an hour after the radio), so an old window is never
  // crowded out by the newest rows.
  const startMs = now - (agoMin + 5) * 60000, endMs = startMs + (before + after + 75) * 60000;
  const all = await tsLoad(db, startMs, wanted, endMs < now ? endMs : undefined);
  const res = terms.map((t) => {
    const esc = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, " ?");
    const digits = (t.match(/\d+/g) || []).join("");
    const parts = [/^\d+$/.test(t) ? `(?<![0-9])${t}(?![0-9])` : `(?<![A-Z0-9])${esc}(?![0-9])`];
    if (digits.length >= 3 && digits !== t) parts.push(`(?<![0-9])${digits}(?![0-9])`);
    return { term: t, re: new RegExp(parts.join("|")) };
  });
  const inWin = all.filter((l) => l.min != null && l.min >= atMin - before && l.min <= atMin + after);
  const cap = 120;
  // Too many: keep the lines nearest the event time.
  const shown = inWin.length > cap ? inWin.slice().sort((x, y) => Math.abs(x.min - atMin) - Math.abs(y.min - atMin)).slice(0, cap).sort((x, y) => x.min - y.min) : inWin;
  const sym = new Map();
  for (const l of inWin) for (const s of tsSymbols(l.sq, env)) {
    const e = sym.get(s) || { symbol: s, count: 0, first: l.when, last: l.when, channels: new Set() };
    e.count++; e.last = l.when; e.channels.add(l.channel); sym.set(s, e);
  }
  // How far saved batches reach: the newest call bundled (ctx:cursor), else the newest batch line loaded.
  const cursor = env.SEEN ? Number((await env.SEEN.get("ctx:cursor")) || 0) : 0;
  const newestCtx = all.filter((l) => l.kind === "context" && l.min != null).reduce((m, l) => Math.max(m, l.min), -Infinity);
  const covered = cursor ? tsMinutes(formatWhen(cursor), now) : Number.isFinite(newestCtx) ? newestCtx : null;
  const fmtMin = (m) => { const d = new Date(m * 60000); const h = d.getUTCHours(); return `${(h % 12) || 12}:${String(d.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
  return {
    window: { at: fmtMin(atMin), from: fmtMin(atMin - before), to: fmtMin(atMin + after), refs: wanted, lines: inWin.length,
      batched_through: covered != null ? fmtMin(covered) : null,
      complete: covered != null && covered >= atMin + after },
    lines: shown.map((l) => {
      const t = l.text.length > 400 ? l.text.slice(0, 399) + "…" : l.text;
      const hit = res.filter((r) => r.re.test(l.sq) || r.re.test(l.up)).map((r) => r.term);
      return { when: l.when, channel: l.channel, ref: l.ref, text: t, ...(l.kind === "alert" ? { alert: true } : {}), ...(hit.length ? { match: hit } : {}) };
    }),
    ...(inWin.length > cap ? { cut: `showing the ${cap} lines nearest ${fmtMin(atMin)} of ${inWin.length}; narrow refs or the window` } : {}),
    symbol_candidates: [...sym.values()].sort((x, y) => y.count - x.count).slice(0, 15)
      .map((e) => ({ symbol: e.symbol, count: e.count, first: e.first, last: e.last, channels: [...e.channels].slice(0, 4) })),
    note: "Read the whole window, both sides of the event: a crew in trouble usually names its train in the next transmission or the one before. complete false = the minutes after the event are not saved yet: look again next run before deciding.",
  };
}
async function trafficSearch(db, a, env, now) {
  const terms = (Array.isArray(a.terms) ? a.terms : a.terms ? [a.terms] : []).map((t) => tsSquash(t)).filter((t) => t.length >= 2).slice(0, 5);
  const atMin = a.at != null && String(a.at).trim() ? tsAt(a.at, now) : null;
  if (a.at != null && String(a.at).trim() && atMin == null) throw new Error("at: give a radio time like \"1:59 PM\" or \"Dec 12, 1:59 PM\"");
  if (!terms.length && atMin == null) throw new Error("terms: give 1-5 things to look for (a locomotive number, symbol or job), or at: a time to read around");
  const keepH = Number(env.D1_KEEP_DAYS || 3) * 24;
  const before = Math.min(Math.max(a.before_minutes == null ? 10 : Number(a.before_minutes) || 0, 0), 60);
  const after = Math.min(Math.max(a.after_minutes == null ? 10 : Number(a.after_minutes) || 0, 0), 60);
  if (atMin != null) return trafficWindow(db, a, env, now, { terms, atMin, before, after, keepH });
  const hours = Math.min(Math.max(Number(a.hours) || 12, 1), 72, keepH);
  const around = Math.min(Math.max(a.around_minutes == null ? 3 : Number(a.around_minutes) || 0, 0), 15);
  const wanted = (Array.isArray(a.refs) ? a.refs : a.refs ? [a.refs] : []).map((r) => String(r).trim()).filter((r) => /^\d+\/(\d+|\*)$/.test(r));
  // A term's core: its digits when it has 3 or more (a locomotive number or symbol number), else the term.
  // Matched on the joined-up text and on the text as heard, so "7276" finds "CSXT 7276" and "72 76" but not "17276".
  const res = terms.map((t) => {
    const esc = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, " ?");
    const digits = (t.match(/\d+/g) || []).join("");
    const parts = [/^\d+$/.test(t) ? `(?<![0-9])${t}(?![0-9])` : `(?<![A-Z0-9])${esc}(?![0-9])`];
    if (digits.length >= 3 && digits !== t) parts.push(`(?<![0-9])${digits}(?![0-9])`);
    return { term: t, re: new RegExp(parts.join("|")) };
  });
  const all = await tsLoad(db, now - hours * 3600000, wanted);
  const keep = new Map();
  let hits = 0;
  for (let i = 0; i < all.length; i++) {
    const hit = res.filter((r) => r.re.test(all[i].sq) || r.re.test(all[i].up)).map((r) => r.term);
    if (!hit.length) continue;
    hits++;
    keep.set(i, hit);
    if (!around || all[i].min == null) continue;
    for (let j = i - 1; j >= 0 && all[j].min != null && all[i].min - all[j].min <= around; j--) if (all[j].ref === all[i].ref && !keep.has(j)) keep.set(j, null);
    for (let j = i + 1; j < all.length && all[j].min != null && all[j].min - all[i].min <= around; j++) if (all[j].ref === all[i].ref && !keep.has(j)) keep.set(j, null);
  }
  const idx = [...keep.keys()].sort((x, y) => x - y);
  const cap = 80, shown = idx.length > cap ? idx.slice(-cap) : idx; // the newest when there are too many
  const sym = new Map();
  for (const i of idx) {
    for (const s of tsSymbols(all[i].sq, env)) {
      const e = sym.get(s) || { symbol: s, count: 0, in_matching_lines: 0, first: all[i].when, last: all[i].when, channels: new Set() };
      e.count++;
      if (keep.get(i)) e.in_matching_lines++;
      e.last = all[i].when;
      e.channels.add(all[i].channel);
      sym.set(s, e);
    }
  }
  const lines = shown.map((i) => {
    const l = all[i], t = l.text.length > 400 ? l.text.slice(0, 399) + "…" : l.text;
    return keep.get(i) ? { when: l.when, channel: l.channel, ref: l.ref, text: t, match: keep.get(i) } : { when: l.when, channel: l.channel, ref: l.ref, text: t };
  });
  return {
    searched: { hours, terms, refs: wanted, lines: all.length, matching: hits },
    lines,
    ...(idx.length > cap ? { cut: `showing the newest ${cap} of ${idx.length} lines; narrow refs or hours` } : {}),
    symbol_candidates: [...sym.values()].sort((x, y) => y.in_matching_lines - x.in_matching_lines || y.count - x.count).slice(0, 15)
      .map((e) => ({ symbol: e.symbol, count: e.count, in_matching_lines: e.in_matching_lines, first: e.first, last: e.last, channels: [...e.channels].slice(0, 4) })),
    note: "Candidates are only names heard near the match: a symbol is the train's when a line ties it to the same locomotive or job (a briefing, an EC-1 or warrant readback \"TRAIN ID ... ENGINE ...\", a crew naming both). Mark an inferred symbol (?) in drafts.",
  };
}

async function handleMcp(request, url, env) {
  if (!env.MCP_SECRET) return text("MCP_SECRET is not set", 404);
  // The secret comes in a request header (preferred: "Authorization: Bearer <MCP_SECRET>") or,
  // as a fallback, in the path (/mcp/<MCP_SECRET>).
  const auth = String(request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
  let inPath = "";
  try { inPath = url.pathname.startsWith("/mcp/") ? decodeURIComponent(url.pathname.slice("/mcp/".length)) : ""; } catch { return text("not found", 404); }
  const given = auth || inPath;
  if (!(await secretMatches(given, env.MCP_SECRET)) && !(env.MCP_SECRET_BACKUP && (await secretMatches(given, env.MCP_SECRET_BACKUP)))) return text("not found", 404);
  if (request.method === "GET") return text("method not allowed", 405); // no server-sent stream
  if (request.method === "DELETE") return new Response(null, { status: 204 });
  if (request.method !== "POST") return text("method not allowed", 405);
  const msg = strictParse(await request.text());
  if (msg == null) return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }, 400);
  const many = Array.isArray(msg);
  const out = [];
  for (const m of many ? msg : [msg]) {
    const r = await mcpOne(m, env);
    if (r) out.push(r);
  }
  if (!out.length) return new Response(null, { status: 202 });
  return json(many ? out : out[0]);
}

async function mcpOne(m, env) {
  if (!m || typeof m !== "object" || m.id === undefined || m.id === null || String(m.method || "").startsWith("notifications/")) return null; // notifications get no reply
  const reply = (result) => ({ jsonrpc: "2.0", id: m.id, result });
  const fail = (code, message) => ({ jsonrpc: "2.0", id: m.id, error: { code, message } });
  try {
    switch (m.method) {
      case "initialize":
        return reply({
          protocolVersion: (m.params && m.params.protocolVersion) || "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "tlr-scribe", title: "TLR Scribe", version: "1.0.0" },
          instructions: "Store for the TLR Scribe tasks: new alerts and radio batches, claims, tracking records, posts, run logs. Follow CORE.md and the profile RULES.md in the attached repository.",
        });
      case "ping":
        return reply({});
      case "tools/list":
        return reply({ tools: postToolsOn(env) ? [...MCP_TOOLS, ...POST_TOOLS] : MCP_TOOLS });
      case "tools/call": {
        const name = m.params && m.params.name;
        const args = (m.params && m.params.arguments) || {};
        const isPostTool = postToolsOn(env) && POST_TOOLS.some((t) => t.name === name);
        if (!isPostTool && !MCP_TOOLS.some((t) => t.name === name)) return fail(-32602, `unknown tool: ${name}`);
        try {
          const result = isPostTool ? await postTool(name, args, env) : name === "talkgroups" ? await tlrTalkgroups(args, env) : await mcpTool(name, args, env);
          return reply({ content: [{ type: "text", text: JSON.stringify(result) }] });
        } catch (e) {
          return reply({ content: [{ type: "text", text: `error: ${e && e.message ? e.message : e}` }], isError: true });
        }
      }
      default:
        return fail(-32601, `method not found: ${m.method}`);
    }
  } catch (e) {
    return fail(-32603, String(e && e.message ? e.message : e));
  }
}

// TALKGROUPS: ThinLine's system and talkgroup list, straight from its public API (needs ThinLine 26.12.01+).
// Only what the key's ThinLine user may hear is listed: give that user a county's talkgroups first.
async function tlrGet(env, path) {
  requireEnv(env, ["TLR_HOST", "TLR_API_KEY"]);
  const host = String(env.TLR_HOST).trim().replace(/\/+$/, "");
  const res = await fetch(host + path, { headers: { Authorization: `Bearer ${String(env.TLR_API_KEY).trim()}`, Accept: "application/json" }, signal: AbortSignal.timeout(20000) });
  if (res.status === 404) throw new Error("this ThinLine server has no " + path.split("?")[0] + " endpoint (needs ThinLine 26.12.01 or later)");
  if (!res.ok) throw new Error(`ThinLine ${path.split("?")[0]} returned HTTP ${res.status}` + (res.status === 401 || res.status === 403 ? " (the key needs the Transcripts capability)" : ""));
  return res.json();
}
async function tlrTalkgroups(a, env) {
  const refs = [...new Set((Array.isArray(a.system_ref) ? a.system_ref : a.system_ref != null ? [a.system_ref] : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 20);
  const q = String(a.search || "").trim().toLowerCase();
  const note = "Only systems and talkgroups the API key's ThinLine user can hear are listed.";
  if (!refs.length && !q) {
    const d = await tlrGet(env, "/api/public/v1/systems");
    const systems = (d.systems || []).map((x) => ({ system_ref: x.systemRef, label: x.label, talkgroups: x.talkgroupCount }))
      .sort((x, y) => String(x.label).localeCompare(String(y.label)));
    return { systems, note, talkgroup_check: await talkgroupCheckInfo(env) };
  }
  const lists = refs.length
    ? await Promise.all(refs.map((r) => tlrGet(env, "/api/public/v1/talkgroups?systemRef=" + r)))
    : [await tlrGet(env, "/api/public/v1/talkgroups")];
  let tgs = lists.flatMap((d) => d.talkgroups || []);
  if (q) tgs = tgs.filter((t) => [t.label, t.name, t.tag, t.systemLabel, ...(t.groups || [])].some((v) => String(v || "").toLowerCase().includes(q)));
  tgs.sort((x, y) => String(x.systemLabel).localeCompare(String(y.systemLabel)) || String(x.label).localeCompare(String(y.label)));
  const LIMIT = 600;
  const lines = tgs.slice(0, LIMIT).map((t) => `${t.systemLabel} [${t.systemRef}/${t.talkgroupRef}] ${t.label} | ${t.name || ""} | ${t.tag || ""} | ${(t.groups || []).join("; ")}`);
  return { count: tgs.length, talkgroups: lines, ...(tgs.length > LIMIT ? { truncated: `first ${LIMIT} shown; narrow with system_ref or search` } : {}), ...(refs.length && !tgs.length ? { hint: "none visible for those system refs: " + note } : { note }) };
}

// TALKGROUP CHECK: once a day (TALKGROUP_CHECK_HOURS, default 24; TALKGROUP_CHECK=off turns it off) the Worker
// saves ThinLine's talkgroup list and compares it with the last one. New, renamed and removed talkgroups go to
// /status, the setup page, the connector's talkgroups tool and the Discord log channel, so the owner knows when
// local/channels.csv needs a new row. The first check only saves the list.
async function talkgroupCheck(env, force) {
  if (!env.SEEN || !env.TLR_HOST || !env.TLR_API_KEY) return null;
  if (!force && String(env.TALKGROUP_CHECK ?? "on").trim().toLowerCase() === "off") return null;
  const now = Date.now();
  const hours = Math.max(Number(env.TALKGROUP_CHECK_HOURS) || 24, 1);
  if (!force && now - Number((await env.SEEN.get("tg:at")) || 0) < hours * 3600000) return null;
  await env.SEEN.put("tg:at", String(now));
  let d;
  try { d = await tlrGet(env, "/api/public/v1/talkgroups"); }
  catch (e) {
    const st = { at: now, error: String((e && e.message) || e).slice(0, 200) };
    await env.SEEN.put("tg:status", JSON.stringify(st));
    await env.SEEN.put("tg:at", String(now - hours * 3600000 + 3600000)); // try again in an hour, not a day
    return st;
  }
  const cur = {};
  for (const t of d.talkgroups || []) {
    if (t.systemRef == null || t.talkgroupRef == null) continue;
    cur[`${t.systemRef}/${t.talkgroupRef}`] = [String(t.systemLabel || ""), String(t.label || ""), String(t.name || "")];
  }
  const prev = safeParse((await env.SEEN.get("tg:snap")) || "null");
  // An empty list is almost always ThinLine or the key failing, not every talkgroup being removed:
  // keep the saved list (so the next check doesn't report them all as new) and retry in an hour.
  if (!Object.keys(cur).length && prev && Object.keys(prev).length) {
    const st = { at: now, error: "ThinLine returned no talkgroups; kept the saved list" };
    await env.SEEN.put("tg:status", JSON.stringify(st));
    await env.SEEN.put("tg:at", String(now - hours * 3600000 + 3600000));
    return st;
  }
  const nm = (x) => x[1] + (x[2] && x[2] !== x[1] ? ` (${x[2]})` : "");
  const lines = [];
  if (prev) {
    for (const k of Object.keys(cur)) {
      const c = cur[k], p = prev[k];
      if (!p) lines.push(`➕ ${c[0]} [${k}] ${nm(c)}`);
      else if (p[0] !== c[0] || p[1] !== c[1] || p[2] !== c[2]) lines.push(`✏️ ${c[0]} [${k}] ${nm(p)} → ${nm(c)}`);
    }
    for (const k of Object.keys(prev)) if (!cur[k]) lines.push(`➖ ${prev[k][0]} [${k}] ${nm(prev[k])}`);
  }
  await env.SEEN.put("tg:snap", JSON.stringify(cur));
  const st = { at: now, talkgroups: Object.keys(cur).length, systems: new Set(Object.keys(cur).map((k) => k.split("/")[0])).size, baseline: !prev, changed: lines.length };
  await env.SEEN.put("tg:status", JSON.stringify(st));
  if (lines.length) {
    const log = parseList((await env.SEEN.get("tg:changes")));
    log.unshift({ at: now, lines: lines.slice(0, 200) });
    await env.SEEN.put("tg:changes", JSON.stringify(log.slice(0, 10)));
    const hook = env.DISCORD_WEBHOOK_LOG || env.DISCORD_WEBHOOK_URL;
    if (hook) {
      const shown = lines.slice(0, 40).join("\n") + (lines.length > 40 ? `\n…and ${lines.length - 40} more (setup page)` : "");
      await sendDiscord(env, `📻 ThinLine talkgroups changed (${lines.length})`, shown + "\n\nAdd the new ones to local/channels.csv if they should be watched. Refs don't change on a rename, so renamed rows keep matching.", 0x9b59b6, hook, env.REVIEW_URL ? String(env.REVIEW_URL).replace(/\/+$/, "") + "/review/setup" : undefined);
    }
  }
  return st;
}
async function talkgroupCheckInfo(env) {
  if (!env.SEEN) return null;
  const st = safeParse((await env.SEEN.get("tg:status")) || "null");
  const changes = parseList((await env.SEEN.get("tg:changes")));
  return { status: st ? { ...st, at: localTime(st.at) } : "not checked yet", recent_changes: changes.slice(0, 5).map((c) => ({ at: new Date(c.at).toISOString(), lines: c.lines.slice(0, 60) })) };
}

// SETUP PAGE (/review/setup, behind the review page's sign-in): checks every piece of an instance in one
// place (bindings, secrets, what the ThinLine key can do and hear, the connector, wakes, publishing, notices,
// the talkgroup check) and says how to fix what is missing. Read-only, except the "Check talkgroups now" button.
async function setupPage(request, url, env, headers) {
  const h = (x) => String(x == null ? "" : x).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const on = (v) => String(v || "").trim().toLowerCase() === "on";
  const ago = (ms) => { if (!ms) return "never"; const m = Math.round((Date.now() - ms) / 60000); return m < 1 ? "just now" : m < 120 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
  const kv = async (k) => (env.SEEN ? Number((await env.SEEN.get(k)) || 0) : 0);
  const sections = [];
  const sec = (title, rows) => sections.push({ title, rows });
  const row = (state, name, detail, fix) => ({ state, name, detail, fix }); // state: ok | warn | bad | info

  sec("Storage", [
    dbOf(env) ? row("ok", "D1 database", env.WAKELOCK && !env.DB ? "bound as WAKELOCK (atomic wakes)" : "bound as DB (atomic wakes)") : row("bad", "D1 database", "missing", "Settings → Bindings → D1 database, variable name DB."),
    env.SEEN ? row("ok", "KV namespace SEEN", "bound") : row("bad", "KV namespace SEEN", "missing", "Settings → Bindings → KV namespace, variable name SEEN."),
  ]);

  // ThinLine
  const tl = [];
  let systems = null;
  if (!env.TLR_HOST || !env.TLR_API_KEY) {
    tl.push(row("bad", "ThinLine address and key", `TLR_HOST ${env.TLR_HOST ? "set" : "missing"}, TLR_API_KEY ${env.TLR_API_KEY ? "set" : "missing"}`, "⚙️ Settings → ThinLine: the ThinLine address (https://your-scanner) and API key (a tlr_… key from ThinLine's API page), entered together."));
  } else {
    tl.push(row("ok", "ThinLine address", env.TLR_HOST));
    const probe = async (path) => { try { return await tlrGet(env, path); } catch (e) { return { _err: String((e && e.message) || e) }; } };
    const [tr, hl, sy] = await Promise.all([probe("/api/public/v1/transcripts?limit=1"), probe("/api/public/v1/health"), probe("/api/public/v1/systems")]);
    tl.push(tr._err ? row("bad", "Key: Transcripts", tr._err, "In ThinLine, give the key's user the Transcripts API capability (and a plan with transcripts).") : row("ok", "Key: Transcripts", "allowed"));
    tl.push(hl._err ? row("info", "Key: Health", "not allowed (optional)") : row("ok", "Key: Health", hl.version ? `ThinLine ${hl.version}, ${hl.status || "?"}` : "allowed"));
    if (sy._err) tl.push(row("warn", "System and talkgroup lists", sy._err, "Update ThinLine to 26.12.01 or later for /systems and /talkgroups (the talkgroups tool and the talkgroup check need them)."));
    else { systems = sy.systems || []; tl.push(row(systems.length ? "ok" : "bad", "Systems this key can hear", `${systems.length}`, systems.length ? "" : "Give the key's ThinLine user the systems and talkgroups to watch.")); }
  }
  tl.push(env.TLR_SECRET ? row("ok", "Webhook secret (TLR_SECRET)", "set") : row("bad", "Webhook secret (TLR_SECRET)", "missing", "Set TLR_SECRET and enter the same value in ThinLine's custom alert webhook."));
  const lastAlert = await kv("ctx:lastAlertAt");
  tl.push(row(lastAlert && Date.now() - lastAlert < 86400000 ? "ok" : "warn", "Last alert received", ago(lastAlert), lastAlert ? "" : `In ThinLine add a custom alert webhook to ${url.origin}/ with the TLR_SECRET as its secret.`));
  tl.push(on(env.POLL) ? row("ok", "Transcript poller (POLL)", `on, context ${contextMode(env) || "off"}`) : row("warn", "Transcript poller (POLL)", "off", "⚙️ Settings → ThinLine → Transcript poller = on, and the Worker needs the cron trigger * * * * * (Cloudflare: Settings → Trigger events)."));
  sec("ThinLine", tl);

  sec("Claude", [
    env.MCP_SECRET ? row("ok", "Scribe connector", `${url.origin}/mcp/•••• (MCP_SECRET)`) : row("bad", "Scribe connector", "off", "Set MCP_SECRET, then add https://<worker>/mcp/<MCP_SECRET> as a custom connector in claude.ai."),
    env.CLAUDE_FIRE_URL && env.CLAUDE_FIRE_TOKEN ? row("ok", "Main task trigger", "set") : row("bad", "Main task trigger", "missing", "⚙️ Settings → Wakes: the main task trigger address and token, from the scheduled task's API trigger."),
    hasBackup(env) ? row((await aiTarget(env)) === "backup" ? "warn" : "ok", "Backup task trigger", `set · ${aiMode(env)} · in use: ${(await aiTarget(env)) === "backup" ? "BACKUP account" : "main account"}`) : row("info", "Backup task trigger", "not set (optional: a second account's task, used when this one runs out)"),
    env.CLAUDE_FIRE_URL_LIGHT && env.CLAUDE_FIRE_TOKEN_LIGHT ? row("ok", "Light task trigger", "set") : row("info", "Light task trigger", "not set (optional: routine traffic goes to the main task)"),
    row("info", "Last wake", ago(await kv("wake:last"))),
  ]);

  // Each extra Page (FB_PAGES): settings, then one call to Facebook with its own token to prove the token works.
  const pageRows = multiPage(env) ? await Promise.all(fbPages(env).slice(1).map(async (pg) => {
    if (!pageReady(pg)) return row("warn", `Page: ${pg.title}`, "not connected", `Set ${pg.idVar} (variable) and ${pg.tokenVar} (secret).`);
    if (!pg.counties.length) return row("warn", `Page: ${pg.title}`, "no counties", `Set FB_PAGE_COUNTIES_${pg.key} (";"-separated, as in the post header: "Scioto County, OH; Gallia County, OH").`);
    try {
      const me = await fbCall(env, pg.id, { fields: "name" }, "GET", pg);
      return row("ok", `Page: ${pg.title}`, `Facebook answered as "${me.name || pg.id}" · ${pg.counties.length} counties`);
    } catch (e) {
      return row("bad", `Page: ${pg.title}`, `Facebook refused: ${String(e.message || e).slice(0, 160)}`, `Check ${pg.idVar} is the Page's ID and ${pg.tokenVar} is that Page's own token (not a user token).`);
    }
  })) : [];
  sec("Publishing", [
    publisherReady(env) ? row("ok", publisherName(env), "connected") : row("warn", publisherName(env), "not connected", usePubler(env) ? "⚙️ Settings → Publishing: the Publer API key, workspace ID and account IDs." : "⚙️ Settings → Facebook Pages: the main Page's ID and token (docs/SETUP.md step 5)."),
    ...pageRows,
    row(on(env.AUTO_POST) ? "ok" : "info", "Auto-posts (AUTO_POST)", on(env.AUTO_POST) ? `on, ${Number(env.AUTO_POST_DELAY_MINUTES || 5)} min delay` : "off: every post stays a draft"),
    !env.IMAGE_KEY ? row("warn", "Map images", "IMAGE_KEY missing", "Add the secret IMAGE_KEY in Cloudflare, the same value as on the image Worker (docs/SETUP.md step 6).")
      : !env.IMAGE_BASE ? row("warn", "Map images", "IMAGE_KEY set, no image Worker address", "⚙️ Settings → Images → Image Worker address (https://<image-worker>.<account>.workers.dev/map.png).")
      : !env.IMAGE_WORKER && /\.workers\.dev\//.test(String(env.IMAGE_BASE)) ? row("warn", "Map images", "IMAGE_KEY set, image Worker not bound", "Two Workers on one account's workers.dev can't call each other: add the Service binding IMAGE_WORKER to your image Worker (Cloudflare: Settings → Bindings).")
      : row("ok", "Map images", env.IMAGE_WORKER ? "IMAGE_KEY set, image Worker bound" : "IMAGE_KEY set"),
    env.ACCESS_TEAM && env.ACCESS_AUD ? row("ok", "Review page sign-in", "Cloudflare Access") : row("warn", "Review page sign-in", env.REVIEW_TOKEN ? "token only" : "not protected", "Put /review behind Cloudflare Access and set ACCESS_TEAM and ACCESS_AUD in Cloudflare (docs/SETUP.md step 3)."),
    env.REVIEW_URL ? row("ok", "REVIEW_URL", env.REVIEW_URL) : row("info", "REVIEW_URL", "not set (notice links go nowhere)", "⚙️ Settings → Page → Review page address."),
  ]);

  sec("Settings panel", [
    panelOff(env) ? row("warn", "Panel values", "ignored (SETTINGS_PANEL=off)") : row("ok", "Panel values", `${(await panelRows(env.__base || env, true).catch(() => [])).length} saved · ⚙️ Settings tab`),
    settingsKeyOk(env) ? row("ok", "Encryption key (SETTINGS_KEY)", "set") : row("warn", "Encryption key (SETTINGS_KEY)", env.SETTINGS_KEY ? "too short" : "not set",
      "Needed to save secrets (tokens, webhooks) in the panel. Add a Worker secret SETTINGS_KEY of 32+ random characters (docs/SETTINGS.md). Never change it afterwards: saved secrets would have to be entered again."),
    ...(await secretHealth(env).then((h) => [
      h.unreadable.length ? row("bad", "Secrets that can't be read", h.unreadable.join(", "), "SETTINGS_KEY changed or was replaced: enter these again on the ⚙️ Settings tab (or put the previous key back as SETTINGS_KEY_OLD). Until then the Worker uses Cloudflare's value for them, if any.")
        : row("ok", "Saved secrets", "all readable"),
      oldKeyOk(env) ? (h.old.length ? row("info", "Key change in progress", `${h.old.length} secret(s) still on the old key; re-encrypted a few each minute`)
        : row("ok", "Key change", "done: every secret uses the new SETTINGS_KEY. Delete the SETTINGS_KEY_OLD secret now.")) : null,
    ].filter(Boolean)).catch(() => [])),
    env.ACCESS_TEAM && env.ACCESS_AUD ? row("ok", "Who can change settings", "people signed in through Cloudflare Access") : row("warn", "Who can change settings", "anyone with the review token", "Put the review page behind Cloudflare Access."),
  ]);

  sec("Notices", [
    env.DISCORD_WEBHOOK_URL || env.DISCORD_WEBHOOK_LOG ? row("ok", "Discord", ["URL", "DRAFTS", "POSTS", "LOG"].filter((k) => env[k === "URL" ? "DISCORD_WEBHOOK_URL" : "DISCORD_WEBHOOK_" + k]).join(", ")) : row("info", "Discord", "off"),
    env.PUSHOVER_TOKEN && env.PUSHOVER_USER ? row("ok", "Pushover", "set") : row("info", "Pushover", "off"),
  ]);

  const tg = await talkgroupCheckInfo(env);
  const st = tg && typeof tg.status === "object" ? tg.status : null;
  sec("Talkgroup check", [
    String(env.TALKGROUP_CHECK ?? "on").toLowerCase() === "off" ? row("info", "Daily check", "off (TALKGROUP_CHECK=off)") : row(st && !st.error ? "ok" : st ? "warn" : "info", "Daily check", st ? (st.error ? `error at ${st.at}: ${st.error}` : `${st.at}: ${st.talkgroups} talkgroups on ${st.systems} systems${st.baseline ? " (first list saved)" : `, ${st.changed} changed`}`) : "not checked yet"),
  ]);

  const icon = { ok: "✅", warn: "⚠️", bad: "❌", info: "ℹ️" };
  const body = sections.map((s) => `<h2>${h(s.title)}</h2><table class="chk">${s.rows.map((r) => `<tr class="${r.state}"><td>${icon[r.state]}</td><td>${h(r.name)}</td><td>${h(r.detail)}${r.fix ? `<div class="fix">${h(r.fix)}</div>` : ""}</td></tr>`).join("")}</table>`).join("");
  const sysTable = systems ? `<h2>Systems this key can hear (${systems.length})</h2><table class="sys">${systems.slice().sort((a, b) => String(a.label).localeCompare(String(b.label))).map((x) => `<tr><td>${h(x.systemRef)}</td><td>${h(x.label)}</td><td>${h(x.talkgroupCount)} talkgroup${x.talkgroupCount === 1 ? "" : "s"}</td></tr>`).join("")}</table><p class="note">Only what the key's ThinLine user can hear is listed. To watch a new county, give that user its talkgroups in ThinLine.</p>` : "";
  const changes = tg && tg.recent_changes.length ? `<h2>Recent talkgroup changes</h2>${tg.recent_changes.map((c) => `<h3>${h(new Date(c.at).toLocaleString("en-US", { timeZone: ZONE }))}</h3><pre>${h(c.lines.join("\n"))}</pre>`).join("")}` : "";
  const pageName = h(env.PAGE_NAME || "TLR Scribe");
  // STATUS: the full /status report (recent wakes, last hour of transcripts, memory), behind this page's sign-in.
  let statusBlock = "";
  try { statusBlock = `<h2>Status</h2><details><summary>Full status report (wakes, last hour of transcripts, memory)</summary><pre>${h(JSON.stringify(await statusReport(env), null, 2))}</pre></details>`; }
  catch (e) { statusBlock = `<h2>Status</h2><p class="note">Status report failed: ${h(String((e && e.message) || e).slice(0, 200))}</p>`; }
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${pageName} · Setup</title>
<style>:root{color-scheme:light dark;--bg:#fff;--fg:#1d1f23;--mut:#666;--line:#ddd;--warn:#fff6db;--bad:#fde8e8}@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--fg:#e6e6e6;--mut:#9aa;--line:#2a2e36;--warn:#3a3214;--bad:#3d1b1b}}
body{background:var(--bg);color:var(--fg);font:15px/1.45 system-ui,sans-serif;margin:0 auto;max-width:860px;padding:16px}h1{font-size:22px}h2{font-size:17px;margin:24px 0 6px}h3{font-size:14px;margin:12px 0 4px;color:var(--mut)}
table{border-collapse:collapse;width:100%}td{border-top:1px solid var(--line);padding:6px 8px;vertical-align:top;overflow-wrap:anywhere}table.chk td:first-child{width:28px}table.chk td:nth-child(2){width:32%}table.sys td:first-child{width:90px;white-space:nowrap}tr.warn{background:var(--warn)}tr.bad{background:var(--bad)}
.fix{color:var(--mut);font-size:13px;margin-top:2px}.note{color:var(--mut);font-size:13px}pre{white-space:pre-wrap;font-size:13px;border:1px solid var(--line);padding:8px;border-radius:6px}
button{font:inherit;padding:8px 14px;border-radius:8px;border:1px solid var(--line);background:transparent;color:inherit;cursor:pointer}a{color:inherit}</style></head><body>
<h1>${pageName} · Setup</h1><p><a href="./">← Review page</a> · <button id="tg">Check talkgroups now</button> <span id="tgmsg" class="note"></span></p>${body}${sysTable}${changes}${statusBlock}
<script>if(new URLSearchParams(location.search).has("token")){const u=new URL(location.href);u.searchParams.delete("token");history.replaceState(null,"",u.pathname+u.search+u.hash);}document.getElementById("tg").onclick=async()=>{const m=document.getElementById("tgmsg");m.textContent="Checking…";try{const r=await fetch("api/talkgroups-check",{method:"POST",headers:{"X-Scribe":"1","Content-Type":"application/json"},body:"{}"});const j=await r.json();if(j.error){m.textContent=j.error;return;}location.reload();}catch(e){m.textContent=String(e);}};</script>
</body></html>`;
  return new Response(html, { headers });
}

function localTime(ms) {
  return new Date(ms).toLocaleTimeString("en-US", { timeZone: ZONE, hour: "numeric", minute: "2-digit" });
}
function runName(r) { return r === "main" || r === "light" || r === "urgent" ? r : null; }
const ids90 = (ids) => [...new Set((ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 90);
const ph = (n, from = 1) => Array.from({ length: n }, (_, i) => "?" + (i + from)).join(",");

// NEARBY ALERTS (get_work): radio batches arrive minutes after the alerts heard in the same minutes (a busy
// feed runs behind), so an alert ("EMERGENCY EMERGENCY EMERGENCY") is often read before the transmission that
// names its train. Each new batch carries the recent alerts on its systems whose time falls inside it (from
// NEARBY_ALERT_MINUTES before its first line to 5 after its last), with their outcome, so the run reads them
// together and can tie the alert to a train. On by default with CONTEXT=always; NEARBY_ALERTS=on/off.
function nearbyAlertsOn(env) {
  const v = String(env.NEARBY_ALERTS || "").toLowerCase();
  return v === "on" || (v !== "off" && contextMode(env) === "always");
}
async function nearbyAlerts(db, env, now, batches) {
  if (!batches.length || !nearbyAlertsOn(env)) return batches;
  const lead = Math.min(Math.max(Number(env.NEARBY_ALERT_MINUTES || 15), 1), 60);
  const rows = (await db.prepare("SELECT id, created_at, status, outcome, body FROM items WHERE kind = 'alert' AND created_at >= ?1 ORDER BY id DESC LIMIT 300")
    .bind(now - 4 * 3600000).all()).results || [];
  const alerts = [];
  for (const r of rows) for (const l of tsLines("alert", r.body)) {
    const min = tsMinutes(l.when, r.created_at);
    if (min != null) alerts.push({ id: r.id, min, sys: String(l.ref).split("/")[0], when: l.when, channel: l.channel, text: l.text, status: r.status, outcome: r.outcome });
  }
  if (!alerts.length) return batches;
  return batches.map((b) => {
    const lines = tsLines("context", b.text.replace(/^📎[^\n]*\n\n/, ""));
    const mins = lines.map((l) => tsMinutes(l.when, now)).filter((m) => m != null);
    if (!mins.length) return b;
    const first = Math.min(...mins), last = Math.max(...mins);
    const systems = new Set(lines.map((l) => String(l.ref).split("/")[0]).filter(Boolean));
    const near = alerts.filter((x) => (!x.sys || systems.has(x.sys)) && x.min >= first - lead && x.min <= last + 5)
      .sort((x, y) => x.min - y.min).slice(0, 10)
      .map((x) => ({ id: x.id, when: x.when, channel: x.channel, text: x.text.length > 300 ? x.text.slice(0, 299) + "…" : x.text, ...(x.status === "done" ? { outcome: x.outcome || "" } : { status: x.status }) }));
    return near.length ? { ...b, nearby_alerts: near } : b;
  });
}
// SAME NUMBER EARLIER (get_work): a dispatch address is often garbled differently on every page ("666 LOUIS
// SPENCE AND VISION ROAD", "666 LOUISVILLE DIVISION ROAD") while one or two pages say it clearly ("666 LEWIS
// SUBDIVISION ROAD"). When those clear pages went to an earlier run that skipped the call (a burn that later
// grew), the run that finally drafts it sees only the garbled ones (Wayne WV brush fire, draft 1788,
// 2026-12-20). So each new alert or batch line with a house number before a road word carries the earlier lines
// (last SAME_NUMBER_MINUTES, default 90, any outcome) on the same system that say that number before words, and
// LOCATION 10 counts them all. SAME_NUMBER=off turns it off.
const SN_ROAD = "ROAD|RD|STREET|ST|DRIVE|DR|LANE|LN|AVENUE|AVE|HIGHWAY|HWY|ROUTE|RT|PIKE|HOLLOW|HOLLER|CREEK|BRANCH|FORK|RIDGE|HILL|TERRACE|WAY|CIRCLE|COURT|CT|PLACE|TRAIL|BOULEVARD|BLVD|LOOP|RUN|PARKWAY|EXTENSION|ALLEY|SUBDIVISION";
const SN_RE = new RegExp(`\\b(\\d{2,5})((?:\\s+[A-Z][A-Z']*){1,6}?)\\s+(?:${SN_ROAD})\\b`, "g");
function snNumbers(text) {
  const out = new Set();
  for (const m of String(text || "").toUpperCase().matchAll(SN_RE)) {
    if (/^\s+(?:YEAR|YEARS|YOA|MONTH|MINUTES?|HOURS?|MILES?|FEET|FOOT|BLOCK)\b/.test(m[2])) continue;
    out.add(m[1]);
  }
  return out;
}
async function sameNumberEarlier(db, env, now, items, kind) {
  if (!items.length || String(env.SAME_NUMBER || "").toLowerCase() === "off") return items;
  const mins = Math.min(Math.max(Number(env.SAME_NUMBER_MINUTES) || 90, 10), 240);
  const want = items.map((it) => {
    const nums = new Map(); // number -> systems
    for (const l of tsLines(kind, it.text.replace(/^📎[^\n]*\n\n/, ""))) for (const n of snNumbers(l.text)) {
      if (!nums.has(n)) nums.set(n, new Set());
      nums.get(n).add(String(l.ref).split("/")[0]);
    }
    return nums;
  });
  if (!want.some((w) => w.size)) return items;
  const skip = new Set(items.map((it) => it.id));
  const rows = (await db.prepare("SELECT id, kind, created_at, status, outcome, body FROM items WHERE created_at >= ?1 ORDER BY id DESC LIMIT 400")
    .bind(now - mins * 60000).all()).results || [];
  const lines = [];
  for (const r of rows) {
    if (skip.has(r.id)) continue;
    for (const l of tsLines(r.kind, String(r.body || "").replace(/^📎[^\n]*\n\n/, ""))) {
      const t = String(l.text || "").toUpperCase();
      if (/^\(tones were sent/i.test(t)) continue;
      lines.push({ id: r.id, kind: r.kind, sys: String(l.ref).split("/")[0], min: tsMinutes(l.when, r.created_at), when: l.when, channel: l.channel, text: l.text, up: t, status: r.status, outcome: r.outcome });
    }
  }
  return items.map((it, i) => {
    if (!want[i].size) return it;
    const seen = new Set();
    const found = [];
    for (const [n, systems] of want[i]) {
      const re = new RegExp(`(?<!\\b(?:ENGINE|SQUAD|MEDIC|UNIT|STATION|RESCUE|TRUCK|TANKER|BRUSH|CAR|COMMAND|UTILITY|CHIEF|AMBULANCE|LADDER)\\s)\\b${n}\\s+[A-Z]`);
      for (const x of lines) {
        if (!re.test(x.up) || (x.sys && !systems.has(x.sys) && !systems.has(""))) continue;
        const key = x.up.replace(/\s+/g, " ").trim();
        if (seen.has(key)) continue;
        seen.add(key);
        found.push(x);
      }
    }
    if (!found.length) return it;
    const list = found.sort((x, y) => (x.min ?? 0) - (y.min ?? 0)).slice(-8)
      .map((x) => ({ id: x.id, when: x.when, channel: x.channel, text: x.text.length > 300 ? x.text.slice(0, 299) + "…" : x.text, ...(x.status === "done" ? { outcome: (x.outcome || "").slice(0, 200) } : { status: x.status }) }));
    return { ...it, same_number_earlier: list };
  });
}
// OUTCOME LINES (get_work): the line that says how a call ended ("no injuries", "two patient refusals", "units clear
// of the scene") rarely repeats the address, so runs skipped it as matching nothing, and the timeout then closed
// the post as quiet (9 of 10 crash posts without an update had an outcome on the air, 2026-12-21 review). Each open
// or just-ended incident whose title names a county carries the lines heard on that county's systems since its
// dispatch that sound like an outcome and that no run has settled yet. The bot uses each one or rules it out, and
// says so with outcomes_checked; until then the incident can't be timed out or ended. OUTCOME_LINES=off turns it off.
const OUTCOME_PATTERNS = [
  ["injuries", /\b(?:NO|NEGATIVE|ZERO|WITHOUT|NON)\s+(?:\w+\s+){0,2}?INJUR(?:Y|IES|ED)\b|\b(?:NOBODY|NO ?ONE)\s+(?:IS\s+|WAS\s+)?(?:HURT|INJURED)\b|\bUNINJURED\b|\bMINOR INJUR/],
  ["occupants", /\b(?:NO|NEGATIVE)\s+ENTRAPMENT\b|\b(?:EVERYONE|EVERYBODY|OCCUPANTS?|DRIVER|PATIENTS?)\b.{0,25}\b(?:OUT OF (?:THE |THEIR )?(?:VEHICLES?|CARS?|TRUCK)|EXTRICATED|FREED)\b/],
  ["refusal", /\bREFUS(?:E[SD]?|ALS?|ING)\b|\bDECLIN(?:E[SD]?|ING)\b|\bAMA\b|\b(?:NEGATIVE|NO|NON) TRANSPORTS?\b/],
  ["road", /\b(?:ROAD|ROADWAY|LANES?|TRAFFIC|HIGHWAY|BRIDGE|RAMP)\b.{0,30}\b(?:OPEN|REOPEN(?:ED)?|SHUT ?DOWN|CLOSED|BLOCKED|FLOW(?:ING)?)\b|\b(?:VEHICLES?|CARS?)\b.{0,25}\b(?:OUT OF|OFF) (?:THE )?ROAD(?:WAY)?\b/],
  ["cancelled", /\b(?:CANCEL(?:L?ED)?|DISREGARD|STAND DOWN)\b.{0,40}\b(?:AIR|HELICOPTER|EVAC|VAC|LZ|LANDING ZONE|FIRE|EMS|UNITS?|COMPANY|STATION|RESPONSE)\b|\b(?:AIR|HELICOPTER|EVAC|LZ|LANDING ZONE|FIRE|EMS|UNITS?|COMPANY|STATION)\b.{0,40}\b(?:CANCEL(?:L?ED)?|DISREGARD|STAND DOWN)\b/],
  ["clear", /\bCLEAR(?:ING|ED)?\b.{0,20}\b(?:SCENE|COMMAND)\b|\bSCENE\b.{0,12}\bCLEAR(?:ED)?\b|\b(?:ALL|FIRE|\d{2,4})\b.{0,20}\b(?:UNITS|DEPARTMENTS?)\b.{0,20}\bCLEAR(?:ING|ED)?\b|\b(?:TERMINAT\w*\b.{0,15}\bCOMMAND|COMMAND\b.{0,15}\bTERMINAT\w*)\b/],
];
const OUTCOME_FIRE = /\bFIRE(?:'?S)? (?:IS |HAS BEEN )?(?:OUT|CONTAINED|KNOCKED DOWN|EXTINGUISHED)\b|\bUNDER CONTROL\b|\bKNOCKED DOWN\b|\bFALSE ALARM\b|\bNOTHING (?:SHOWING|FOUND)\b|\bFOOD ON THE STOVE\b|\bBURNT FOOD\b/;
const OUTCOME_CRASH = /\b(?:MVA|MVC|WRECK|CRASH|ACCIDENT|AIRBAGS?|RESTRAINED)\b/;
// What the first unit found, often not what was paged ("one vehicle versus deer" on a two-vehicle page).
const OUTCOME_SIZE_UP = /\b(?:VERSUS|VS|STRUCK|HIT) (?:A |THE )?DEER\b|\bON SCENE\b.{0,60}\b(?:SINGLE|ONE|TWO|THREE|1|2|3) (?:VEHICLES?|CARS?|PATIENTS?|OCCUPANTS?)\b/;
const OUTCOME_PATIENT = /\bPATIENTS?\b|\bTRANSPORT\w*\b|\bPAIN\b|\b(?:FE)?MALE\b|\bEN ?ROUTE TO\b/;
// Only the words of a tied unit count for these: on their own they are every medical call and routine status.
const OUTCOME_TIED = [["transported", /\bTRANSPORT(?:ING|ED)?\b|\b(?:WITH|HAVE) (?:ONE|TWO|THREE|1|2|3) (?:\w+ )?(?:PATIENTS?|(?:FE)?MALES?)\b/], ["clear", /\bCLEAR(?:ING)?\b|\bRETURNING\b|\bBACK IN (?:SERVICE|QUARTERS)\b|\bAVAILABLE\b/]];
// Kentucky's public 10-codes: 10-45 non-injury crash, signal 8 disregard. Other areas say it in words.
const OUTCOME_CODES = { KY: [["injuries", /\b10 ?45\b|\b(?:ITS|BE|IS|THIS|THAT|THE|A) (?:A )?45\b/], ["cancelled", /\bSIGNAL (?:8|EIGHT)\b/]] };
// WHERE IT REALLY IS (2026-12-29, Catlettsburg KY vehicle fire paged "between the 3100 block of Louisa and 25th Street":
// a minute later a unit was "AT THE MOUTH OF 28TH STREET", the run called the line garbled, and no later run went back
// to it). For a call on a road whose title gives no exact spot yet, a line on its own channels (or by its own unit)
// within OUTCOME_PLACE_MIN minutes of the page that puts someone at a named road is listed as kind "location".
const OUTCOME_ON_ROAD = /crash|collision|struck|(?:vehicle|car|truck|brush|grass|outdoor|woods) fire|road|tree|wires?|power line/i;
const OUTCOME_EXACT = /\b(?:near|at|and|MM|mile marker|exit|in front of|ramp)\b|&/i;
const OUTCOME_PLACE = /\b(?:MOUTH OF|(?:INTERSECTION|CORNER) (?:OF|AT|WITH)|(?:JUST|RIGHT) (?:AT|PAST|BEFORE|BY|OFF|ABOVE|BELOW|UP FROM|DOWN FROM)|NEAR|IN FRONT OF|ACROSS FROM|BETWEEN|AT)\s+(?:THE\s+)?(?:(?!STATE\b|COUNTY\b|THE\b|SCENE\b|SIDE\b)[A-Z0-9']+\s+){1,3}?(?:STREET|ROAD|AVENUE|LANE|DRIVE|HOLLOW|HOLLER|BRANCH|CREEK|FORK|HILL|PIKE|BOULEVARD|HIGHWAY|BRIDGE)\b/;
const OUTCOME_PLACE_MIN = 30;
const OUTCOME_MAX = 10, OUTCOME_HOURS = 6;
function outcomeOn(env) { return String(env.OUTCOME_LINES || "").toLowerCase() !== "off"; }
// What an incident's record says about where to listen: its county, its dispatch time, its units and channels.
function outcomeScope(inc) {
  const title = String(inc.title || "");
  const c = title.match(/(?:^|[,·])\s*([^,·]+?) County, ([A-Z]{2})\b/);
  if (!c) return null;
  const saved = Number(inc.created_at);
  const heard = tsMinutes(title.replace(/, \d{4}(?=,)/, ""), saved);
  const made = tsMinutes(formatWhen(saved), saved);
  const field = (k) => (String(inc.track || "").match(new RegExp(`^${k}:\\s*(.*)$`, "im")) || [])[1] || "";
  const numbers = new Set([...`${field("Units")} ${field("Stations")}`.matchAll(/\b(\d{2,4})\b/g)].map((m) => m[1]));
  const radios = new Set([...field("Radios").matchAll(/\b(\d{3,})\b/g)].map((m) => m[1]));
  const parts = title.split(" · ");
  const loc = parts.slice(1, Math.max(1, parts.findIndex((p) => / County, [A-Z]{2}\b/.test(p)))).join(" · ");
  const vague = OUTCOME_ON_ROAD.test(parts[0]) && !/structure|house/i.test(parts[0]) && (/\bbetween\b/i.test(loc) || !OUTCOME_EXACT.test(loc));
  return { vague, prefix: `${c[1]} ${c[2]} `.toUpperCase(), state: c[2], from: heard != null && Math.abs(made - heard) < 720 ? heard : made - 15,
    crash: /crash|collision|struck/i.test(title.split("·")[0]), numbers, radios, channels: field("Channels").toUpperCase() };
}
function onRecordChannel(scope, x) {
  const tg = (x.label.split(" / ")[1] || "").split(" — ")[0].trim();
  return tg.length >= 4 && scope.channels.includes(tg);
}
// Whether a channel (its label in capitals) is one to listen to for that incident.
function outcomeInCounty(scope, label) {
  if (label.startsWith(scope.prefix)) return true;
  if (/^[^/]+ [A-Z]{2} PUBLIC SAFETY\b/.test(label)) return false; // another county's own system
  return onRecordChannel(scope, { label }); // a shared channel (state police) the record lists
}
function outcomeKind(scope, x) {
  const t = x.up;
  const tied = [...scope.numbers].some((n) => new RegExp(`\\b${n}\\b`).test(t)) || (x.radio && scope.radios.has(x.radio));
  for (const [kind, re] of [...(OUTCOME_CODES[scope.state] || []), ...OUTCOME_PATTERNS]) {
    if (!scope.crash && kind === "injuries" && !/INJUR|HURT/.test(t)) continue; // a crash code says nothing about a fire
    if (re.test(t)) return { kind, tied };
  }
  if (!scope.crash && OUTCOME_FIRE.test(t)) return { kind: "result", tied };
  if (scope.crash && OUTCOME_SIZE_UP.test(t)) return { kind: "size_up", tied };
  if (scope.crash && OUTCOME_CRASH.test(t) && OUTCOME_PATIENT.test(t)) return { kind: "patients", tied };
  if (tied) for (const [kind, re] of OUTCOME_TIED) if (re.test(t)) return { kind, tied };
  if (scope.vague && x.min - scope.from <= OUTCOME_PLACE_MIN && (tied || onRecordChannel(scope, x)) && OUTCOME_PLACE.test(t)) return { kind: "location", tied };
  return null;
}
// The unsettled outcome lines of each incident: Map id -> [{key, when, channel, text, kind, same_unit?, status}].
async function outcomeLines(db, env, now, incidents) {
  const out = new Map();
  const scoped = outcomeOn(env) ? incidents.map((inc) => ({ inc, scope: outcomeScope(inc) })).filter((x) => x.scope) : [];
  if (!scoped.length) return out;
  await db.prepare("CREATE TABLE IF NOT EXISTS outcome_checks (incident_id INTEGER NOT NULL, line TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (incident_id, line))").run();
  const rows = (await db.prepare("SELECT id, kind, created_at, status, outcome, body FROM items WHERE created_at >= ?1 ORDER BY id DESC LIMIT 600")
    .bind(Math.max(now - OUTCOME_HOURS * 3600000, Math.min(...scoped.map((x) => Number(x.inc.created_at))) - 30 * 60000)).all()).results || [];
  const lines = [];
  for (const r of rows) tsLines(r.kind, String(r.body || "").replace(/^📎[^\n]*\n\n/, "")).forEach((l, i) => {
    const min = tsMinutes(l.when, r.created_at);
    if (min == null || /^\(tones were sent/i.test(l.text)) return;
    lines.push({ key: `${r.id}:${i}`, min, when: l.when, channel: l.channel, label: l.channel.toUpperCase(), radio: l.radio, text: l.text, up: l.text.toUpperCase(), status: r.status });
  });
  lines.sort((x, y) => x.min - y.min);
  for (const { inc, scope } of scoped) {
    const checked = new Set(((await db.prepare("SELECT line FROM outcome_checks WHERE incident_id = ?1").bind(inc.id).all()).results || []).map((r) => r.line));
    const seen = [], found = [];
    for (const x of lines) {
      if (x.min <= scope.from || !outcomeInCounty(scope, x.label)) continue;
      const k = outcomeKind(scope, x);
      if (!k) continue;
      const words = x.up.replace(/\s+/g, " ").trim();
      if (seen.some((y) => y.words === words && x.min - y.min <= 3)) continue; // the same call on two channels
      seen.push({ words, min: x.min });
      if (checked.has(x.key)) continue;
      found.push({ key: x.key, when: x.when, channel: x.channel, text: x.text.length > 240 ? x.text.slice(0, 239) + "…" : x.text, kind: k.kind, ...(k.tied ? { same_unit: true } : {}), ...(x.status === "done" ? {} : { status: x.status }) });
    }
    if (found.length) out.set(inc.id, found.slice(0, OUTCOME_MAX)); // oldest first; the rest come once these are settled
  }
  return out;
}
async function outcomesChecked(db, now, id, keys) {
  const list = [...new Set((Array.isArray(keys) ? keys : []).map(String).filter((k) => /^\d+:\d+$/.test(k)))].slice(0, 60);
  if (!list.length) return 0;
  await db.prepare("CREATE TABLE IF NOT EXISTS outcome_checks (incident_id INTEGER NOT NULL, line TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (incident_id, line))").run();
  await db.batch(list.map((k) => db.prepare("INSERT OR IGNORE INTO outcome_checks (incident_id, line, at) VALUES (?1, ?2, ?3)").bind(Number(id), k, now)));
  return list.length;
}
// Refuses to end or time out an incident with outcome lines nobody has settled. A record whose post is gone
// (discarded, superseded) ends freely.
async function refuseUnsettled(env, db, now, id, doing) {
  if (!outcomeOn(env) || id == null) return;
  const inc = await db.prepare("SELECT id, title, track, created_at FROM incidents WHERE id = ?1 AND status = 'open'").bind(Number(id)).first();
  if (!inc) return;
  const pdb = await postsDb(env);
  const post = await pdb.prepare("SELECT id FROM posts WHERE incident_id = ?1 AND state IN ('draft', 'scheduled', 'publishing', 'published', 'failed') LIMIT 1").bind(inc.id).first();
  if (!post) return;
  const left = (await outcomeLines(db, env, now, [inc])).get(inc.id);
  if (!left) return;
  throw new Error(`refused: incident ${inc.id} is not ready to ${doing}. These lines from its county may say how it ended and no run has settled them: ${JSON.stringify(left)}. Put the ones that belong to it in the post first, then send every key here, used or ruled out, as outcomes_checked with incident_save {id} or incident_end.`);
}
// How far saved radio batches reach (the newest call bundled), so a run knows whether the traffic after an
// alert is in yet.
async function batchedThrough(env) {
  const c = Number((await env.SEEN.get("ctx:cursor")) || 0);
  return c ? formatWhen(c) : null;
}

async function mcpTool(name, a, env) {
  const db = await store(env);
  if (!db) throw new Error("no D1 database bound (DB or WAKELOCK)");
  const now = Date.now();
  const STALE = 15 * 60000;
  if (name === "get_work") {
    // SHORT RUNS: a run takes at most RUN_MAX_ITEMS items (default 15), urgent alerts and crash and
    // fire pages first (PAGES FIRST, below), then oldest first. When more are waiting, the run finishes and its run log
    // starts the next run at once, so traffic that arrives during a busy run is never stuck behind it.
    const max = Math.min(Math.max(Number(a.max_items) || Number(env.RUN_MAX_ITEMS || 15), 1), 100);
    // Tones-only alerts (no readable transcript) take seconds to handle, so they ride along without counting
    // toward max (up to TONES_EXTRA more); on busy dispatch channels they were half of every run's budget.
    const TONES_EXTRA = 30;
    // URGENT RUN: the first get_work after an urgent-run wake takes that role (only waiting urgent alerts).
    let urgentRun = false;
    if (urgentRunOn(env)) {
      const udb = await urgentDb(env);
      if (udb) urgentRun = !!(await udb.prepare("UPDATE urgent_run SET assigned = ?1 WHERE id = 1 AND fired > 0 AND assigned = 0 AND done < fired AND fired >= ?2 RETURNING fired")
        .bind(now, now - urgentRunMs(env)).first());
    }
    if (!urgentRun && env.SEEN) await env.SEEN.put("run:picked", String(now), { expirationTtl: 86400 }); // the woken run started (BACKUP check)
    const inc = await db.prepare("SELECT id, title, post_ref, track, created_at, updated_at FROM incidents WHERE status = 'open' ORDER BY id").all();
    // CUSTODY FIRST: while a shooting or the like is open, look through more of the waiting batches for its custody line.
    const custody = urgentRun ? [] : custodyScopes(inc.results || []);
    // PAGES FIRST (workRank): a custody line for an open shooting, urgent alerts, then crash and fire pages, then batches with an URGENT_CONTEXT line,
    // then everything else in the order it came in. A batch that only has a keyword takes its turn by time.
    const waitingSql = (where, order, limit) => db.prepare(`SELECT id, kind, created_at, urgent, body FROM items WHERE ${where} AND (status = 'new' OR (status = 'claimed' AND claimed_at < ?1)) ORDER BY ${order} LIMIT ?2`)
      .bind(now - STALE, limit).all();
    const waitAlerts = (await waitingSql(urgentRun ? "kind = 'alert' AND COALESCE(urgent, 0) = 1" : "kind = 'alert'", "COALESCE(urgent, 0) DESC, id", 300)).results || [];
    const waitContext = urgentRun ? [] : (await waitingSql("kind = 'context'", "CASE WHEN urgent >= 2 THEN 0 ELSE 1 END, id", custody.length ? Math.max(max + 1, 100) : max + 1)).results || [];
    const pool = [...waitAlerts, ...waitContext].map((r) => ({ ...r, custody: custodyLines(custody, r) })).map((r) => ({ ...r, rank: r.custody.length ? -1 : workRank(env, r) })).sort((x, y) => x.rank - y.rank || x.id - y.id);
    const picked = [];
    let counted = 0, tones = 0;
    for (const r of pool) {
      const tonesOnly = r.kind === "alert" && /\(tones were sent(, but the transcript was unreadable|; no transcript came through)/.test(String(r.body || ""));
      if (tonesOnly ? tones >= TONES_EXTRA : counted >= max) continue; // tones-only ones further down still ride along
      picked.push(r);
      if (tonesOnly) tones++; else counted++;
    }
    const fresh = { results: picked.sort((x, y) => x.id - y.id) }; // hand them over in time order
    const held = await db.prepare("SELECT id, kind, claimed_by, claimed_at FROM items WHERE status = 'claimed' AND claimed_at >= ?1 ORDER BY id").bind(now - STALE).all();
    // LATE CLEARINGS: incidents ended in the last ENDED_MATCH_MINUTES (default 60), so a clearing that reaches a run
    // after a timeout or another end (the radio batch came in after the run that closed it) can still be matched
    // by station, unit and radio ID (ENDINGS AND CLEARING). Before this the bot only saw open incidents and
    // skipped such clearings as matching nothing (Porter Township SR 140 crash, post 1774, 2026-12-20).
    const endedMin = Math.min(Math.max(Number(env.ENDED_MATCH_MINUTES) || 60, 0), 240);
    const ended = endedMin ? await db.prepare("SELECT id, title, post_ref, track, created_at, ended_at FROM incidents WHERE status = 'ended' AND ended_at >= ?1 ORDER BY id")
      .bind(now - endedMin * 60000).all() : { results: [] };
    const wx = await noteGet(env, "weather");
    const storm = await noteGet(env, "storm");
    const outages = String(env.OUTAGE_MAPS || "").trim() ? await noteGet(env, "outages") : null;
    const last = await db.prepare("SELECT run, created_at, text FROM runlogs ORDER BY id DESC LIMIT 1").first();
    let corrections = [];
    if (reviewOn(env)) {
      const cdb = await postsDb(env);
      const cr = await cdb.prepare("SELECT id, heard, means, scope, note FROM corrections WHERE active = 1 ORDER BY id").all();
      corrections = cr.results || [];
    }
    const rows = fresh.results || [];
    const outcomes = urgentRun ? new Map() : await outcomeLines(db, env, now, [...(inc.results || []), ...(ended.results || [])]);
    const custodyNote = (r) => (r.custody.length ? { custody_lines: r.custody } : {});
    const unsettled = (id) => (outcomes.has(id) ? { outcome_lines: outcomes.get(id) } : {});
    return {
      now: localTime(now),
      ...(urgentRun ? { run_as: "urgent" } : {}),
      new_alerts: await sameNumberEarlier(db, env, now, rows.filter((r) => r.kind === "alert").map((r) => withHints({ id: r.id, saved: localTime(r.created_at), text: r.body, ...custodyNote(r) }, r.body)), "alert"),
      new_context: await sameNumberEarlier(db, env, now, await nearbyAlerts(db, env, now, rows.filter((r) => r.kind === "context").map((r) => withHints({ id: r.id, saved: localTime(r.created_at), urgent: !!r.urgent, text: r.body, ...custodyNote(r) }, r.body))), "context"),
      ...(contextMode(env) === "always" && env.SEEN ? { radio_batched_through: await batchedThrough(env) } : {}),
      more_waiting: rows.length < pool.length,
      claimed_by_another_run: (held.results || []).map((r) => ({ id: r.id, kind: r.kind, run: r.claimed_by, since: localTime(r.claimed_at) })),
      open_incidents: (inc.results || []).map((r) => ({ id: r.id, title: r.title, post_ref: r.post_ref, track: r.track, started: localTime(r.created_at), updated: localTime(r.updated_at), ...unsettled(r.id) })),
      recently_ended: (ended.results || []).map((r) => ({ id: r.id, title: r.title, post_ref: r.post_ref, track: r.track.length > 1500 ? r.track.slice(-1500) : r.track, started: localTime(r.created_at), ended: localTime(r.ended_at), ...unsettled(r.id) })),
      weather: wx ? { text: wx.text, updated: localTime(wx.updated_at) } : null,
      storm_tracker: storm && storm.text ? { text: storm.text, updated: localTime(storm.updated_at) } : null,
      ...(outages ? { power_outages: { text: outages.text, updated: localTime(outages.updated_at) } } : {}),
      last_runlog: last ? { run: last.run, at: localTime(last.created_at), text: last.text.slice(0, 1500) } : null,
      corrections,
      owner_settings: ownerSettings(env),
    };
  }
  if (name === "claim") {
    const list = ids90(a.ids);
    const run = runName(a.run) || "main";
    if (!list.length) return { claimed: [], held_by_another_run: [] };
    const got = await db.prepare(`UPDATE items SET status = 'claimed', claimed_by = ?1, claimed_at = ?2
      WHERE id IN (${ph(list.length, 4)}) AND (status = 'new' OR (status = 'claimed' AND claimed_at < ?3)) RETURNING id`)
      .bind(run, now, now - STALE, ...list).all();
    const claimed = (got.results || []).map((r) => r.id);
    return { claimed, held_by_another_run: list.filter((id) => !claimed.includes(id)) };
  }
  if (name === "mark") {
    const items = (a.items || []).filter((x) => x && Number.isInteger(Number(x.id))).slice(0, 90);
    if (!items.length) return { marked: 0 };
    // With run given, an item another run holds (a live claim) is left alone.
    const run = runName(a.run);
    const res = await db.batch(items.map((x) => run
      ? db.prepare("UPDATE items SET status = 'done', outcome = ?1, done_at = ?2 WHERE id = ?3 AND NOT (status = 'claimed' AND claimed_by <> ?4 AND claimed_at >= ?5) RETURNING id")
        .bind(String(x.outcome || "").slice(0, 500), now, Number(x.id), run, now - STALE)
      : db.prepare("UPDATE items SET status = 'done', outcome = ?1, done_at = ?2 WHERE id = ?3 RETURNING id")
        .bind(String(x.outcome || "").slice(0, 500), now, Number(x.id))));
    const skipped = items.filter((x, i) => !(res[i] && (res[i].results || []).length)).map((x) => Number(x.id));
    return { marked: items.length - skipped.length, ...(run && skipped.length ? { held_by_another_run: skipped } : {}) };
  }
  if (name === "release") {
    const list = ids90(a.ids);
    const run = runName(a.run);
    if (list.length) await db.prepare(`UPDATE items SET status = 'new', claimed_by = NULL, claimed_at = NULL WHERE status = 'claimed'${run ? ` AND claimed_by = ?${list.length + 1}` : ""} AND id IN (${ph(list.length)})`).bind(...list, ...(run ? [run] : [])).run();
    return { released: list.length };
  }
  if (name === "recent_items") {
    const min = Math.min(Math.max(Number(a.minutes) || 60, 1), 240);
    const kind = a.kind === "alert" || a.kind === "context" ? a.kind : null;
    const ago = Math.min(Math.max(Number(a.ending_minutes_ago) || 0, 0), Number(env.D1_KEEP_DAYS || 3) * 1440);
    const contains = String(a.contains || "").trim().slice(0, 80);
    const end = now - ago * 60000;
    const where = ["status = 'done'", "done_at >= ?", "done_at <= ?"], args = [end - min * 60000, end];
    if (kind) { where.push("kind = ?"); args.push(kind); }
    if (contains) { where.push("instr(lower(body), lower(?)) > 0"); args.push(contains); }
    const rows = await db.prepare(`SELECT id, kind, created_at, done_at, outcome, body FROM items WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT 60`).bind(...args).all();
    return { items: (rows.results || []).map((r) => withHints({ id: r.id, kind: r.kind, saved: localTime(r.created_at), outcome: r.outcome, text: r.kind === "alert" ? r.body : r.body.slice(0, 3000) }, r.body)) };
  }
  if (name === "traffic_search") return trafficSearch(db, a, env, now);
  if (name === "incident_save") {
    const title = String(a.title || "").trim().slice(0, 300);
    const track = String(a.track || "").slice(0, 4000);
    const ref = a.post_ref == null ? null : String(a.post_ref).slice(0, 100);
    if (a.id != null && !title && a.track == null) { // only settling outcome lines: the record stays as it is
      if (!(await db.prepare("SELECT id FROM incidents WHERE id = ?1").bind(Number(a.id)).first())) throw new Error(`no incident ${a.id}`);
      return { id: Number(a.id), outcomes_checked: await outcomesChecked(db, now, a.id, a.outcomes_checked) };
    }
    if (!title) throw new Error("title is required");
    if (a.id != null) {
      const r = await db.prepare("UPDATE incidents SET title = ?1, track = ?2, post_ref = COALESCE(?3, post_ref), updated_at = ?4 WHERE id = ?5 RETURNING id")
        .bind(title, track, ref, now, Number(a.id)).first();
      if (!r) throw new Error(`no incident ${a.id}`);
      await outcomesChecked(db, now, r.id, a.outcomes_checked);
      return { id: r.id, updated: true };
    }
    const r = await db.prepare("INSERT INTO incidents (created_at, updated_at, title, post_ref, track) VALUES (?1, ?1, ?2, ?3, ?4) RETURNING id").bind(now, title, ref, track).first();
    return { id: r.id, created: true };
  }
  if (name === "incident_end") {
    await outcomesChecked(db, now, a.id, a.outcomes_checked);
    await refuseUnsettled(env, db, now, a.id, "end");
    const r = await db.prepare("UPDATE incidents SET status = 'ended', ended_at = ?1, updated_at = ?1, track = CASE WHEN ?2 = '' THEN track ELSE track || char(10) || 'Ended: ' || ?2 END WHERE id = ?3 RETURNING id")
      .bind(now, String(a.note || "").slice(0, 300), Number(a.id)).first();
    if (!r) throw new Error(`no incident ${a.id}`);
    return { id: r.id, ended: true };
  }
  if (name === "runlog_read") {
    const hours = Math.min(Math.max(Number(a.hours) || 24, 1), 168);
    const limit = Math.min(Math.max(Number(a.limit) || 5, 1), 20);
    const contains = String(a.contains || "").trim().slice(0, 80);
    const r = contains
      ? await db.prepare("SELECT created_at, run, text FROM runlogs WHERE created_at >= ?1 AND instr(lower(text), lower(?2)) > 0 ORDER BY id DESC LIMIT ?3").bind(now - hours * 3600000, contains, limit).all()
      : await db.prepare("SELECT created_at, run, text FROM runlogs WHERE created_at >= ?1 ORDER BY id DESC LIMIT ?2").bind(now - hours * 3600000, limit).all();
    return { runlogs: (r.results || []).map((x) => ({ at: localTime(x.created_at), run: x.run, text: String(x.text || "").slice(0, 6000) })) };
  }
  if (name === "runlog_write") {
    const run = runName(a.run) || "main";
    let body = String(a.text || "").trim().slice(0, 12000) || "No new alerts.";
    // A run that leaves storm calls "for the next run" loses them: their batches are done, and the next run is just as
    // busy. The log is sent back once so the run adds them now; the second try is always saved.
    if (STORM_LEFT.test(body)) {
      const storm = await noteGet(env, "storm").catch(() => null), key = "stormleft:" + run;
      const asked = await noteGet(env, key).catch(() => null);
      const again = asked && asked.text === "1" && now - Number(asked.updated_at) < 15 * 60000;
      if (again) await noteSet(env, key, "0");
      else if (storm && /ACTIVE/.test(String(storm.text).split("\n")[0]) && await noteSet(env, key, "1")) {
        throw new Error("the run log is not saved yet: it leaves storm calls for the next run, which never sees their traffic. Add them now, one storm_save {add} and one post_update {lines, image add_pts} on the roundup (no lookups needed: a call with no verified point goes in without one, a call with no place stays in the tracker), then send the run log again.");
      }
    }
    body = body.replace(/^📋\s*RUNLOG[^\n]*\n+/u, "");
    const textOut = `📋 RUNLOG${run === "main" ? "" : " " + run.toUpperCase()} ${localTime(now)}\n\n${body}`;
    const r = await db.prepare("INSERT INTO runlogs (created_at, run, text) VALUES (?1, ?2, ?3) RETURNING id").bind(now, run, textOut).first();
    if (run === "urgent") {
      // URGENT RUN: ends only the urgent run; another urgent alert that came in meanwhile starts the next one.
      const udb = await urgentDb(env);
      if (udb) await udb.prepare("UPDATE urgent_run SET done = ?1 WHERE id = 1").bind(now).run();
      await maybeUrgentRun(env, "urgent alert waiting after the urgent run").catch(() => {});
      if (env.SEEN) await flushPendingWake(env).catch(() => {});
      return { id: r.id, saved: true };
    }
    // SINGLE FLIGHT: the woken task's own run log ends its run.
    if (env.SEEN) {
      const runKind = (await env.SEEN.get("run:kind")) || run;
      if (runKind === run) {
        await env.SEEN.put("run:done", String(now), { expirationTtl: 86400 });
        // SHORT RUNS: work still waiting (the run hit RUN_MAX_ITEMS, or traffic came in while it ran)
        // starts the next full run right away instead of waiting for the usual wake gap.
        // FIXED-TIME RUNS: it waits for the next slot instead (an urgent item already woke Claude when it arrived).
        // CATCH-UP: in fixed mode, work that has already waited WAKE_FIXED_CATCHUP_MINUTES (default one slot)
        // starts the next run at once, so a busy hour can't push every draft further behind.
        const waiting = await db.prepare("SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM items WHERE status = 'new'").first();
        if (waiting && Number(waiting.n) > 0 && !/ESCALATE:/.test(body)) {
          const fixed = fixedEvery(env);
          const lagMs = waiting.oldest ? now - Number(waiting.oldest) : 0;
          const catchup = !!(fixed && fixedCatchupMs(env) && lagMs >= fixedCatchupMs(env));
          await env.SEEN.put("wake:pending", JSON.stringify({ reason: `${waiting.n} item(s) waiting after the last run${catchup ? `, oldest ${Math.round(lagMs / 60000)} min (catch-up)` : ""}`, gapMin: catchup ? 0 : fixed || 0, light: false, catchup }));
          await flushPendingWake(env).catch((e) => console.log("wake: next run not started yet", String(e)));
        }
      }
    }
    return { id: r.id, saved: true };
  }
  if (name === "storm_save") {
    const cur = await noteGet(env, "storm");
    const next = stormEdit(cur ? cur.text : "", a);
    // The tracker must not have changed since it was read (an urgent and a main run can overlap).
    const now = await noteGet(env, "storm");
    if ((now ? now.text : "") !== (cur ? cur.text : "")) throw new Error("refused: another run changed the storm tracker just now; nothing was saved. Send the same storm_save again.");
    await noteSet(env, "storm", next);
    return { saved: true, lines: next ? next.split("\n").length : 0 };
  }
  throw new Error(`unknown tool ${name}`);
}


// ---------------------------------------------------------------------------
// JUNK FILTER (Tier 0): Whisper hallucinations, repeated-word loops and acknowledgment-only lines.
// Returns a short reason, or "" for a usable transcript. Radio batches drop junk lines; a keyword
// hit that is junk is never an alert; a tone alert keeps the page but loses the junk text.
// Extra phrases: JUNK_PHRASES (comma-separated, matched as the whole transcript).
// ---------------------------------------------------------------------------
const JUNK_EXACT = new Set(["YOU", "THANK YOU", "THANK YOU SO MUCH", "THANKS", "THE", "AIR FORCE ONE", "THANKS FOR WATCHING",
  "THANK YOU FOR WATCHING", "THE END", "AIRPLANE SOUND", "BANG", "BEEP", "BEEPING", "BEEP BEEP", "PHONE RINGING", "WICHITA ARIZONA",
  "T MOBILE", "MUSIC", "APPLAUSE", "SILENCE", "BLANK AUDIO", "NO AUDIO", "INAUDIBLE", "BYE", "OK", "OKAY", "HMM", "UH", "UM", "SO", "PEACE"]);
const JUNK_ANYWHERE = /\b(SUBTITLES BY|AMARA ORG|THANKS FOR WATCHING|PLEASE SUBSCRIBE|LIKE AND SUBSCRIBE|TRANSCRIBED BY|CAPTIONS BY)\b/;
// Status words (on scene, en route, clear, available) are NOT here: "Med 1 on scene" and "units clear" matter.
const ACK_WORDS = new Set(["COPY", "COPIED", "GO", "AHEAD", "THANK", "THANKS", "YOU", "OKAY", "OK", "YES", "YEAH", "YEP", "SIR", "MAAM",
  "NEGATIVE", "AFFIRMATIVE", "WERE", "WE", "ARE", "THATS", "THAT", "RECEIVED", "10", "4", "104",
  "CONTROL", "DISPATCH", "BASE", "COUNTY", "UNIT", "UNITS", "MED", "MEDIC", "STATION", "SQUAD", "ENGINE", "RESCUE", "TRUCK", "TANKER",
  "ADAM", "BOY", "CHARLES", "DAVID", "EDWARD", "FRANK", "GEORGE", "HENRY", "IDA", "JOHN", "KING", "LINCOLN", "MARY", "NORA", "OCEAN", "PAUL",
  "QUEEN", "ROBERT", "SAM", "TOM", "UNION", "VICTOR", "WILLIAM", "XRAY", "YOUNG", "ZEBRA", "ALPHA", "BRAVO", "DELTA", "ECHO", "FOXTROT",
  "GOLF", "HOTEL", "INDIA", "JULIET", "KILO", "LIMA", "MIKE", "NOVEMBER", "OSCAR", "PAPA", "QUEBEC", "ROMEO", "SIERRA", "TANGO", "UNIFORM",
  "WHISKEY", "YANKEE", "ZULU", "TIMES", "AND", "THE", "A", "I", "IM", "ILL", "BE", "TO", "AT", "OF", "IS", "IT"]);
let junkExtra = null;
function junkReason(text, env) {
  const raw = String(text || "").toUpperCase();
  const norm = raw.replace(/[^A-Z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
  if (!norm) return "empty";
  if (/^TONES? DETECTED\b.*NO VOICE/.test(norm)) return "tone placeholder";
  if (JUNK_EXACT.has(norm)) return "known hallucination";
  if (junkExtra && junkExtra.has(norm)) return "known hallucination";
  if (JUNK_ANYWHERE.test(norm)) return "known hallucination";
  const words = norm.split(" ");
  // Repetition loops: "QUICK QUICK QUICK ...", "GO AHEAD GO AHEAD GO AHEAD ...".
  if (words.length >= 8) {
    const counts = new Map();
    for (const w of words) counts.set(w, (counts.get(w) || 0) + 1);
    const top = Math.max(...counts.values());
    if (top / words.length >= 0.5) return "repeated words";
    if (words.length >= 20 && counts.size / words.length < 0.2) return "repeated words";
    let run = 1;
    for (let i = 1; i < words.length; i++) { run = words[i] === words[i - 1] ? run + 1 : 1; if (run >= 6) return "repeated words"; }
  }
  if (/(.)\1{9,}/.test(norm.replace(/ /g, ""))) return "repeated characters";
  // Nothing but acknowledgments, callsign words, phonetics and numbers.
  if (words.length <= 12 && words.every((w) => ACK_WORDS.has(w) || /^\d+$/.test(w))) return "acknowledgment only";
  return "";
}
let junkSrc = null;
function loadJunkPhrases(env) {
  if (!env) return;
  const src = String(env.JUNK_PHRASES || "");
  if (junkExtra && junkSrc === src) return; // reloaded when the setting changes (settings panel)
  junkSrc = src;
  junkExtra = new Set(String(env.JUNK_PHRASES || "").split(",").map((x) => x.toUpperCase().replace(/[^A-Z0-9 ]+/g, " ").replace(/\s+/g, " ").trim()).filter(Boolean));
}

// ---------------------------------------------------------------------------
// POSTS IN D1 + FACEBOOK (on whenever a D1 database is bound): the bot creates and updates
// drafts through the Scribe connector, the owner reviews them on /review, and the Worker publishes
// straight to the Facebook Page (FB_PAGE_ID, FB_PAGE_TOKEN). Every change is versioned:
// an update based on an old version is refused, so an owner edit is never overwritten.
// ---------------------------------------------------------------------------
let postsSchemaReady = null;
// The review page and the post tools are always on when a D1 database is bound.
function reviewOn(env) { return !!dbOf(env); }
function postToolsOn(env) { return !!dbOf(env); }
async function postsDb(env) {
  const db = await store(env);
  if (!db) return null;
  if (!postsSchemaReady) {
    postsSchemaReady = db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS posts (id INTEGER PRIMARY KEY AUTOINCREMENT, incident_id INTEGER,
        state TEXT NOT NULL, text TEXT NOT NULL, image TEXT, auto_post_at INTEGER, fb_id TEXT, fb_url TEXT,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, published_at INTEGER, version INTEGER NOT NULL DEFAULT 1,
        last_by TEXT NOT NULL DEFAULT 'bot', owner_edited INTEGER NOT NULL DEFAULT 0, error TEXT, note TEXT, published_by TEXT)`),
      db.prepare("CREATE INDEX IF NOT EXISTS posts_state ON posts(state, updated_at)"),
      db.prepare(`CREATE TABLE IF NOT EXISTS post_versions (id INTEGER PRIMARY KEY AUTOINCREMENT, post_id INTEGER NOT NULL,
        version INTEGER NOT NULL, at INTEGER NOT NULL, by TEXT NOT NULL, text TEXT NOT NULL, note TEXT)`),
      db.prepare("CREATE INDEX IF NOT EXISTS post_versions_post ON post_versions(post_id, version)"),
      // One row per Facebook Page a post went to (several Pages: FB_PAGES). The post's own fb_id is its first Page's
      // copy; text is what the Worker last wrote there, to spot edits made on Facebook to that copy.
      db.prepare(`CREATE TABLE IF NOT EXISTS post_pages (post_id INTEGER NOT NULL, page TEXT NOT NULL, fb_id TEXT, fb_url TEXT,
        text TEXT, published_at INTEGER, updated_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, error TEXT, PRIMARY KEY (post_id, page))`),
      // A share on the main Page of the copy on another Page (review page button); text is what the Worker wrote there.
      db.prepare("CREATE TABLE IF NOT EXISTS post_shares (post_id INTEGER PRIMARY KEY, page TEXT NOT NULL, fb_id TEXT, fb_url TEXT, text TEXT, updated_at INTEGER NOT NULL, error TEXT)"),
      // NWS alert posts (WX_POST): which alert messages each post follows. The bot never sees these posts.
      db.prepare(`CREATE TABLE IF NOT EXISTS wx_posts (post_id INTEGER PRIMARY KEY, ids TEXT NOT NULL, event TEXT NOT NULL, counties TEXT NOT NULL,
        ends INTEGER, closed INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`),
      // Facebook posts made as a feed post with an attached photo (FB_PHOTO_MODE=attach): their photo can be swapped.
      db.prepare("CREATE TABLE IF NOT EXISTS fb_photo_posts (fb_id TEXT PRIMARY KEY, page TEXT, media_id TEXT, updated_at INTEGER NOT NULL)"),
      db.prepare(`CREATE TABLE IF NOT EXISTS corrections (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL,
        heard TEXT NOT NULL, means TEXT NOT NULL, scope TEXT, note TEXT, active INTEGER NOT NULL DEFAULT 1)`),
    ]).then(async () => {
      // Columns added after post_shares first shipped (2026-12-24).
      for (const c of ["auto INTEGER NOT NULL DEFAULT 0", "created_at INTEGER NOT NULL DEFAULT 0"])
        await db.prepare(`ALTER TABLE post_shares ADD COLUMN ${c}`).run().catch((e) => { if (!/duplicate column/i.test(String(e))) throw e; });
    }).catch((e) => { postsSchemaReady = null; throw e; });
  }
  await postsSchemaReady;
  return db;
}

function postOut(r) {
  if (!r) return null;
  return {
    id: r.id, state: r.state, version: r.version, text: r.text, image: safeParse(r.image || "null"),
    incident_id: r.incident_id, auto_post_at: r.auto_post_at ? localTime(r.auto_post_at) : null,
    created: localTime(r.created_at), updated: localTime(r.updated_at), last_by: r.last_by,
    owner_edited: !!r.owner_edited, published: r.published_at ? localTime(r.published_at) : null,
    published_by: r.published_by || null, // owner = the page owner pressed Publish; worker = auto-post
    fb_url: r.fb_url || null, error: r.error || null,
  };
}
// HOUSE STYLE (mechanical, not left to the prompt): tidies bot-written post text before it is saved.
// "6:21PM" -> "6:21 PM", " & " -> " and ", "US-60" -> "US 60", "Madison St" -> "Madison Street",
// "800 block N Carol Malone" -> "800 block of North Carol Malone", doubled spaces. Lines already in
// `keep` (the post's current text, which may hold the owner's own edits) stay exactly as they are,
// and the footer (links) is never touched.
const TIDY_SUFFIX = { St: "Street", Ave: "Avenue", Blvd: "Boulevard", Rd: "Road", Dr: "Drive", Ln: "Lane", Hwy: "Highway", Pkwy: "Parkway", Ct: "Court", Cir: "Circle" };
const TIDY_DIR = { N: "North", S: "South", E: "East", W: "West" };
function tidyLine(line) {
  if (/https?:\/\/|➜|www\.|\.network\b/.test(line)) return line;
  let s = line;
  s = s.replace(/\b(\d{1,2}:\d{2}) ?([ap]m|[AP]M)\b/g, (m, t, ap) => `${t} ${ap.toUpperCase()}`);
  s = s.replace(/ & /g, " and ");
  s = s.replace(/\b(US|KY|WV|OH|VA)-(\d)/g, "$1 $2");
  s = s.replace(/\b(\d+(?:-\d+)?|block(?: of)?) ([NSEW])\.? (?=[A-Z][a-z])/g, (m, a, d) => `${a} ${TIDY_DIR[d]} `);
  s = s.replace(/\b(\d+(?:-\d+)?) block (?!of\b)/g, "$1 block of ");
  s = s.replace(/\b([A-Z][A-Za-z']*|\d+(?:st|nd|rd|th)) (St|Ave|Blvd|Rd|Dr|Ln|Hwy|Pkwy|Ct|Cir)(\.?)(?=$| ·|,|\)| and | near | at |\. [A-Z])/g,
    (m, w, ab, dot, off, all) => `${w} ${TIDY_SUFFIX[ab]}${dot && off + m.length === all.length ? "." : ""}`);
  s = s.replace(/ {2,}/g, " ").replace(/ +([,.;:])(?=\s|$)/g, "$1");
  return s;
}
function tidyPostText(text, keep) {
  const old = new Set(String(keep || "").split("\n"));
  return String(text).split("\n").map((l) => (old.has(l) ? l : tidyLine(l))).join("\n");
}
function cleanImage(img) {
  if (!img || typeof img !== "object") return null;
  const out = {};
  for (const k of ["e", "l1", "l2", "l3", "mode", "q", "lat", "lon", "z", "cam", "camn", "camc", "camt", "camf", "camo"]) {
    if (img[k] != null && String(img[k]).trim() !== "") out[k] = String(img[k]).slice(0, 200);
  }
  // STORM MAP: many points in place of one. Without a usable point it is an ordinary image (county map).
  const pts = cleanPoints(img.pts);
  if (pts) { out.pts = pts; out.mode = "pins"; for (const k of ["q", "lat", "lon"]) delete out[k]; }
  else if (out.mode === "pins") out.mode = "county";
  return out.l1 || out.q || out.lat || out.pts ? out : null;
}
// "<lat>,<lon>;<lat>,<lon>~;...": the calls of a storm roundup (~ = an area). Three decimals (about 100 yards) are all a
// county-wide map can show, and no home's exact spot is stored. At most 120, the same as the image Worker draws.
// "Green Valley, Mercer County, WV~" is a community by name: locatePoints looks it up before the image is saved.
const POINT_NAME = /^([A-Za-z][^,;~]{1,60}),\s*([A-Za-z][^,;~]{1,40}) County,\s*([A-Z]{2})\s*~$/;
function cleanPoints(v) {
  const out = new Set();
  for (const raw of String(v || "").slice(0, 9000).split(";")) {
    if (POINT_NAME.test(raw.trim())) { out.add(raw.trim().replace(/\s+/g, " ")); if (out.size >= 120) break; continue; }
    const m = raw.trim().match(/^(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*(~?)$/);
    if (!m || Math.abs(+m[1]) > 85 || Math.abs(+m[2]) > 180 || (!+m[1] && !+m[2])) continue;
    out.add(`${(+m[1]).toFixed(3)},${(+m[2]).toFixed(3)}${m[3]}`);
    if (out.size >= 120) break;
  }
  return [...out].join(";");
}
// The communities named in a storm map's points, looked up in their own county (at most 10; one not found is left out
// and named in the note). With none left the image falls back to the county map (cleanImage).
async function locatePoints(env, img) {
  const missed = [];
  let left = 10;
  const pts = await Promise.all(img.pts.split(";").map(async (x) => {
    const m = x.match(POINT_NAME);
    if (!m) return x;
    if (left-- > 0) {
      try {
        const u = new URL(String(env.IMAGE_BASE));
        u.pathname = u.pathname.replace(/[^/]*$/, "locate");
        u.search = "";
        u.searchParams.set("q", `${m[1]}, ${m[2]} County, ${m[3]}`);
        u.searchParams.set("l3", `${m[2]} Co, ${m[3]}`);
        u.searchParams.set("mode", "town");
        u.searchParams.set("sig", await imageSig(env.IMAGE_KEY, u.searchParams));
        const r = await imageFetch(env, u, 20000);
        const d = r.ok ? safeParse(await r.text()) : null;
        if (d && d.found && Number.isFinite(+d.lat) && Number.isFinite(+d.lon)) return `${d.lat},${d.lon}~`;
      } catch (e) { console.warn("storm map point", String(e)); }
    }
    missed.push(m[1]);
    return null;
  }));
  const found = cleanPoints(pts.filter(Boolean).join(";"));
  const lost = missed.length ? `not found, left off the map: ${missed.join(", ")}` : null;
  if (found) return { img: { ...img, pts: found }, note: [pointsNote(found), lost].filter(Boolean).join("; ") };
  const out = { ...img, mode: "county" };
  delete out.pts;
  return { img: out, note: `storm map: no points, so the image shows the county or area on line 3; ${lost}` };
}
// What the scribe hears back about a storm map: how many marks, and any point far from the rest (a wrong digit or a
// same-named road elsewhere would zoom the whole map out).
function pointsNote(pts) {
  const list = pts.split(";").map((x) => ({ x, lat: parseFloat(x), lon: parseFloat(x.split(",")[1]) }));
  const mid = (k) => list.map((p) => p[k]).sort((a, b) => a - b)[Math.floor(list.length / 2)];
  const far = list.filter((p) => metersBetween(mid("lat"), mid("lon"), p.lat, p.lon) > 80000).map((p) => p.x);
  return `storm map: ${list.length} point${list.length === 1 ? "" : "s"} marked${far.length ? `. WARNING: ${far.join(" and ")} is more than 50 miles from the others: check it, and send pts again without it if it is wrong` : ""}`;
}
// Map images are on when the image Worker is set up (IMAGE_BASE and IMAGE_KEY).
function imagesOn(env) { return !!(env.IMAGE_BASE && env.IMAGE_KEY); }
// IMAGE_MAP=none: publish text only. The map point lookup and the auto-post map requirement (imagesOn) are unchanged.
function imagesAttached(env) { return String(env.IMAGE_MAP || "").trim().toLowerCase() !== "none"; }
// SAFETY NET for map images: the scribe is told to send an image with every incident post, but when it leaves
// it out (or sends only some of the lines), the Worker fills what is missing from the post's header line
// ("<emoji> <Label> · <location> · <town>, <County> County, <ST> · <date>"), so an image is always attempted
// and its lines are never blank. A storm roundup in one county gets that county's map; official public alerts and other
// weather posts get none (RULES.md MAP IMAGE).
const IMG_NO_FILL = /\b(storm|weather|amber alert|silver alert|blue alert|endangered|roundup)\b/i;
function imageFromHeader(text) {
  const header = String(text || "").split("\n")[0].trim();
  const parts = header.split(" · ").map((x) => x.trim()).filter(Boolean);
  if (parts.length < 3) return null;
  const m = parts[0].match(/^(\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic})*)\s*(.+)$/u);
  if (!m) return null;
  const [, e, label] = m;
  const storm = /^(Storm Damage|Flooding|Winter Weather) Calls$/i.exec(label);
  if (storm) {
    const cm = /^([^,]+?) County, ([A-Z]{2})$/.exec(parts[parts.length - 2]);
    return cm ? { e, l1: storm[1].toUpperCase(), l2: "Multiple locations", l3: `${cm[1]} Co, ${cm[2]}`, mode: "county", q: `${cm[1]} County, ${cm[2]}` } : null;
  }
  if (IMG_NO_FILL.test(label)) return null;
  const place = parts[parts.length - 2];
  const pm = place.match(/^(?:(.+?), )?([^,]+?) County, ([A-Z]{2})$/);
  if (!pm) return null;
  const [, town, county, st] = pm;
  const loc = parts.slice(1, -2).join(" · ").replace(/\s*\([^)]*\)/g, "").trim();
  // Line 1 is the broad label; "with Injuries", "No Injuries", "Possible Entrapment" after it go to line 2.
  const lm = label.match(/^(.+?)(?:,\s*|\s+with\s+)(.+)$/i);
  const l1 = (lm ? lm[1] : label).toUpperCase().slice(0, 40);
  let l2 = lm ? lm[2].replace(/^injuries$/i, "Injuries reported") : "";
  l2 = l2 ? l2.charAt(0).toUpperCase() + l2.slice(1).toLowerCase() : "";
  const l3 = [town ? town.replace(/ Township$/, " Twp") : null, `${county} Co`, st].filter(Boolean).join(", ");
  const qTown = town && !/ Township$/.test(town) ? `${town}, ${st}` : `${county} County, ${st}`;
  let mode = town && !/ Township$/.test(town) ? "town" : "county", q = town && !/ Township$/.test(town) ? `${town}, ${county} County, ${st}` : `${county} County, ${st}`;
  let short = "";
  if (loc && !/\b(MM|mile marker|exit)\s*\d/i.test(loc) && !/location not given/i.test(loc)) {
    const blk = loc.match(/^(\d+)(?:-(\d+))? block of (.+)$/i);
    const biz = loc.match(/^([^,]+), (\d+[A-Za-z]? .+)$/);
    const cross = loc.match(/^(.+?) (?:and|&|at) (.+)$/i);
    if (blk) { mode = "block"; q = `${blk[1] === "0" && blk[2] ? blk[2] : blk[1]} ${blk[3]}, ${qTown}`; short = blk[3]; }
    else if (biz) { mode = "pin"; q = `${biz[2]}, ${qTown}`; short = biz[2].replace(/^\d+[A-Za-z]? /, ""); }
    else if (/^\d+[A-Za-z]? /.test(loc)) { mode = "pin"; q = `${loc}, ${qTown}`; short = loc.replace(/^\d+[A-Za-z]? /, ""); }
    else if (cross && !/\bnear\b/i.test(cross[1])) { mode = "pin"; q = `${cross[1]} and ${cross[2].split(",")[0]}, ${qTown}`; short = `${cross[1]} and ${cross[2].split(",")[0]}`; }
    else { const road = loc.split(/,| near | north of | south of | east of | west of /i)[0].trim(); mode = "road"; q = `${road}, ${qTown}`; short = road; }
  } else if (loc) short = loc.replace(/^(I-\d+)\s+(east|west|north|south)bound/i, (x, r, d) => `${r} ${d[0].toUpperCase()}B`).replace(/mile marker/i, "MM");
  if (!l2 && short) l2 = short.length <= 32 ? short : short.slice(0, 32).replace(/\s+\S*$/, "");
  const out = { e, l1, l3, mode, q };
  if (l2) out.l2 = l2;
  return out;
}
// Fill the lines and place an image is missing from the header; what the scribe sent always wins.
function fillImage(env, img, text) {
  if (!imagesOn(env)) return { img, filled: false };
  const d = imageFromHeader(text);
  if (!d) return { img, filled: false };
  if (!img) return { img: d, filled: true };
  const out = { ...img };
  let filled = false;
  for (const k of ["e", "l1", "l2", "l3"]) if (!out[k] && d[k]) { out[k] = d[k]; filled = true; }
  if (!out.q && !out.pts && !(out.lat && out.lon)) { out.q = d.q; if (!out.mode) out.mode = d.mode; filled = true; }
  if (!out.mode) { out.mode = d.mode; filled = true; }
  return { img: out, filled };
}
// SAFETY: with map images set up, an auto-post goes out only with a map point (lat/lon saved by the map check).
// Without one it is still scheduled, so the scribe or the owner can fix the image, but when it comes due the
// Worker turns it into a draft. A requirement, not a setting (owner's rule, 2026-11-30).
function mapHold(env, imageJson) {
  if (!imagesOn(env)) return null;
  const img = typeof imageJson === "string" ? safeParse(imageJson || "null") : imageJson;
  if (!img) return "no map image";
  if (!(img.lat && img.lon) && !(img.mode === "pins" && img.pts)) return "map point not found";
  return null;
}
// Image URLs are SIGNED (sig = HMAC-SHA256 of the parameters with IMAGE_KEY), so the key itself never leaves
// the Worker: Facebook and Publer only ever see a URL that draws that one image.
async function imageUrl(env, img) {
  if (!img || !env.IMAGE_KEY) return null;
  if (!env.IMAGE_BASE) return null;
  const u = new URL(String(env.IMAGE_BASE));
  const cam = cameraShown(env, img);
  for (const [k, v] of Object.entries(img)) if (!["cam", "camn", "camc", "camt", "camf", "camo"].includes(k)) u.searchParams.set(k, v);
  if (cam) {
    // A grabbed frame (camf) is sent in the request body by renderImage, not fetched by the image Worker.
    if (img.camf) u.searchParams.set("camf", "1"); else u.searchParams.set("cam", img.cam);
    u.searchParams.set("camc", img.camc || "DOT");
    // The camera's own place for the picture's note, without its site code ("US-52 at Burlington-Macedonia Rd").
    const where = String(img.camn || "").replace(/,\s*[^,]*\d[^,]*$/, "").trim().slice(0, 50);
    if (where) u.searchParams.set("camn", where);
  }
  if (String(env.IMAGE_MAP || "").trim().toLowerCase() === "off") u.searchParams.set("map", "off");
  if (String(env.IMAGE_SHAPE || "").trim().toLowerCase() === "tall") u.searchParams.set("shape", "tall");
  u.searchParams.set("sig", await imageSig(env.IMAGE_KEY, u.searchParams));
  return u.toString();
}
// Format slips in a post's header line that the rules forbid, found the same way every time so the scribe fixes
// them in the same run (post_create / post_update answer with "checks"). Advice only: nothing is blocked.
function headerChecks(text) {
  const first = String(text || "").split("\n")[0];
  const parts = first.split(" · ").map((x) => x.trim());
  if (parts.length < 3) return [];
  const place = parts[parts.length - 2];
  const loc = parts.length >= 4 ? parts.slice(1, -2).join(" · ") : "";
  const st = (/,\s*([A-Z]{2})$/.exec(place) || [])[1] || "";
  const out = [];
  if (/^[^,]+ (County|Parish|Borough), [A-Z]{2}$/.test(place) && !/^Multiple locations$/i.test(loc))
    out.push("place has no town (only the county): try PLACE RULES 1, 2, 2b and 3, and the map's answer, before settling for the county");
  if (/\bState Route \d/i.test(loc) && st && st !== "OH")
    out.push(`"State Route" is Ohio's form; in ${st} write the route as "${st} <number>" (ROAD CHECK 4)`);
  // "&", "US-60", "Rd" and a block without "of" are fixed by tidyLine before this runs; these are the slips it cannot fix.
  for (const m of loc.matchAll(/\b(\d+) block of\b/g)) if (Number(m[1]) % 100 !== 0) out.push(`"${m[1]} block": a block number always ends in 00 (LOCATION 3)`);
  return out;
}
// Readability slips in the body that the rules forbid (RULES.md WORDING), found the same way every time so the scribe
// fixes them in the same run, like headerChecks. Header, footer and UPDATE time prefixes are skipped. Advice only.
const WORDING_SLIPS = [
  [/\bdispatch (?:first |later )?(?:said|advised|relayed|reported)\b/i, 'narrates the radio: write the fact, or "the caller reported..." (BANNED PHRASES)'],
  [/\b(?:was|were) reported\b/i, 'passive "was reported": name who said it ("The caller reported...", "Crews report...") or state what crews confirm (STATE WHAT CREWS CONFIRM)'],
  [/\b(?:with|of|reported|possible|possibly|any) injur(?:y|ies)\b|\b(?:injured|(?:is|are|was|were|be|been) hurt)\b/i, 'bare "injuries": say what is hurt ("One female is complaining of a neck injury.") or "one female with unknown injuries" (INJURIES IN PLAIN WORDS)', /\b(?:no one|nobody|not|no|none)\b[^,.;]{0,20}\b(?:hurt|injur)/i],
  [/\b(?:has|have|had) unknown injuries\b/i, 'write "<person> with unknown injuries" ("...involving one female with unknown injuries") (INJURIES IN PLAIN WORDS)'],
  [/\b(?:were dispatched|was dispatched|were paged|was paged)\b/i, 'write "is responding" or "has been paged" (Updates 5)'],
  [/\b(?:vehicle versus|non-injury)\b/i, 'radio wording: "a crash involving a pedestrian", "a crash with no injuries" (LIMITED JARGON)'],
  [/\b(?:nothing showing|ground contact|radio traffic)\b/i, 'radio jargon: say it the way a neighbor would (LIMITED JARGON)'],
  [/\bcan cancel\b/i, 'filler: units told they can cancel never goes in a post (Updates 1)'],
  [/\b(?:now|again|also|further) (?:reports?|reported|says|said|advises|advised)\b|\b(?:than )?first reported\b|\bthe unit\b/i, 'reports a change in reports: state what is true now ("Crews on scene report the fire is not under control."), rewrite the older line instead of "now", and "crews on scene" instead of "the unit" (STATE THE FACT, NOT THE CHANGE IN REPORTS)'],
  [/\binjuries (?:were|are) unknown\b/i, '"Injuries were unknown": leave it out; say injuries only when someone reports them or reports none'],
  [/\baccording to the caller\b/i, 'start with the source: "The caller reported..."'],  [/\b(?:being|been|be|get|gets|got) (?:gotten|got)\b/i, 'radio words copied as is ("everyone is being gotten out"): say it plainly, "everyone is getting out of the home" or, once crews say so, "everyone is out of the residence" (RADIO WORDS INTO PLAIN ENGLISH)'],
];
// The summary is what callers and dispatch said before anyone arrived; crediting crews there is nearly always dispatch
// traffic taken for a size-up (Flatwoods KY 503 crash, post 2177), or a size-up that belongs in an UPDATE line.
const CREW_FINDING = /\b(?:crews?|firefighters|deputies|officers|troopers|medics|(?:first |the )?units?)(?: (?:on|at the) scene)? (?:reports?|reported|say|says|said|advises?|advised|confirms?|confirmed|found)\b/i;
function wordingChecks(text) {
  const lines = String(text || "").split("\n").slice(1);
  const end = lines.findIndex((l) => /^Information is (?:\w+ )?from\b/.test(l.trim()));
  const out = [];
  for (const raw of end >= 0 ? lines.slice(0, end) : lines) {
    const summary = !/^\s*UPDATE \d{1,2}:\d{2}/i.test(raw);
    const line = raw.trim().replace(/^UPDATE \d{1,2}:\d{2}\s*[AP]M:\s*/i, "");
    for (const s of line.split(/(?<=[.!?])\s+/)) {
      if (!s) continue;
      const q = `"${s.slice(0, 70)}${s.length > 70 ? "..." : ""}"`;
      if (/^(A|An)\s/.test(s)) out.push(`${q}: starts with "${s.split(/\s+/)[0]}"; start with who or what is acting ("The caller reported...", "Crews requested...", "One female..."), or fold it into the sentence before (NO SENTENCE STARTS WITH "A" OR "AN")`);
      if (/^(?:The )?first (?:engine|unit|truck|crew) (?:is|has arrived) on scene\.$/i.test(s)) out.push(`${q}: an arrival alone is not news; wait for the size-up (Updates 1)`);
      if (summary && CREW_FINDING.test(s)) out.push(`${q}: credits crews in the summary; dispatch and callers are "The caller reported...", and what a unit on scene found is its own UPDATE line at its own time ("CREWS REPORT" NEEDS A CREW THAT IS THERE)`);
      for (const [re, why, unless] of WORDING_SLIPS) if (re.test(s) && !(unless && unless.test(s))) out.push(`${q}: ${why}`);
    }
  }
  return out;
}
// A "Possible Structure Fire" whose own body says crews found fire burning in the building is really a working
// fire (writing.md FIRE LABELS, Boyd KY 5 fire, post 1751): flag it so the scribe relabels in the same run. Advice only.
const WORKING_FIRE_WORDS = /\bfire (?:in|inside|into|through) the (?:attic|walls?|ceiling|roof|floors?|basement|crawl ?space|eaves?|rafters|bedroom|kitchen|living room|second floor|upstairs)\b|\bmain body of (?:the )?fire\b|\b(?:fire|flames) showing\b|\bfully (?:engulfed|involved)\b|\bfire (?:has )?(?:extended|spread) (?:to|into)\b|\bburnt (?:timbers|rafters)\b|\b(?:the )?fire (?:is|was|has been) (?:under control|knocked down)\b/i;
function labelChecks(text) {
  const lines = String(text || "").split("\n");
  if (!/\bPossible Structure Fire\b/.test(lines[0] || "")) return [];
  const end = lines.findIndex((l) => /^Information is (?:\w+ )?from\b/.test(l.trim()));
  const body = (end >= 0 ? lines.slice(1, end) : lines.slice(1)).join(" ");
  const m = WORKING_FIRE_WORDS.exec(body);
  return m ? [`label is "Possible Structure Fire" but the post says "${m[0]}": if crews found fire burning in the building itself (attic, walls, floor, roof, a room), relabel it "Working Structure Fire" now, published posts too; a fire contained to an appliance, stovepipe or chimney flue keeps the label (FIRE LABELS)`] : [];
}
// TRAPPED OR STILL INSIDE (writing.md Updates 7): the first post may carry entrapment from the dispatch; after that only
// a rescue confirmed by crews is written. Flags UPDATE lines that say someone is trapped or not out, a rescue told only
// by callers, and a "with Entrapment" label with no rescue in the post. Advice only.
const TRAPPED_WHO = "(?:person|people|persons?|residents?|homeowner|occupants?|drivers?|passengers?|patients?|victims?|(?:fe)?males?|adults?|juveniles?|child|children|someone|somebody|anyone|one|two|three|four)";
const TRAPPED_WORDS = new RegExp([
  "\\b(?:trapped|entrapped|entrapment|extricat\\w*|unaccounted for)\\b",
  `\\b${TRAPPED_WHO}\\b[^.;]{0,40}\\b(?:pinned|(?:still|remains?) (?:inside|in the|under)|not (?:yet )?(?:been )?(?:out|freed|rescued)|(?:unable to|cannot|can't) get out)\\b`,
  `\\b(?:working|trying|attempting) to (?:free|rescue|reach|remove)\\b[^.;]{0,20}\\b${TRAPPED_WHO}\\b`,
].join("|"), "i");
const NOT_TRAPPED = /\b(?:no one|nobody|not|no|none|neither|never)\b[^,.;]{0,25}\b(?:trapped|entrapped|entrapment|pinned|inside|unaccounted for)\b/i;
const RESCUED = /(?<!\b(?:not|to|be|being)(?: yet)?(?: been)? )\b(?:freed|rescued|extricated|brought out|pulled out|pulled from|removed from the (?:vehicle|car|truck|home|house|residence|building|wreckage))\b/i;
function entrapmentChecks(text) {
  const lines = String(text || "").split("\n");
  const end = lines.findIndex((l) => /^Information is (?:\w+ )?from\b/.test(l.trim()));
  const updates = (end >= 0 ? lines.slice(1, end) : lines.slice(1)).map((l) => l.trim()).filter((l) => /^UPDATE \d{1,2}:\d{2}/i.test(l));
  const out = [];
  let rescue = false;
  for (const s of updates.flatMap((l) => l.replace(/^UPDATE \d{1,2}:\d{2}\s*[AP]M:\s*/i, "").split(/(?<=[.!?])\s+/))) {
    const q = `"${s.slice(0, 70)}${s.length > 70 ? "..." : ""}"`;
    if (RESCUED.test(s)) {
      if (/\bcallers?\b/i.test(s)) out.push(`${q}: a rescue is written only when crews confirm it, not callers (TRAPPED OR STILL INSIDE, Updates 7)`);
      else rescue = true;
    } else if (TRAPPED_WORDS.test(s) && !NOT_TRAPPED.test(s)) out.push(`${q}: an update never says someone is trapped or still inside unless crews confirm the rescue; take it out now, published posts too (TRAPPED OR STILL INSIDE, Updates 7)`);
  }
  if (/\bwith Entrapment\b/i.test(lines[0] || "") && !rescue) out.push('label says "with Entrapment" but no update has crews confirming a rescue: use "Vehicle Crash, Possible Entrapment", unless the owner set the label (CRASH LABELS)');
  return out;
}
// STORM MAP KEPT UP: calls were added to a roundup and its map was not sent again. Advice only.
function stormMapChecks(env, oldText, newText) {
  if (!imagesOn(env) || !imagesAttached(env) || !/ · Multiple locations · /i.test(String(newText).split("\n")[0])) return [];
  const old = new Set(String(oldText).split("\n"));
  const bullets = (t) => String(t).split("\n").filter((l) => /^\s*•/.test(l));
  const n = bullets(newText).length - bullets(oldText).length;
  if (n <= 0) return [];
  const added = bullets(newText).filter((l) => !old.has(l)).slice(-n).map((l) => l.replace(/^\s*•\s*/, "").split(":")[0].slice(0, 60));
  return [`the storm map was not redrawn for the new call${n > 1 ? "s" : ""} (${added.join("; ")}): if ${n > 1 ? "any has" : "it has"} a point, send post_update again now with the same text and image pts for EVERY call in the post, also ones earlier runs left off (weather.md, IMAGE)`];
}
// A post whose map point is already coordinates (a mile marker, an intersection, a point along a road) is not
// searched, so the map never named a town for it: ask the image Worker what is at that point instead. Returns a
// note for the scribe (PLACE RULES 2b), or null when the lookup is not available.
// CITY LIMITS, NOT THE MAILING TOWN (2027-01-01, post 2641: a New Boston OH address is mailed as Portsmouth, and the post
// said Portsmouth): the point is inside another city or village than the town on line 3. "" when they agree.
const townName = (t) => String(t || "").toLowerCase().replace(/\b(?:city|village|town) of\b/g, "").replace(/\bsaint\b/g, "st").replace(/[^a-z]/g, "");
function wrongTown(img, city) {
  const m = /^\s*([^,]+?)\s*,\s*[^,]+?\s+(?:Co|County|Parish|Borough)\.?\s*,/.exec(String((img && img.l3) || ""));
  if (!city || !m || !["pin", "block", "mile"].includes(img.mode) || townName(m[1]) === townName(city)) return "";
  return ` WRONG TOWN? The point is inside the city limits of ${city}, not ${m[1]} (a mailing address can name the next town): write ${city} in the header's place and on line 3 with post_update, and check the department. Keep ${m[1]} only if it is a neighborhood of ${city}.`;
}
async function pointTown(env, img) {
  try {
    const u = new URL(String(env.IMAGE_BASE));
    u.pathname = u.pathname.replace(/[^/]*$/, "locate");
    u.search = "";
    u.searchParams.set("lat", String(img.lat));
    u.searchParams.set("lon", String(img.lon));
    if (img.l3) u.searchParams.set("l3", img.l3);
    u.searchParams.set("sig", await imageSig(env.IMAGE_KEY, u.searchParams));
    const r = await imageFetch(env, u, 20000);
    const d = r.ok ? safeParse(await r.text()) : null;
    if (!d || !d.reverse) return null;
    const bits = [];
    if (d.incorporated) bits.push(`inside the city or village of ${d.incorporated}`);
    if (d.community && d.community !== d.incorporated) bits.push(`community on the map: ${d.community}`);
    if (d.township) bits.push(`${d.township}${d.incorporated ? "" : " (not inside a city or village)"}`);
    if (!bits.length) return null;
    const county = d.county ? ` in ${d.county}${d.st ? ", " + d.st : ""}` : "";
    const wrong = d.in_county === false ? ` WARNING: the point is in ${d.county}, not the county on line 3: check the coordinates.` : "";
    return `map point given as coordinates${county}: ${bits.join("; ")}. Use it when the post's place has no town (PLACE RULES 2b).${wrong}${wrongTown(img, d.incorporated)}`;
  } catch { return null; }
}
// Find the map point once, when a post is drafted or its image changes: the image Worker's /locate searches
// inside the incident's county. A point it finds is saved with the post (lat/lon; q stays for reference), so
// the image is drawn from fixed coordinates later (fast and the same every time, also when Facebook fetches it)
// and the review page shows it. Returns { img, note }: note tells the scribe where the map landed, or that the
// place was not found and how to fix it. Not set up, an old image Worker or a failed call: img as it was.
async function locateMap(env, img) {
  if (!img || !env.IMAGE_BASE || !env.IMAGE_KEY) return { img, note: null };
  if (img.pts) return locatePoints(env, img);
  // Coordinates instead of a search (mile marker, intersection, point along a road): only what is at the point.
  // A post the map already found from its q got its town then, so later edits don't look it up again.
  if (img.lat && img.lon) return { img, note: img.q ? null : await pointTown(env, img) };
  if (!img.q) return { img, note: null };
  try {
    const u = new URL(String(env.IMAGE_BASE));
    u.pathname = u.pathname.replace(/[^/]*$/, "locate");
    u.search = "";
    for (const k of ["q", "l3", "mode"]) if (img[k]) u.searchParams.set(k, img[k]);
    u.searchParams.set("sig", await imageSig(env.IMAGE_KEY, u.searchParams));
    const r = await imageFetch(env, u, 25000);
    const body = await r.text();
    const d = r.ok ? safeParse(body) : null;
    // Say so when the check itself fails (old image Worker without /locate = 404, signature = 403), so the
    // scribe and the run log show it instead of the post silently going out without saved coordinates.
    if (!d || typeof d.found !== "boolean") { console.warn("locate", r.status); return { img, note: `map check unavailable (image Worker ${u.host}${u.pathname} answered ${r.status}: ${body.replace(/\s+/g, " ").slice(0, 60)}${env.IMAGE_WORKER ? "; via binding" : ""}); the map is looked up when it is drawn.` }; }
    const fix = "Fix it with post_update: lat and lon from the road file (ROAD POINTS or INTERSECTIONS), or a q the map can find (the block's first house number and the street with an incorporated town, or the cross streets).";
    const noCounty = d.checked ? "" : ` Line 3 has no county ("<town>, <County> Co, <ST>"), so the result could not be checked.`;
    if (d.neighbor && d.neighbor.county) return { img, note: `map NOT FOUND in ${d.county}, but "${d.neighbor.name}" is in ${d.neighbor.county}, next door. If that is the address the radio gave, fix the post with post_update: ${d.neighbor.county} in the header's place and on line 3, with lat ${(+d.neighbor.lat).toFixed(5)} and lon ${(+d.neighbor.lon).toFixed(5)}.` };
    if (d.found && Number.isFinite(+d.lat) && Number.isFinite(+d.lon)) {
      const out = { ...img, lat: (+d.lat).toFixed(5), lon: (+d.lon).toFixed(5) };
      if (d.mode && d.mode !== img.mode) out.mode = d.mode;
      const how = d.street_only ? ` (street only: "${img.q}" was not matched, so the map shows the road without a pin; ${fix.charAt(0).toLowerCase() + fix.slice(1)})` : "";
      const city = d.exact ? d.incorporated || "" : "", mapTown = city || d.town;
      const town = mapTown && d.county ? `; town on the map: ${mapTown} (use it when the post's place has no town: "${mapTown}, ${d.county.replace(/, ([A-Z]{2})$/, ", $1")}")` : "";
      return { img: out, note: `map: ${d.name || "found"} [${d.source || "map"}]${d.county ? ", in " + d.county : ""}${how}${town}${noCounty}${wrongTown(out, city)}` };
    }
    if (d.area_only) return { img, note: `map NOT FOUND: "${img.q}" has no match in ${d.county || "the county"}; the image shows ${d.name || "the area"} without a marker. ${fix}` };
    return { img, note: `map NOT FOUND: "${img.q}" was not found and the image cannot be drawn.${noCounty} ${fix}` };
  } catch (e) {
    console.warn("locate failed", String(e));
    return { img, note: `map check unavailable (${String(e && e.message ? e.message : e).slice(0, 80)}); the map is looked up when it is drawn.` };
  }
}
// The map point, then the traffic camera next to it (CAMERA_IMAGES). Every post_create / post_update / review save
// and NWS post goes through here, so a corrected location also re-picks (or drops) the camera.
async function locateImage(env, img, text) {
  const r = await locateMap(env, img);
  try { return await addCamera(env, r, text); } catch (e) { console.warn("camera", String(e)); return r; }
}

// TRAFFIC CAMERAS (CAMERA_IMAGES=on). A post whose map point is next to a state DOT traffic camera shows that camera's
// picture in the image instead of the map (text band and logo unchanged), while the incident is fresh.
// Sources: Ohio (OHGO, ODOT's cameras: JPG stills refreshed every few seconds). WV511 is live video only and its
// terms forbid republishing without WVDOT's written permission, so it is not a source.
// THE PICK (owner's request 2026-12-16), all of these:
//  - images on with a map (IMAGE_MAP not off/none), a saved map point, and line 3's state is the source's state (OH);
//  - the point is exact (mode pin), a residential block (block) or a mile marker (mile), or a road map found from a
//    house-number address (q "380 County Road 410": a business beside the road); never another road-only, town or
//    county map, whose point is only somewhere on the road or in the town;
//  - not a death (line 1 or 2 says fatal, deceased, coroner...): the map is used;
//  - the nearest camera within CAMERA_DISTANCE (default 300 m) that is on the same road as the post (a route number
//    like US 52 / SR 7 / I-64 / CR 1, or a road name like Burlington-Macedonia, in the image's q or line 2 or the post
//    header's location, "US 52 westbound near Wendy's"). An exact
//    point (pin) may also take a camera under 100 m away on any road (it is at that corner);
//  - the camera answers with a fresh picture (not older than 30 minutes) when it is picked.
// The camera is saved with the post (cam = its picture URL, camn = its name, camt = when it was picked). The picture
// itself is fetched when the image is drawn, so Facebook gets the view at the moment the post publishes. After
// CAMERA_MAX_AGE_MINUTES (default 180) from the pick the image goes back to the map (a redrawn live photo then shows
// the map, not a cleared road). cam "off" (the bot's post_update or the review page's Camera switch) keeps the map.
// Once a post is live with its camera picture, the bot can't swap that photo (cameraPhotoLocked); the owner can.
// LANDMARK CAMERAS (CAMERA_LANDMARKS, owner's request 2026-12-19: the Ashland-Coal Grove bridges): a post that names
// a landmark (a bridge, an interchange) gets a camera picked BY NAME, whatever the road, map mode or distance rule
// above, when the map point is within LANDMARK_CAM_M of that camera. One entry per line (or "||" between entries):
//   12th Street Bridge; 13th Street Bridge; Simeon Willis => Ashland Bridge
// Words before "=>" (any one, in the post text, header, q or line 2; "St"/"Street" and "Twelfth"/"12th" alike) and the
// camera's name, or part of it, after it. In the camera's own state (OH for ODOT) it is used like any pick; on a post
// from another state (a Kentucky bridge call) it is only OFFERED (camo "1"): the map goes out, and the review page's
// camera picker shows the camera with its frames, so the owner can use it. A third part "=> option" offers it in
// every state; "=> auto" uses it in every state. An offered camera is never drawn (cameraShown) or locked.
const CAM_SKIP = /\b(fatal|fatality|fatalities|deceased|dead|death|died|coroner|doa|body)\b/i;
const CAM_SOURCES = [{ key: "ohgo", st: "OH", credit: "ODOT", hosts: ["itscameras.dot.state.oh.us"] }];
function camerasOn(env) { return String(env.CAMERA_IMAGES || "off").trim().toLowerCase() === "on"; }
// Whether the image Worker is told to draw the saved camera: on, a map image, and still within the max age.
function cameraShown(env, img) {
  if (!img || !img.cam || img.cam === "off" || img.camo || !camerasOn(env)) return false;
  if (["off", "none"].includes(String(env.IMAGE_MAP || "").trim().toLowerCase())) return false;
  if (!/^https:\/\//.test(img.cam)) return false;
  if (img.camf) return true; // a grabbed frame never changes, so it never expires to the map
  const t = Number(img.camt);
  return !(Number.isFinite(t) && Date.now() - t * 60000 > envNum(env, "CAMERA_MAX_AGE_MINUTES", 180) * 60000);
}
// A live post that went out with a camera picture keeps that photo: the frame on Facebook is the moment of the
// incident, and a redraw would fetch a new frame (or the map, past the max age). The bot's image changes on such a
// post are skipped (its text still updates); only the owner can replace the photo, on the review page.
function cameraPhotoLocked(env, row) {
  if (!row || row.state !== "published" || !row.published_at) return false;
  const img = safeParse(row.image || "null");
  if (!img || !img.cam || img.cam === "off" || img.camo || !/^https:\/\//.test(img.cam) || !camerasOn(env)) return false;
  if (["off", "none"].includes(String(env.IMAGE_MAP || "").trim().toLowerCase())) return false;
  if (img.camf) return true;
  const t = Number(img.camt);
  return !Number.isFinite(t) || row.published_at - t * 60000 <= envNum(env, "CAMERA_MAX_AGE_MINUTES", 180) * 60000;
}
const LANDMARK_CAM_M = 5000;
const ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth", "seventeenth", "eighteenth", "nineteenth", "twentieth"];
const ORD_SUFFIX = (n) => (n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th");
const LM_WORDS = { st: "street", str: "street", ave: "avenue", av: "avenue", rd: "road", hwy: "highway", br: "bridge", brg: "bridge", mem: "memorial", blvd: "boulevard" };
function lmNorm(t) {
  return ` ${String(t || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").map((w) => {
    const o = ORDINALS.indexOf(w);
    return o >= 0 ? `${o + 1}${ORD_SUFFIX(o + 1)}` : LM_WORDS[w] || w;
  }).join(" ")} `;
}
function cameraLandmarks(env) {
  return String(env.CAMERA_LANDMARKS || "").split(/\n|\|\|/).map((line) => {
    const [words, cam, how] = line.split("=>").map((x) => String(x || "").trim());
    const list = String(words || "").split(";").map(lmNorm).filter((w) => w.trim().length >= 3);
    return list.length && cam && lmNorm(cam).trim().length >= 3 ? { words: list, cam: lmNorm(cam), how: /^(option|auto)$/i.test(how || "") ? how.toLowerCase() : "" } : null;
  }).filter(Boolean);
}
function metersBetween(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180, x = (lon2 - lon1) * r * Math.cos(((lat1 + lat2) / 2) * r), y = (lat2 - lat1) * r;
  return Math.sqrt(x * x + y * y) * 6371000;
}
// Route numbers in a text: US 52 / U.S. Route 52 / US-52 -> us52; SR 7 / State Route 7 / OH-7 / Route 7 -> sr7;
// I-64 -> i64; County Road 1 / CR-1 -> cr1; Township Road 123 / TR 123 -> tr123. Each is taken out of the text once
// matched, so "US Route 52" is not also read as "Route 52".
const CAM_ROUTES = [
  [/\b(?:US|U\.\s?S\.?)(?:[- ]?(?:Route|Rte\.?|Rt\.?|Highway|Hwy\.?))?[- ]?(\d{1,3})\b/gi, "us"],
  [/\b(?:Interstate|I)[- ]?(\d{1,3})\b/gi, "i"],
  [/\b(?:County Road|County Rd\.?|Co\.? Rd\.?|CR|C\.R\.)[- ]?(\d{1,4}[A-Z]?)\b/gi, "cr"],
  [/\b(?:Township Road|Township Rd\.?|Twp\.? Rd\.?|TR|T\.R\.|TWP)[- ]?(\d{1,4}[A-Z]?)\b/gi, "tr"],
  [/\b(?:State Route|State Rte\.?|State Rt\.?|SR|S\.R\.|OH|Ohio|Route|Rte\.?|Rt\.?)[- ]?(\d{1,3})\b/gi, "sr"],
];
const CAM_ROAD_WORDS = /\b(road|rd|street|st|avenue|ave|av|lane|ln|drive|dr|boulevard|blvd|pike|way|highway|hwy|court|ct|circle|cir|place|pl|parkway|pkwy|trail|trl|terrace|ter|the|of|north|south|east|west|n|s|e|w|nb|sb|eb|wb|northbound|southbound|eastbound|westbound|interchange|bridge|pier|ramp|exit|view|at|and|near)\b/gi;
function camRoads(text) {
  let t = ` ${String(text || "")} `;
  const keys = new Set();
  for (const [re, p] of CAM_ROUTES) t = t.replace(re, (m, n) => { keys.add(p + String(n).toLowerCase()); return " "; });
  return { keys, rest: t };
}
const camLetters = (t) => String(t || "").replace(CAM_ROAD_WORDS, " ").toLowerCase().replace(/[^a-z]/g, "");
// A camera's road names: "US-52 at Burlington-Macedonia Rd, D09-030" -> ["burlingtonmacedonia"] (routes go to keys).
function camNames(rest) {
  return String(rest).split(/\s+(?:at|and|to|near)\s+|[/&(),]/i).map(camLetters).filter((n) => n.length >= 4);
}
function pickCamera(cams, lat, lon, roadText, mode, maxM) {
  const post = camRoads(roadText), postLetters = camLetters(post.rest);
  let best = null;
  for (const c of cams) {
    const d = metersBetween(lat, lon, c[0], c[1]);
    if (d > maxM || (best && d >= best.d)) continue;
    const cr = camRoads(String(c[2]).replace(/,\s*[^,]*\d[^,]*$/, "")); // the trailing site code ("D09-030") is not a road
    const same = [...cr.keys].some((k) => post.keys.has(k)) || camNames(cr.rest).some((n) => postLetters.includes(n));
    if (same || (mode === "pin" && d <= Math.min(100, maxM))) best = { c, d, same };
  }
  return best;
}
// The cameras of one source as [lat, lon, name, picture URL], kept 6 hours in KV (an empty list 30 minutes, so a
// broken feed isn't asked every post). OHGO: the documented API with OHGO_API_KEY (free, publicapi.ohgo.com), else
// the feed the OHGO map itself reads.
async function cameraList(env, src) {
  const key = `cams:${src.key}`;
  const hit = env.SEEN ? safeParse((await env.SEEN.get(key)) || "null") : null;
  if (Array.isArray(hit)) return hit;
  const list = [];
  try {
    const apiKey = String(env.OHGO_API_KEY || "").trim();
    const soon = new Date(Date.now() + 90 * 86400000);
    const u = apiKey ? "https://publicapi.ohgo.com/api/v1/cameras?page-all=true"
      : `https://api.ohgo.com/road-markers/multi-markers?before=${soon.getUTCFullYear()}-${soon.getUTCMonth() + 1}-${soon.getUTCDate()}`;
    const r = await fetch(u, { headers: apiKey ? { Authorization: `APIKEY ${apiKey}`, Accept: "application/json" } : { Accept: "application/json" }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`camera list ${r.status}`);
    const d = await r.json();
    // Field names differ in case between the two feeds (Latitude / latitude, LargeURL / largeUrl).
    const get = (o, ...names) => { if (!o || typeof o !== "object") return undefined; for (const k of Object.keys(o)) if (names.includes(k.toLowerCase())) return o[k]; };
    const rows = get(d, "results", "cameramarkers") || [];
    for (const c of Array.isArray(rows) ? rows : []) {
      const lat = Number(get(c, "latitude")), lon = Number(get(c, "longitude"));
      const views = get(c, "cameras", "cameraviews") || [];
      const v = (Array.isArray(views) ? views : []).find((x) => String(get(x, "direction") || "") !== "PTZ") || null;
      const pic = String(get(v, "largeurl") || get(v, "smallurl") || "").replace(/:443\//, "/");
      const name = String(get(c, "location") || get(c, "description") || "").replace(/\s+/g, " ").trim();
      let host = ""; try { host = new URL(pic).host; } catch {}
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !name || !pic.startsWith("https://") || !src.hosts.includes(host)) continue;
      list.push([+lat.toFixed(5), +lon.toFixed(5), name.slice(0, 100), pic.slice(0, 190)]);
    }
  } catch (e) { console.warn("cameras:", src.key, String(e && e.message ? e.message : e)); }
  if (env.SEEN) await env.SEEN.put(key, JSON.stringify(list), { expirationTtl: list.length ? 6 * 3600 : 1800 }).catch(() => {});
  return list;
}
// Is the camera up? A picture, and (when the server says when it changed) changed in the last 30 minutes.
async function cameraLive(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    const type = String(r.headers.get("Content-Type") || "");
    if (r.body && r.body.cancel) await r.body.cancel().catch(() => {});
    if (!r.ok || !type.startsWith("image/")) return `answered ${r.status}${type && !type.startsWith("image/") ? " " + type.split(";")[0] : ""}`;
    const lm = Date.parse(r.headers.get("Last-Modified") || "");
    if (Number.isFinite(lm) && Date.now() - lm > 30 * 60000) return `picture not updated since ${localTime(lm)}`;
    return null;
  } catch (e) { return String(e && e.message ? e.message : e).slice(0, 60); }
}
async function addCamera(env, res, text) {
  const img = res && res.img;
  if (!img || !camerasOn(env) || img.cam === "off") return res;
  const drop = (why) => {
    if (!img.cam && !why) return res;
    const out = { ...img }; for (const k of ["cam", "camn", "camc", "camt", "camf", "camo"]) delete out[k];
    return { img: out, note: [res.note, why].filter(Boolean).join("; ") || null };
  };
  const st = (/,\s*([A-Z]{2})\s*$/.exec(String(img.l3 || "")) || [])[1];
  if (["off", "none"].includes(String(env.IMAGE_MAP || "").trim().toLowerCase())) return drop(null);
  const lms = cameraLandmarks(env);
  if (lms.length && img.lat && img.lon && !CAM_SKIP.test(`${img.l1 || ""} ${img.l2 || ""}`)) {
    const said = lmNorm(`${text || ""} ; ${img.q || ""} ; ${img.l2 || ""}`);
    const hits = lms.filter((m) => m.words.some((w) => said.includes(w)));
    for (const s of hits.length ? CAM_SOURCES : []) {
      let best = null;
      for (const c of await cameraList(env, s)) {
        if (!hits.some((m) => lmNorm(String(c[2]).replace(/,\s*[^,]*\d[^,]*$/, "")).includes(m.cam))) continue;
        const d = metersBetween(Number(img.lat), Number(img.lon), c[0], c[1]);
        if (d <= LANDMARK_CAM_M && (!best || d < best.d)) best = { c, d, m: hits.find((m) => lmNorm(String(c[2])).includes(m.cam)) };
      }
      if (!best) continue;
      const [, , name, url] = best.c;
      const offer = best.m && best.m.how === "option" ? true : best.m && best.m.how === "auto" ? false : st !== s.st;
      if (url === img.cam && img.camt) return res; // the same camera as before: keep its pick time and whether it is used
      const down = await cameraLive(url);
      if (down) return drop(`traffic camera ${name} is not usable (${down}): the map is used`);
      const out = { ...img, cam: url, camn: name, camc: s.credit, camt: String(Math.floor(Date.now() / 60000)) };
      delete out.camf; delete out.camo;
      if (offer) out.camo = "1";
      const note = offer ? `traffic camera ${name} (landmark named in the post) is OFFERED to the owner on the review page; the map goes out unless the owner picks the camera. Nothing for you to do.`
        : `traffic camera: ${name} (landmark named in the post), ${Math.round(best.d)} m from the map point: its picture replaces the map for ${envNum(env, "CAMERA_MAX_AGE_MINUTES", 180)} minutes (send image cam "off" with post_update to keep the map)`;
      return { img: out, note: [res.note, note].filter(Boolean).join("; ") };
    }
  }
  const src = CAM_SOURCES.find((x) => x.st === st);
  const addressRoad = img.mode === "road" && /^\s*\d+[A-Za-z]?\s+\S/.test(String(img.q || ""));
  if (!src || !(img.lat && img.lon) || !(["pin", "block", "mile"].includes(img.mode) || addressRoad) || CAM_SKIP.test(`${img.l1 || ""} ${img.l2 || ""}`)) return drop(null);
  // The post header's location ("🚗 Vehicle Crash · US 52 westbound near Wendy's · Fayette Township, ... · date").
  const head = String(text || "").split("\n")[0].split(" · ").map((x) => x.trim());
  const headLoc = head.length >= 4 ? head.slice(1, -2).join(" ") : "";
  const cams = await cameraList(env, src);
  const pick = cams.length ? pickCamera(cams, Number(img.lat), Number(img.lon), `${img.q || ""} ; ${img.l2 || ""} ; ${headLoc}`, addressRoad ? "block" : img.mode, envNum(env, "CAMERA_DISTANCE", 300)) : null;
  if (!pick) return drop(null);
  const [, , name, url] = pick.c;
  if (url === img.cam && img.camt && !img.camo) return res; // the same camera as before: keep when it was picked
  const down = await cameraLive(url);
  if (down) return drop(`traffic camera ${name} is not usable (${down}): the map is used`);
  const out = { ...img, cam: url, camn: name, camc: src.credit, camt: String(Math.floor(Date.now() / 60000)) };
  delete out.camo;
  const note = `traffic camera: ${name}, ${Math.round(pick.d)} m from the map point${pick.same ? ", same road" : ""}: its picture replaces the map for ${envNum(env, "CAMERA_MAX_AGE_MINUTES", 180)} minutes (send image cam "off" with post_update to keep the map)`;
  return { img: out, note: [res.note, note].filter(Boolean).join("; ") };
}

// Calls to the image Worker. With a service binding named IMAGE_WORKER (main Worker > Settings > Bindings >
// Service binding > your image Worker) the call goes straight to it, not over the public workers.dev URL.
function imageFetch(env, u, ms, init = {}) {
  const signal = AbortSignal.timeout(ms);
  if (env.IMAGE_WORKER && typeof env.IMAGE_WORKER.fetch === "function") return env.IMAGE_WORKER.fetch(new Request(String(u), init), { signal });
  return fetch(u, { ...init, signal });
}
// CAMERA FRAME PICKER (review page): "Grab frame" saves the camera's picture at that moment, and while a camera post
// is new the Worker grabs one by itself every CAMERA_GRAB_EVERY_MINUTES (default 2; 0 = off) for its first
// CAMERA_GRAB_FOR_MINUTES (default 60) or until its incident ends, skipping a picture the camera hasn't changed. Frames live in D1 (cam_grabs,
// base64, 40 per post, 3 days unless a post uses one, then 30; KV's daily write limit is too small for this). A post whose image has camf = <k> is
// drawn with that saved frame, sent to the image Worker in the request body, so the picture you picked is exactly
// what Facebook gets, and it never expires to the map. A frame that is gone draws the map.
const GRAB_DAYS = 30, GRAB_MAX = 40;
let grabSchemaReady = null;
async function grabDb(env) {
  const db = await postsDb(env);
  if (!grabSchemaReady) grabSchemaReady = db.prepare("CREATE TABLE IF NOT EXISTS cam_grabs (k TEXT PRIMARY KEY, post_id INTEGER NOT NULL, at INTEGER NOT NULL, lm INTEGER, auto INTEGER NOT NULL DEFAULT 0, mime TEXT, img TEXT NOT NULL)").run()
    .then(() => db.prepare("CREATE INDEX IF NOT EXISTS cam_grabs_post ON cam_grabs (post_id, at)").run()).catch((e) => { grabSchemaReady = null; throw e; });
  await grabSchemaReady;
  return db;
}
function bufToB64(buf) {
  const u8 = new Uint8Array(buf); let out = "";
  for (let i = 0; i < u8.length; i += 0x8000) out += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(out);
}
function b64ToBuf(s) { const bin = atob(s); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return u8.buffer; }
async function grabFrame(env, k) {
  if (!/^[0-9a-z-]{3,40}$/.test(String(k || ""))) return null;
  const r = await (await grabDb(env)).prepare("SELECT img FROM cam_grabs WHERE k = ?1").bind(String(k)).first().catch(() => null);
  if (r && r.img) return b64ToBuf(r.img);
  return env.SEEN ? await env.SEEN.get(`camgrab:${k}`, "arrayBuffer") : null; // grabs made before D1 storage
}
async function camGrabs(env, postId) {
  const r = await (await grabDb(env)).prepare("SELECT k, at, auto FROM cam_grabs WHERE post_id = ?1 ORDER BY at").bind(Number(postId)).all();
  const list = (r.results || []).map((g) => ({ k: g.k, at: g.at, auto: !!g.auto }));
  const old = env.SEEN ? safeParse((await env.SEEN.get(`camgrabs:${postId}`)) || "[]") : [];
  return (Array.isArray(old) ? old : []).filter((g) => !list.some((x) => x.k === g.k)).concat(list).sort((a, b) => a.at - b.at);
}
// Saves the camera's picture now. auto: skip it when the camera hasn't changed it since the last grab (null).
async function grabCamera(env, postId, img, auto = false) {
  let host = ""; try { host = new URL(String(img.cam)).host; } catch {}
  if (!CAM_SOURCES.some((s) => s.hosts.includes(host))) throw new Error("this post has no traffic camera picture");
  const db = await grabDb(env);
  const r = await fetch(img.cam, { signal: AbortSignal.timeout(10000), cf: { cacheTtl: 0 } });
  const mime = String(r.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
  if (!r.ok || !/^image\/(jpeg|png)$/.test(mime)) { if (r.body && r.body.cancel) await r.body.cancel().catch(() => {}); throw new Error(`the camera answered ${r.status} ${mime}`.trim()); }
  const lm = Date.parse(r.headers.get("Last-Modified") || "") || null;
  if (auto && lm) {
    const last = await db.prepare("SELECT lm FROM cam_grabs WHERE post_id = ?1 ORDER BY at DESC LIMIT 1").bind(Number(postId)).first();
    if (last && last.lm === lm) { if (r.body && r.body.cancel) await r.body.cancel().catch(() => {}); return null; }
  }
  const buf = await r.arrayBuffer();
  if (buf.byteLength < 2000 || buf.byteLength > 1500000) throw new Error(`the camera sent a ${buf.byteLength}-byte picture`);
  // The key gets a random tail: two grabs in the same millisecond (fast test runs) would otherwise replace each other.
  const now = Date.now(), k = `${postId}-${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  await db.prepare("INSERT OR REPLACE INTO cam_grabs (k, post_id, at, lm, auto, mime, img) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)").bind(k, Number(postId), now, lm, auto ? 1 : 0, mime, bufToB64(buf)).run();
  // Over the cap: the oldest frames go, never the one the post uses.
  const extra = await db.prepare("SELECT k FROM cam_grabs WHERE post_id = ?1 AND k != ?2 ORDER BY at DESC LIMIT -1 OFFSET ?3").bind(Number(postId), String(img.camf || ""), GRAB_MAX - 1).all();
  for (const x of extra.results || []) await db.prepare("DELETE FROM cam_grabs WHERE k = ?1").bind(x.k).run();
  return k;
}
// Every minute from the cron: grab a frame for each new camera post whose last grab is due (none once its incident ended).
async function cameraAutoGrab(env) {
  const every = String(env.CAMERA_GRAB_EVERY_MINUTES ?? "").trim() === "0" ? 0 : envNum(env, "CAMERA_GRAB_EVERY_MINUTES", 2), span = envNum(env, "CAMERA_GRAB_FOR_MINUTES", 60);
  if (!camerasOn(env) || !(every > 0) || !(span > 0) || ["off", "none"].includes(String(env.IMAGE_MAP || "").trim().toLowerCase())) return;
  const db = await grabDb(env);
  const now = Date.now();
  const rows = await db.prepare(`SELECT p.id, p.image, (SELECT MAX(at) FROM cam_grabs g WHERE g.post_id = p.id) AS last FROM posts p
    WHERE p.created_at > ?1 AND p.state IN ('draft', 'scheduled', 'failed', 'published') AND p.image LIKE '%"cam":"https:%'
      AND NOT EXISTS (SELECT 1 FROM incidents i WHERE i.id = p.incident_id AND i.status = 'ended') ORDER BY p.id DESC LIMIT 10`).bind(now - span * 60000).all();
  for (const p of rows.results || []) {
    if (p.last && now - p.last < every * 60000 - 20000) continue;
    const img = safeParse(p.image || "null");
    if (!img || !/^https:\/\//.test(String(img.cam || ""))) continue;
    try { await grabCamera(env, p.id, img, true); } catch (e) { console.warn("camera auto grab:", p.id, String(e.message || e)); }
  }
}
// Draws a post's image: a GET of the signed URL, or with a grabbed frame a POST that carries the frame.
async function renderImage(env, img, ms = 30000) {
  let im = img;
  if (img && img.camf && cameraShown(env, img)) {
    const frame = await grabFrame(env, img.camf);
    if (frame) {
      const u = await imageUrl(env, img);
      return u ? imageFetch(env, u, ms, { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: frame }) : null;
    }
    im = { ...img, cam: "off" }; delete im.camf; // the grab is gone: the map, never a different frame
  }
  const u = await imageUrl(env, im);
  return u ? imageFetch(env, u, ms) : null;
}
// What to send Facebook for a photo: the image URL (Facebook fetches it), or the drawn PNG itself when the image
// uses a grabbed frame (the image Worker can only draw that frame when it is sent the frame).
async function fbPhotoSource(env, img) {
  if (img && img.camf && cameraShown(env, img) && (await grabFrame(env, img.camf))) {
    const r = await renderImage(env, img);
    if (!r || !r.ok) throw new Error(`the image Worker answered ${r ? r.status : "nothing"}`);
    return { source: new Blob([await r.arrayBuffer()], { type: "image/png" }) };
  }
  const u = await imageUrl(env, img && img.camf ? Object.fromEntries(Object.entries(img).filter(([k]) => k !== "camf").concat([["cam", "off"]])) : img);
  return u ? { url: u } : null;
}
async function imageSig(key, params) {
  const canon = [...params.entries()].filter(([k]) => k !== "sig" && k !== "key").sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join("&");
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(String(key).trim()), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(canon)));
  return [...mac].map((x) => x.toString(16).padStart(2, "0")).join("").slice(0, 40);
}

async function savePostVersion(db, id, version, by, text, note) {
  await db.prepare("INSERT INTO post_versions (post_id, version, at, by, text, note) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")
    .bind(id, version, Date.now(), by, text, note || null).run();
}

// The one place posts change. by = bot | owner | worker. expectVersion guards against overwriting.
// The write only lands on the version it was read from (WHERE version = ...), so two writers at the same moment
// (bot, owner, cron) can never silently overwrite each other. With an expected version a lost race is refused like
// any other stale edit; without one, the change is re-applied to the newer row (up to 3 tries).
function postConflict(id, cur) {
  const who = cur.last_by === "owner" ? "the owner edited it" : `it was changed by ${cur.last_by}`;
  return new Error(`post ${id} changed since you read it (${who}; now version ${cur.version}). Read it again with post_list and apply your change to the current text; never undo the owner's edits.`);
}
async function changePost(env, id, by, expectVersion, fields, note) {
  const db = await postsDb(env);
  for (let attempt = 0; ; attempt++) {
    const cur = await db.prepare("SELECT * FROM posts WHERE id = ?1").bind(Number(id)).first();
    if (!cur) throw new Error(`no post ${id}`);
    if (expectVersion != null && Number(expectVersion) !== cur.version) throw postConflict(id, cur);
    const next = { ...cur, ...fields };
    const version = cur.version + 1;
    const ownerEdited = by === "owner" && fields.text != null && fields.text !== cur.text ? 1 : cur.owner_edited;
    const done = await db.prepare(`UPDATE posts SET state = ?1, text = ?2, image = ?3, auto_post_at = ?4, fb_id = ?5, fb_url = ?6, published_at = ?7,
        error = ?8, note = ?9, version = ?10, last_by = ?11, owner_edited = ?12, updated_at = ?13, incident_id = ?14, published_by = ?15
        WHERE id = ?16 AND version = ?17 RETURNING id`)
      .bind(next.state, next.text, next.image, next.auto_post_at, next.fb_id, next.fb_url, next.published_at,
        next.error ?? null, next.note ?? null, version, by, ownerEdited, Date.now(), next.incident_id ?? null, next.published_by ?? null, cur.id, cur.version).first();
    if (!done) {
      if (expectVersion != null || attempt >= 2) throw postConflict(id, await db.prepare("SELECT * FROM posts WHERE id = ?1").bind(cur.id).first() || cur);
      continue;
    }
    if (fields.text != null && fields.text !== cur.text) await savePostVersion(db, cur.id, version, by, next.text, note);
    else if (fields.state && fields.state !== cur.state) await savePostVersion(db, cur.id, version, by, next.text, note || `state: ${cur.state} -> ${fields.state}`);
    // An image-only change is history too (the bot's redraws have their own hourly limit, checkLiveDrift).
    else if (fields.image !== undefined && fields.image !== cur.image) await savePostVersion(db, cur.id, version, by, next.text, note || "image changed");
    return await db.prepare("SELECT * FROM posts WHERE id = ?1").bind(cur.id).first();
  }
}

// --- Facebook Graph API ---------------------------------------------------
function fbReady(env) { return !!(env.FB_PAGE_ID && env.FB_PAGE_TOKEN); }

// --- Several Facebook Pages (one Worker, one Meta app) ----------------------
// The main Page is FB_PAGE_ID / FB_PAGE_TOKEN. FB_PAGES names more Pages ("SEOH", or "SEOH, NORTH"); each has
// FB_PAGE_ID_<NAME>, the secret FB_PAGE_TOKEN_<NAME>, FB_PAGE_COUNTIES_<NAME> (";"-separated, matched against the
// post's first line like AUTO_POST_COUNTIES) and optionally FB_PAGE_TITLE_<NAME> (its name on the review page).
// FB_PAGE_COUNTIES limits the main Page the same way (FB_PAGE_TITLE names it). A post goes to EVERY Page whose
// counties are in its first line: a county listed on two Pages is published in full on both, and live updates edit
// both. A post no Page lists goes to the main Page, so out-of-area drafts can still be published by hand. With
// FB_PAGE_COUNTIES empty the main Page takes every post no other Page took. Facebook only (not Publer).
function countyList(v) { return String(v || "").split(";").map((x) => x.trim().toLowerCase()).filter(Boolean); }
function fbPages(env) {
  const out = [{ key: "main", id: String(env.FB_PAGE_ID || "").trim(), token: env.FB_PAGE_TOKEN, idVar: "FB_PAGE_ID", tokenVar: "FB_PAGE_TOKEN",
    counties: countyList(env.FB_PAGE_COUNTIES), title: String(env.FB_PAGE_TITLE || env.PAGE_NAME || "Main Page").trim() }];
  for (const raw of String(env.FB_PAGES || "").split(/[,;\s]+/)) {
    const k = raw.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "");
    if (!k || k === "MAIN" || out.some((p) => p.key === k)) continue;
    out.push({ key: k, id: String(env[`FB_PAGE_ID_${k}`] || "").trim(), token: env[`FB_PAGE_TOKEN_${k}`], idVar: `FB_PAGE_ID_${k}`, tokenVar: `FB_PAGE_TOKEN_${k}`,
      counties: countyList(env[`FB_PAGE_COUNTIES_${k}`]), title: String(env[`FB_PAGE_TITLE_${k}`] || k).trim(), area: String(env[`FB_PAGE_AREA_${k}`] || "").trim() });
  }
  return out;
}
function multiPage(env) { return !usePubler(env) && fbPages(env).length > 1; }
// A Page key no longer in FB_PAGES (removed) resolves to null; a missing key is the main Page.
function fbPage(env, key) { return fbPages(env).find((p) => p.key === (key || "main")) || null; }
function pageReady(p) { return !!(p && p.id && p.token); }
// The Pages a post goes to, the first one being where the post's own fb_id lives.
function pagesFor(env, text) {
  const all = fbPages(env);
  if (usePubler(env) || all.length === 1) return [all[0]];
  const h = String(text || "").split("\n")[0].toLowerCase();
  const hit = (p) => p.counties.some((c) => h.includes(c));
  const extras = all.slice(1).filter(hit);
  const main = all[0];
  const out = (main.counties.length ? hit(main) : !extras.length) ? [main, ...extras] : extras;
  return out.length ? out : [main];
}
async function fbCall(env, path, params, method = "POST", page = null) {
  const ver = env.FB_API_VERSION || "v25.0";
  const pg = page || fbPages(env)[0];
  let body = new URLSearchParams({ ...params, access_token: String(pg.token || "").trim() });
  const url = `https://graph.facebook.com/${ver}/${path}` + (method === "GET" ? `?${body}` : "");
  if (method !== "GET" && Object.values(params).some((v) => v instanceof Blob)) {
    // A photo sent as the file itself (source), not a URL for Facebook to fetch.
    const form = new FormData();
    for (const [k, v] of Object.entries({ ...params, access_token: String(pg.token || "").trim() })) v instanceof Blob ? form.append(k, v, "image.png") : form.append(k, String(v));
    body = form;
  }
  // An error marked "unsure" (no answer, a timeout, a 5xx) may hide a change Facebook DID make: a publish must not
  // retry or fall back after one, or the post could go out twice.
  let res;
  try { res = await fetch(url, { method, body: method === "GET" ? undefined : body, signal: AbortSignal.timeout(30000) }); }
  catch (e) {
    const err = new Error(`Facebook didn't answer (${e && e.name === "TimeoutError" ? "timed out" : "connection failed"})`);
    err.unsure = true; throw err;
  }
  const data = safeParse(await res.text()) || {};
  if (!res.ok || data.error) {
    const fe = (data && typeof data.error === "object" && data.error) || {};
    // Expired or revoked token (OAuthException 190, or 102/463/467): alert the owner once every 6 hours.
    if (fe.code === 190 || fe.code === 102 || [463, 467, 460].includes(fe.error_subcode)) await fbTokenAlert(env, fe.message || "token refused", pg);
    const err = new Error(`Facebook ${res.status}: ${fe.message || "request failed"}`);
    err.status = res.status; err.unsure = res.status >= 500 || res.status === 0;
    throw err;
  }
  return data;
}
// FB_LINK_COMMENT: move the post's last line (the footer's promo/link line) out of the Facebook post and into a
// Page comment posted right after it. The stored post text keeps the line, so the footer rules, live-edit checks
// and the review page are unchanged; only what Facebook shows differs. "on" moves a last line starting with 🎧;
// any other value is the start of the line to move. FB_LINK_COMMENT_TEXT replaces the comment's text.
function linkCommentSplit(env, text) {
  const v = String(env.FB_LINK_COMMENT || "").trim();
  const t = String(text || "");
  if (!v || v.toLowerCase() === "off") return null;
  const prefix = v.toLowerCase() === "on" ? "🎧" : v;
  const lines = t.replace(/\s+$/, "").split("\n");
  const last = lines[lines.length - 1].trim();
  if (lines.length < 2 || !last.startsWith(prefix)) return null;
  const body = dropLastLine(t);
  const comment = String(env.FB_LINK_COMMENT_TEXT || "").trim() || last;
  return { body, comment };
}
function dropLastLine(text) { return String(text).replace(/\s+$/, "").split("\n").slice(0, -1).join("\n").replace(/\s+$/, ""); }
// True when Facebook shows this stored text without its last line (published with FB_LINK_COMMENT). Live edits
// keep such a post that way, so flipping FB_LINK_COMMENT later doesn't break updates to older posts.
function linkWasMoved(text, liveText) {
  return String(text).trim().includes("\n") && String(liveText || "").trim() !== "" && String(liveText).trim() === dropLastLine(text).trim();
}
function unsurePublish(e) {
  const err = new Error(`${e.message}. The post may already be on Facebook: check the Page before publishing again`);
  err.unsure = true; return err;
}
async function fbPublish(env, text, img, page = null) {
  const pg = page || fbPages(env)[0];
  const split = linkCommentSplit(env, text);
  const message = split ? split.body : text;
  let fb_id = null, photoOk = false, linkOk = false, attached = false;
  let photo = null;
  if (imagesAttached(env)) {
    try { photo = await fbPhotoSource(env, img); } catch (e) { console.warn("facebook: image failed, posting text only", String(e)); } // HARD RULE 2
  }
  if (photo && photoMode(env) === "attach") {
    // Upload the map unpublished, then post it attached: a post made this way can have its photo swapped later.
    try {
      let m = null;
      try { m = await fbCall(env, `${pg.id}/photos`, { ...photo, published: "false" }, "POST", pg); }
      catch (e) { console.warn("facebook: photo upload failed, trying a photo post", String(e)); } // nothing public yet: safe to fall back
      if (m && m.id) {
        const r = await fbCall(env, `${pg.id}/feed`, { message, attached_media: JSON.stringify([{ media_fbid: m.id }]) }, "POST", pg);
        fb_id = r.id; photoOk = attached = !!fb_id;
        if (fb_id) await (await postsDb(env)).prepare("INSERT OR REPLACE INTO fb_photo_posts (fb_id, page, media_id, updated_at) VALUES (?1, ?2, ?3, ?4)")
          .bind(fb_id, pg.key || "main", m.id, Date.now()).run().catch((e) => console.warn("facebook: photo record failed", String(e)));
      }
    } catch (e) {
      if (e.unsure) throw unsurePublish(e); // the post may be live: never post it again another way
      console.warn("facebook: attached photo post failed, trying a photo post", String(e));
    }
  }
  if (photo && !fb_id) {
    try {
      const r = await fbCall(env, `${pg.id}/photos`, { ...photo, message, published: "true" }, "POST", pg);
      fb_id = r.post_id || r.id;
      photoOk = !!fb_id;
    } catch (e) {
      if (e.unsure) throw unsurePublish(e);
      console.warn("facebook: photo post failed, posting text only", String(e)); // HARD RULE 2: retry without the image
    }
  }
  if (!fb_id) { try { fb_id = (await fbCall(env, `${pg.id}/feed`, { message }, "POST", pg)).id; } catch (e) { throw e.unsure ? unsurePublish(e) : e; } }
  if (split) {
    // A failed comment never fails the publish: the post is already live.
    try { await fbCall(env, `${fb_id}/comments`, { message: split.comment }, "POST", pg); linkOk = true; }
    catch (e) {
      console.warn("facebook: link comment failed", String(e));
      const hook = env.DISCORD_WEBHOOK_POSTS || env.DISCORD_WEBHOOK_URL;
      if (hook) await sendDiscord(env, "⚠️ Link comment failed", `The post published, but its link comment didn't: ${String(e.message || e).slice(0, 300)}`, 0xe67e22, hook).catch(() => {});
    }
  }
  return { fb_id, photo: photoOk, attached, link_comment: linkOk };
}
async function fbPermalink(env, fbId, page = null) {
  try { const r = await fbCall(env, fbId, { fields: "permalink_url" }, "GET", page); return r.permalink_url || null; } catch { return null; }
}
async function fbReadText(env, fbId, page = null) {
  const r = await fbCall(env, fbId, { fields: "message" }, "GET", page);
  return String(r.message || "");
}
async function fbEdit(env, fbId, text, page = null) { await fbCall(env, fbId, { message: text }, "POST", page); }
// FB_PHOTO_MODE: "attach" (default) posts the map as an attached photo, which can be swapped on a live post;
// "photo" is the older photo post (the photo is the post), which can't.
function photoMode(env) { return String(env.FB_PHOTO_MODE || "attach").trim().toLowerCase() === "photo" ? "photo" : "attach"; }
// Swap the photo on one live Facebook post. Returns null when Facebook shows the new photo, else why not.
async function fbSwapPhoto(env, db, fbId, img, pg) {
  const rec = await db.prepare("SELECT media_id FROM fb_photo_posts WHERE fb_id = ?1").bind(fbId).first();
  if (!rec) return "this post's photo can't be swapped (published before automatic swaps, or without a photo)";
  const photo = await fbPhotoSource(env, img);
  if (!photo) return "no map image to post";
  const m = await fbCall(env, `${pg.id}/photos`, { ...photo, published: "false" }, "POST", pg);
  let attachErr = null;
  try { await fbCall(env, fbId, { attached_media: JSON.stringify([{ media_fbid: m.id }]) }, "POST", pg); } catch (e) { attachErr = e; }
  // Check what Facebook really shows, not just that the call was accepted (or that it timed out).
  const d = await fbCall(env, fbId, { fields: "attachments{target}" }, "GET", pg).catch(() => null);
  const a = d && d.attachments && d.attachments.data && d.attachments.data[0];
  if (!a || !a.target || a.target.id !== m.id) {
    // Facebook clearly refused the attach: remove the unused, unpublished upload (Facebook drops a replaced photo
    // itself). Only then: after an unsure error or an odd verify answer the new photo may really be on the post.
    if (attachErr && !attachErr.unsure && d) await fbCall(env, m.id, { method: "delete" }, "POST", pg).catch(() => {});
    if (attachErr) throw attachErr;
    return "Facebook did not show the new photo";
  }
  await db.prepare("UPDATE fb_photo_posts SET media_id = ?1, updated_at = ?2 WHERE fb_id = ?3").bind(m.id, Date.now(), fbId).run();
  return null;
}
// After a live post's image is redrawn: swap it on Facebook, on every Page the post is on. Returns a short line
// for the owner or the bot. Where a swap can't be done, the old photo stays and the review page offers the download.
async function swapLivePhoto(env, row) {
  const img = safeParse(row.image || "null");
  if (!img) return null;
  const hand = "replace the photo by hand: download it from the review page";
  if (usePubler(env) || String(row.fb_id || "").startsWith("publer:")) return `image saved; Publer can't swap a photo, so ${hand}`;
  if (!imagesAttached(env)) return null;
  const db = await postsDb(env);
  const targets = [];
  const primary = await primaryPage(env, row);
  if (row.fb_id) targets.push([row.fb_id, primary]);
  if (multiPage(env)) {
    const cp = await db.prepare("SELECT page, fb_id FROM post_pages WHERE post_id = ?1 AND fb_id IS NOT NULL").bind(row.id).all();
    for (const c of cp.results || []) if (c.fb_id !== row.fb_id) { const pg = fbPage(env, c.page); if (pg) targets.push([c.fb_id, pg]); }
  }
  const done = [], failed = [];
  for (const [fbId, pg] of targets) {
    let why;
    try { why = pageReady(pg) ? await fbSwapPhoto(env, db, fbId, img, pg) : "Page not connected"; }
    catch (e) { why = String(e.message || e).slice(0, 160); }
    (why ? failed : done).push(why ? `${pg.title}: ${why}` : pg.title);
  }
  if (!failed.length) return done.length ? `image swapped on Facebook (${done.join(", ")})` : null;
  return `image saved; not swapped on ${failed.join("; ")}. The old photo stays: ${hand}${done.length ? ` (swapped on ${done.join(", ")})` : ""}`;
}

// ADD A PHOTO to a live post (review page camera picker): the photos already on it stay, the new one goes after
// them. Before the edit the Worker saves a copy of the first photo (KV fbphoto:<media id>, 60 days); if Facebook
// then shows the post without it, the copy is uploaded again and put back first. Returns null when Facebook shows
// every photo, else why not.
async function fbShownPhotos(env, fbId, pg) {
  const d = await fbCall(env, fbId, { fields: "attachments{target,subattachments.limit(10){target}}" }, "GET", pg).catch(() => null);
  const a = d && d.attachments && d.attachments.data && d.attachments.data[0];
  if (!a) return d ? [] : null;
  const subs = a.subattachments && a.subattachments.data;
  return Array.isArray(subs) && subs.length ? subs.map((x) => x.target && x.target.id).filter(Boolean) : a.target && a.target.id ? [a.target.id] : [];
}
async function fbBackupPhoto(env, mediaId, pg, fbId) {
  const key = `fbphoto:${mediaId}`;
  await env.SEEN.put(`fbphotocopy:${fbId}`, key, { expirationTtl: GRAB_DAYS * 86400 });
  if (await env.SEEN.get(key, "arrayBuffer")) return key;
  const info = await fbCall(env, mediaId, { fields: "images" }, "GET", pg);
  const best = (info.images || []).slice().sort((a, b) => (b.width || 0) - (a.width || 0))[0];
  if (!best || !best.source) throw new Error("Facebook gave no copy of the current photo");
  const r = await fetch(best.source, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`the current photo's copy answered ${r.status}`);
  await env.SEEN.put(key, await r.arrayBuffer(), { expirationTtl: GRAB_DAYS * 86400 });
  return key;
}
async function fbAddPhoto(env, db, fbId, img, pg) {
  const rec = await db.prepare("SELECT media_id FROM fb_photo_posts WHERE fb_id = ?1").bind(fbId).first();
  if (!rec || !rec.media_id) return "this post's photos can't be changed (published before automatic swaps, or without a photo)";
  if (!env.SEEN) return "adding a photo needs the SEEN KV binding";
  const ids = String(rec.media_id).split(",").filter(Boolean);
  if (ids.length >= 4) return "this post already has 4 photos";
  let backup;
  try { backup = await fbBackupPhoto(env, ids[0], pg, fbId); }
  catch (e) { return `nothing changed: couldn't save a copy of the current photo first (${String(e.message || e).slice(0, 100)})`; }
  const photo = await fbPhotoSource(env, img);
  if (!photo) return "no image to add";
  const m = await fbCall(env, `${pg.id}/photos`, { ...photo, published: "false" }, "POST", pg);
  let attachErr = null;
  try { await fbCall(env, fbId, { attached_media: JSON.stringify([...ids, m.id].map((id) => ({ media_fbid: id }))) }, "POST", pg); } catch (e) { attachErr = e; }
  const shown = await fbShownPhotos(env, fbId, pg);
  if (shown && ids.every((id) => shown.includes(id)) && shown.includes(m.id)) {
    await db.prepare("UPDATE fb_photo_posts SET media_id = ?1, updated_at = ?2 WHERE fb_id = ?3").bind([...ids, m.id].join(","), Date.now(), fbId).run();
    return null;
  }
  if (shown && ids.every((id) => shown.includes(id))) {
    // The post is as it was: the add didn't take. Remove the unused upload.
    if (!(attachErr && attachErr.unsure)) await fbCall(env, m.id, { method: "delete" }, "POST", pg).catch(() => {});
    return `Facebook kept the post as it was and did not add the photo${attachErr ? ` (${String(attachErr.message || attachErr).slice(0, 120)})` : ""}`;
  }
  if (!shown) return "Facebook didn't say what the post shows now: check it, and the review page's copy of the first photo is kept";
  // The first photo is gone from the post: put the saved copy back first, then whatever of the new one shows.
  const copy = await env.SEEN.get(backup, "arrayBuffer");
  const back = await fbCall(env, `${pg.id}/photos`, { source: new Blob([copy], { type: "image/jpeg" }), published: "false" }, "POST", pg);
  const keep = [back.id, ...(shown.includes(m.id) ? [m.id] : [])];
  await fbCall(env, fbId, { attached_media: JSON.stringify(keep.map((id) => ({ media_fbid: id }))) }, "POST", pg);
  const now = await fbShownPhotos(env, fbId, pg);
  const ok = now && now.includes(back.id);
  if (ok) await db.prepare("UPDATE fb_photo_posts SET media_id = ?1, updated_at = ?2 WHERE fb_id = ?3").bind(now.join(","), Date.now(), fbId).run();
  return ok ? `Facebook dropped the first photo; the saved copy was put back${now.includes(m.id) ? " and the new photo is second" : ", without the new photo"}`
    : "Facebook dropped the first photo and putting the saved copy back failed: download it from the review page (Original photo) and add it by hand";
}
async function addLivePhoto(env, row, img) {
  if (usePubler(env) || String(row.fb_id || "").startsWith("publer:")) return "Publer can't add a photo";
  if (!imagesAttached(env)) return "images are off (IMAGE_MAP=none)";
  const db = await postsDb(env);
  const targets = [];
  if (row.fb_id) targets.push([row.fb_id, await primaryPage(env, row)]);
  if (multiPage(env)) {
    const cp = await db.prepare("SELECT page, fb_id FROM post_pages WHERE post_id = ?1 AND fb_id IS NOT NULL").bind(row.id).all();
    for (const c of cp.results || []) if (c.fb_id !== row.fb_id) { const pg = fbPage(env, c.page); if (pg) targets.push([c.fb_id, pg]); }
  }
  const done = [], failed = [];
  for (const [fbId, pg] of targets) {
    let why;
    try { why = pageReady(pg) ? await fbAddPhoto(env, db, fbId, img, pg) : "Page not connected"; }
    catch (e) { why = String(e.message || e).slice(0, 160); }
    (why ? failed : done).push(why ? `${pg.title}: ${why}` : pg.title);
  }
  if (!targets.length) return "this post isn't on Facebook";
  if (!failed.length) return `photo added on Facebook (${done.join(", ")})`;
  return `not added on ${failed.join("; ")}${done.length ? ` (added on ${done.join(", ")})` : ""}`;
}

// --- Publer (optional posting front: PUBLISHER=publer) ----------------------
// For owners who would rather not set up a Meta app, or who want the same post on several networks.
// Drawbacks (see docs/PUBLISHING.md): Publer caps posts per page per day (Free 12, Professional 24,
// Business 36), allows 100 API calls per 2 minutes for the whole account, publishes asynchronously,
// and edits made directly on Facebook can't be detected before an update overwrites them.
const PUBLER_API = "https://app.publer.com/api/v1";
function usePubler(env) { return String(env.PUBLISHER || "").trim().toLowerCase() === "publer"; }
function publerReady(env) { return !!(env.PUBLER_KEY && env.PUBLER_WORKSPACE && env.PUBLER_ACCOUNTS); }
function publisherReady(env) { return usePubler(env) ? publerReady(env) : fbReady(env); }
function publisherName(env) { return usePubler(env) ? "Publer" : "Facebook"; }
async function publerCall(env, path, init = {}) {
  const res = await fetch(PUBLER_API + path, {
    ...init,
    headers: { Authorization: `Bearer-API ${String(env.PUBLER_KEY).trim()}`, "Publer-Workspace-Id": String(env.PUBLER_WORKSPACE).trim(), "Content-Type": "application/json", Accept: "application/json" },
    signal: AbortSignal.timeout(25000),
  }).catch((e) => new Response(JSON.stringify({ errors: [`request to Publer failed: ${e && e.name === "TimeoutError" ? "timed out" : e}`] }), { status: 599 }));
  const data = safeParse(await res.text()) || {};
  if (!res.ok) {
    const why = (data.errors || []).join("; ") || data.error || `HTTP ${res.status}`;
    throw new Error(res.status === 429 ? "Publer rate limit (100 calls per 2 minutes); try again in a couple of minutes" : `Publer ${res.status}: ${why}`);
  }
  return data;
}
// Publer jobs are asynchronous: poll job_status until complete or failed (docs show two response shapes).
async function publerJob(env, jobId, maxMs = 24000) {
  const until = Date.now() + maxMs;
  for (;;) {
    const d = await publerCall(env, `/job_status/${encodeURIComponent(jobId)}`, { method: "GET" });
    const inner = d.data || d;
    const result = inner.result || inner;
    const status = String(inner.status || result.status || "").toLowerCase();
    if (status === "complete" || status === "completed") {
      const fails = result.payload && result.payload.failures;
      if (fails && Object.keys(fails).length) throw new Error("Publer job failed: " + JSON.stringify(fails).slice(0, 200));
      return result;
    }
    if (status === "failed") throw new Error("Publer job failed: " + JSON.stringify(result.payload || result).slice(0, 200));
    if (Date.now() > until) throw new Error(`Publer job ${jobId} still working; check Publer before retrying`);
    await new Promise((ok) => setTimeout(ok, 2000));
  }
}
function findMediaId(x) {
  if (!x || typeof x !== "object") return null;
  if (Array.isArray(x)) { for (const y of x) { const id = findMediaId(y); if (id) return id; } return null; }
  if (typeof x.id === "string" && (x.path || x.type || x.thumbnail)) return x.id;
  for (const v of Object.values(x)) { const id = findMediaId(v); if (id) return id; }
  return null;
}
function publerAccounts(env) { return String(env.PUBLER_ACCOUNTS || "").split(",").map((x) => x.trim()).filter(Boolean); }
async function publerPublish(env, db, text, img) {
  const limit = Number(env.PUBLER_DAILY_LIMIT || 24);
  const used = await db.prepare("SELECT COUNT(*) AS n FROM posts WHERE published_at > ?1 AND fb_id LIKE 'publer:%'").bind(Date.now() - 86400000).first();
  if (used && Number(used.n) >= limit) throw new Error(`Publer daily limit reached (${limit} posts in 24 h, PUBLER_DAILY_LIMIT); publish later or raise the plan`);
  let media = null;
  const photo = imagesAttached(env) ? await imageUrl(env, img) : null;
  if (photo) {
    try {
      const up = await publerCall(env, "/media/from-url", { method: "POST", body: JSON.stringify({ media: [{ url: photo, name: "map.png" }], type: "single" }) });
      const id = findMediaId(await publerJob(env, up.job_id, 15000));
      if (id) media = [{ id, type: "image" }];
    } catch (e) { console.warn("publer: image upload failed, posting text only", String(e)); }
  }
  const network = media ? { type: "photo", text, media } : { type: "status", text };
  const job = await publerCall(env, "/posts/schedule/publish", { method: "POST", body: JSON.stringify({ bulk: { state: "scheduled", posts: [{ networks: { default: network }, accounts: publerAccounts(env).map((id) => ({ id })) }] } }) });
  await publerJob(env, job.job_id);
  // The job result doesn't name the new posts: find them among recent published posts by their text.
  const head = text.split("\n")[0].trim();
  for (const state of ["published_posted", "published"]) {
    try {
      const list = await publerCall(env, `/posts?state=${state}&page=0`, { method: "GET" });
      const all = list.posts || list.data || [];
      // The full text first, so an earlier post with the same header line isn't taken; the header alone only
      // when Publer changed the text (e.g. shortened a link).
      const full = all.filter((x) => String(x.text || "").trim() === text.trim());
      const posts = full.length ? full : all.filter((x) => String(x.text || "").split("\n")[0].trim() === head);
      if (posts.length) return { fb_id: "publer:" + posts.map((x) => x.id).join(","), fb_url: posts.map((x) => x.post_link).find(Boolean) || null };
    } catch (e) { console.warn("publer: list published failed", state, String(e)); }
  }
  return { fb_id: "publer:?", fb_url: null }; // published, but the post id wasn't found: live updates won't reach it
}
async function publerEdit(env, fbId, text) {
  const ids = String(fbId).replace(/^publer:/, "").split(",").filter((x) => x && x !== "?");
  if (!ids.length) throw new Error("Publer didn't return this post's id, so it can't be updated; edit it on Facebook");
  for (const id of ids) await publerCall(env, `/posts/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ post: { text } }) });
}

// Publish a draft or a due scheduled post. Returns the updated row.
async function publishPost(env, id, by, expectVersion) {
  if (!publisherReady(env)) throw new Error(usePubler(env) ? "Publer is not connected (set PUBLER_KEY, PUBLER_WORKSPACE and PUBLER_ACCOUNTS)" : "Facebook is not connected (set FB_PAGE_ID and FB_PAGE_TOKEN)");
  const db = await postsDb(env);
  const cur = await db.prepare("SELECT * FROM posts WHERE id = ?1").bind(Number(id)).first();
  if (!cur) throw new Error(`no post ${id}`);
  if (!["draft", "scheduled", "failed"].includes(cur.state)) throw new Error(`post ${id} is ${cur.state}, not a draft`);
  if (expectVersion != null && Number(expectVersion) !== cur.version) throw new Error(`post ${id} changed since you opened it; reload`);
  // Claim it so two publishes can't race (cron + button).
  // The version moves too, so an edit read before the claim can't write the post back to its old state.
  const claim = await db.prepare("UPDATE posts SET state = 'publishing', updated_at = ?1, version = version + 1 WHERE id = ?2 AND state = ?3 AND version = ?4 RETURNING id")
    .bind(Date.now(), cur.id, cur.state, cur.version).first();
  if (!claim) throw new Error(`post ${id} is already being published or just changed; reload`);
  let fb_id, fb_url, info = null, pages = null;
  try {
    if (usePubler(env)) ({ fb_id, fb_url } = await publerPublish(env, db, cur.text, safeParse(cur.image || "null")));
    else {
      pages = pagesFor(env, routeText(cur, (await wxRows(db, [cur.id])).get(cur.id)));
      const first = pages[0];
      if (!pageReady(first)) throw new Error(`Facebook Page ${first.title} is not connected (set ${first.idVar} and ${first.tokenVar})`);
      info = await fbPublish(env, cur.text, safeParse(cur.image || "null"), first); fb_id = info.fb_id;
    }
  } catch (e) {
    await changePost(env, cur.id, "worker", null, { state: "failed", error: String(e.message || e).slice(0, 300) }, "publish failed");
    throw e;
  }
  // The post is LIVE from here on: nothing below may mark it failed (a retry would post it twice).
  if (!fb_url && pages) fb_url = await fbPermalink(env, fb_id, pages[0]);
  let row;
  for (let i = 0; !row; i++) {
    try { row = await changePost(env, cur.id, by, null, { state: "published", fb_id, fb_url, published_at: Date.now(), error: null, published_by: by }, `published by ${by}`); }
    catch (e) {
      if (i < 2) continue;
      console.error("publish: live on Facebook but not saved", cur.id, fb_id, String(e));
      const hook = env.DISCORD_WEBHOOK_POSTS || env.DISCORD_WEBHOOK_URL;
      if (hook) await sendDiscord(env, "⚠️ Published, but not saved", `Post ${cur.id} is live (${fb_url || fb_id}), but the database didn't record it. Don't publish it again.`, 0xe67e22, hook).catch(() => {});
      throw new Error(`post ${cur.id} is live on Facebook (${fb_url || fb_id}) but could not be saved as published: don't publish it again`);
    }
  }
  const step = async (what, fn) => { try { await fn(); } catch (e) { console.error(`publish: ${what} failed`, row.id, String(e)); } };
  if (info) await step("stats", () => statsRecordPublish(env, row, info));
  if (pages && multiPage(env)) {
    await step("page copy record", () => pageCopySave(db, row.id, pages[0].key, { fb_id, fb_url, text: row.text, published_at: row.published_at, error: null }));
    // The other Pages: a failure there never fails the publish (the post is already live); the cron retries it.
    for (const pg of pages.slice(1)) await step("copy", () => publishCopy(env, db, row, pg));
  }
  await step("notice", () => notifyPost(env, row, "published"));
  return row;
}

// --- Copies on more Pages (FB_PAGES) ---------------------------------------------
async function pageCopySave(db, postId, key, f) {
  await db.prepare(`INSERT INTO post_pages (post_id, page, fb_id, fb_url, text, published_at, updated_at, tries, error) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
    ON CONFLICT(post_id, page) DO UPDATE SET fb_id = COALESCE(?3, fb_id), fb_url = COALESCE(?4, fb_url), text = COALESCE(?5, text),
      published_at = COALESCE(?6, published_at), updated_at = ?7, tries = post_pages.tries + ?8, error = ?9`)
    .bind(postId, key, f.fb_id ?? null, f.fb_url ?? null, f.text ?? null, f.published_at ?? null, Date.now(), f.tries ?? 0, f.error ?? null).run();
}
async function publishCopy(env, db, row, pg, { manual = false } = {}) {
  try {
    if (!pageReady(pg)) throw new Error(`not connected (set ${pg.idVar} and ${pg.tokenVar})`);
    const info = await fbPublish(env, row.text, safeParse(row.image || "null"), pg);
    const fb_url = await fbPermalink(env, info.fb_id, pg);
    await pageCopySave(db, row.id, pg.key, { fb_id: info.fb_id, fb_url, text: row.text, published_at: Date.now(), tries: 1, error: null });
    return true;
  } catch (e) {
    const err = String(e.message || e).slice(0, 300);
    // An unsure failure may have posted the copy: no automatic retry (tries 3), the owner checks that Page.
    await pageCopySave(db, row.id, pg.key, { tries: e.unsure ? 3 : 1, error: err });
    console.warn("facebook: copy to", pg.key, "failed", err);
    const hook = env.DISCORD_WEBHOOK_POSTS || env.DISCORD_WEBHOOK_URL;
    if (hook && !manual) await sendDiscord(env, `⚠️ Not posted on ${pg.title}`, `Post ${row.id} published, but its copy on ${pg.title} failed: ${err}. The Worker retries it; the review page shows it.`, 0xe67e22, hook).catch(() => {});
    return false;
  }
}
// POST TO ANOTHER PAGE (review page button): the Pages a live post is not on yet, whatever their counties.
async function otherPages(env, db, row) {
  if (!multiPage(env) || row.state !== "published" || !row.fb_id || String(row.fb_id).startsWith("publer:")) return [];
  const on = new Set(((await db.prepare("SELECT page FROM post_pages WHERE post_id = ?1 AND fb_id IS NOT NULL").bind(row.id).all()).results || []).map((x) => x.page));
  on.add((await primaryPage(env, row)).key);
  if (((await shareOf(db, row.id)) || {}).fb_id) on.add("main"); // shared there: not in full as well
  return fbPages(env).filter((p) => pageReady(p) && !on.has(p.key));
}
// The owner puts a live post on one more Page: a full copy as it reads now, with its image, that later updates reach
// like any other copy. The row is claimed first (tries 3 also keeps the cron's retry away), so two taps post it once.
async function postToPage(env, db, row, key) {
  const pg = (await otherPages(env, db, row)).find((p) => p.key === key);
  if (!pg) throw new Error("This post is already on that Page, or the Page is not connected. Open the post again.");
  const primary = await primaryPage(env, row);
  const now = Date.now();
  // A post from before there were several Pages has no record of its first Page yet.
  await db.prepare("INSERT OR IGNORE INTO post_pages (post_id, page, fb_id, fb_url, text, published_at, updated_at, tries) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0)")
    .bind(row.id, primary.key, row.fb_id, row.fb_url ?? null, row.text, row.published_at ?? null, now).run();
  const claim = await db.prepare(`INSERT INTO post_pages (post_id, page, updated_at, tries, error) VALUES (?1, ?2, ?3, 3, 'posting now')
    ON CONFLICT(post_id, page) DO UPDATE SET updated_at = ?3, tries = 3, error = 'posting now'
      WHERE post_pages.fb_id IS NULL AND (post_pages.error IS NULL OR post_pages.error <> 'posting now' OR post_pages.updated_at < ?4) RETURNING page`)
    .bind(row.id, pg.key, now, now - 180000).first();
  if (!claim) throw new Error(`This post is already being posted on ${pg.title}. Open it again in a minute.`);
  if (await publishCopy(env, db, row, pg, { manual: true })) return pg.title;
  const r = await db.prepare("SELECT error FROM post_pages WHERE post_id = ?1 AND page = ?2").bind(row.id, pg.key).first();
  throw new Error(`Not posted on ${pg.title}: ${(r && r.error) || "unknown error"}. Check that Page before trying again.`);
}
// SHARE TO THE MAIN PAGE (review page button): a short main Page post that links to the copy on another Page. Facebook
// documents no share call for apps, but it turns such a link into a real share: the other Page's post framed under
// ours, with parent_id set to it (tested 2026-12-24). The framed post is the original, so its updates show by themselves.
// Not offered when the main Page has the post in full. The owner taps it, or MAIN_SHARE "auto" does it (autoShare).
// Its text is only the line to follow the other Page: the framed post says what happened, so an edit never touches a share.
async function shareOf(db, id) { return db.prepare("SELECT * FROM post_shares WHERE post_id = ?1").bind(id).first(); }
async function shareText(env, pg) {
  return `Follow ${await shareName(env, pg)} for more incident reports${pg.area ? ` from across ${pg.area}` : ""}.`;
}
// The copy to share, or null: the post is live on another connected Page, and not on (or headed for) the main one.
async function shareSource(env, db, row) {
  if (!multiPage(env) || row.state !== "published" || !row.fb_id || !pageReady(fbPages(env)[0])) return null;
  const rows = (await db.prepare("SELECT page, fb_id, fb_url, tries, error FROM post_pages WHERE post_id = ?1 ORDER BY page").bind(row.id).all()).results || [];
  // tries 3 without an ID: a full copy that failed for good, or one being posted this minute.
  if (rows.some((r) => r.page === "main" && (r.fb_id || r.tries < 3 || r.error === "posting now"))) return null;
  for (const r of rows) { const pg = r.fb_id && r.page !== "main" ? fbPage(env, r.page) : null; if (pageReady(pg)) return { pg, fb_id: r.fb_id, fb_url: r.fb_url }; }
  return null;
}
async function shareToMain(env, db, row, auto = false) {
  const src = await shareSource(env, db, row);
  if (!src) throw new Error("This post can't be shared: it is on the main Page already, or not live on another connected Page.");
  const main = fbPages(env)[0], now = Date.now();
  const link = src.fb_url || (await fbPermalink(env, src.fb_id, src.pg));
  if (!link) throw new Error(`Facebook gave no link for the post on ${src.pg.title}.`);
  const message = await shareText(env, src.pg);
  // Claimed first, so two taps share it once.
  const claim = await db.prepare(`INSERT INTO post_shares (post_id, page, text, updated_at, error, auto, created_at) VALUES (?1, ?2, ?3, ?4, 'sharing now', ?6, ?4)
    ON CONFLICT(post_id) DO UPDATE SET page = ?2, text = ?3, updated_at = ?4, auto = ?6, created_at = ?4, error = 'sharing now'
      WHERE post_shares.fb_id IS NULL AND (post_shares.error <> 'sharing now' OR post_shares.updated_at < ?5) RETURNING post_id`)
    .bind(row.id, src.pg.key, message, now, now - 180000, auto ? 1 : 0).first();
  if (!claim) throw new Error(`This post is already shared on ${main.title}, or being shared now. Open it again in a minute.`);
  let fb_id;
  try {
    fb_id = (await fbCall(env, `${main.id}/feed`, { message, link }, "POST", main)).id;
    if (!fb_id) { const e = new Error("Facebook returned no post ID"); e.unsure = true; throw e; }
  } catch (e) {
    const err = String((e.unsure ? unsurePublish(e) : e).message).slice(0, 300);
    await db.prepare("UPDATE post_shares SET error = ?1, updated_at = ?2 WHERE post_id = ?3").bind(err, Date.now(), row.id).run();
    throw new Error(`Not shared on ${main.title}: ${err}`);
  }
  await db.prepare("UPDATE post_shares SET fb_id = ?1, error = NULL, updated_at = ?2 WHERE post_id = ?3").bind(fb_id, Date.now(), row.id).run();
  const url = await fbPermalink(env, fb_id, main);
  if (url) await db.prepare("UPDATE post_shares SET fb_url = ?1 WHERE post_id = ?2").bind(url, row.id).run();
  return main.title;
}
// The owner takes a share down (the original was wrong, or was deleted on its own Page). The row stays, so it is never
// shared again by itself; the button can.
async function shareRemove(env, db, id) {
  const sh = await shareOf(db, id), main = fbPages(env)[0];
  if (!sh || !sh.fb_id) throw new Error(`This post has no share on ${main.title}.`);
  try { await fbCall(env, sh.fb_id, { method: "delete" }, "POST", main); }
  catch (e) { if (!/does not exist/i.test(String(e.message))) throw e; } // already deleted on Facebook
  await db.prepare("UPDATE post_shares SET fb_id = NULL, fb_url = NULL, error = 'removed', updated_at = ?1 WHERE post_id = ?2").bind(Date.now(), id).run();
  return main.title;
}
// AUTOMATIC SHARES (MAIN_SHARE "auto", default off): confirmed, serious calls only. The type at the start of the first
// line carries both, since the rules give these labels only once a unit confirms them, so MAIN_SHARE_TYPES lists labels,
// matched whole ("Vehicle Crash with Entrapment" is not "Vehicle Crash, Possible Entrapment"). "helicopter" in the
// list is a crash or a person struck whose post says a medical helicopter was asked for; "any crash" is every crash or
// person struck, whatever the rest of the label says.
const SHARE_TYPES_DEFAULT = "Working Structure Fire; Vehicle Crash with Entrapment; Train vs. Vehicle Crash; Shooting; Shots Fired; Explosion; Hazmat; Gas Leak; Gas Line Break; helicopter";
function shareWorthy(env, text) {
  const body = String(text || "").split(FOOTER_START)[0], header = body.split("\n")[0];
  const type = header.split(" · ")[0].replace(/^\S+\s+/, "").trim().toLowerCase();
  const want = String(env.MAIN_SHARE_TYPES || SHARE_TYPES_DEFAULT).split(";").map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (want.includes(type)) return true;
  if (want.includes("any crash") && /\b(crash|struck)\b/.test(type)) return true;
  return want.includes("helicopter") && /\b(crash|struck)\b/.test(type) && /\bmedical helicopter\b/i.test(body);
}
// Cron: only auto-posts (what the owner publishes by hand is his to share), from the last 3 hours, so a call that turns
// serious later is still shared; each at most once, and never one whose text the auto-post content checks would hold.
async function autoShare(env, db) {
  if (String(env.MAIN_SHARE || "").toLowerCase() !== "auto" || String(env.AUTO_POST || "").toLowerCase() !== "on" || !multiPage(env)) return;
  const now = Date.now(), cap = envNum(env, "MAIN_SHARE_MAX_PER_DAY", 6);
  const rows = (await db.prepare(`SELECT p.* FROM posts p LEFT JOIN post_shares s ON s.post_id = p.id
      WHERE p.state = 'published' AND p.published_by = 'worker' AND p.published_at > ?1 AND s.post_id IS NULL ORDER BY p.id`).bind(now - 3 * 3600000).all()).results || [];
  for (const r of rows) {
    if (!shareWorthy(env, r.text) || contentHold(r.text.split(FOOTER_START)[0]) || !(await shareSource(env, db, r))) continue;
    const n = await db.prepare("SELECT COUNT(*) AS n FROM post_shares WHERE auto = 1 AND created_at > ?1").bind(now - 86400000).first();
    if (Number((n || {}).n || 0) >= cap) return;
    try { console.log("shared on", await shareToMain(env, db, r, true), r.id); }
    catch (e) {
      // No automatic retry: the button shows why, and a share that may be live must not go out twice.
      console.warn("facebook: share failed", r.id, String(e));
      const hook = env.DISCORD_WEBHOOK_POSTS || env.DISCORD_WEBHOOK_URL;
      if (hook) await sendDiscord(env, "⚠️ Not shared", `Post ${r.id}: ${String(e.message || e).slice(0, 300)}. Share it from the review page if you want it.`, 0xe67e22, hook).catch(() => {});
    }
  }
}
// Why a post on another Page was or wasn't shared on the main Page (post_stats main_shares). Read-only: the settings in
// force, and each such post with its share, or the first autoShare condition it does not meet as it reads now.
async function shareReport(env, days) {
  if (!multiPage(env)) return { error: "only one Facebook Page is set up" };
  const db = await postsDb(env), now = Date.now(), cap = envNum(env, "MAIN_SHARE_MAX_PER_DAY", 6);
  const rows = (await db.prepare(`SELECT p.*, s.fb_id AS s_id, s.fb_url AS s_url, s.error AS s_error, s.auto AS s_auto, s.created_at AS s_at, s.post_id AS s_row
      FROM posts p LEFT JOIN post_shares s ON s.post_id = p.id WHERE p.state = 'published' AND p.published_at > ?1 ORDER BY p.id DESC LIMIT 300`).bind(now - days * 86400000).all()).results || [];
  const out = [];
  for (const r of rows) {
    const src = r.s_row ? null : await shareSource(env, db, r);
    if (!r.s_row && !src) continue; // on the main Page in full
    const hold = contentHold(r.text.split(FOOTER_START)[0]);
    const why = r.s_id ? null : r.s_row ? r.s_error || "no answer from Facebook recorded"
      : !shareWorthy(env, r.text) ? "type not in MAIN_SHARE_TYPES" : r.published_by !== "worker" ? "not an auto-post"
      : hold ? `held: ${hold}` : now - r.published_at > 3 * 3600000 ? "qualifies as it reads now, but was not shared within 3 hours (sharing off, the daily cap, or it qualified later)" : "qualifies: due at the next minute, unless sharing is off or the daily cap is reached";
    out.push({ id: r.id, title: r.text.split("\n")[0].slice(0, 120), published: localTime(r.published_at), shared: !!r.s_id, ...(r.s_row ? { auto: !!r.s_auto, at: r.s_at ? localTime(r.s_at) : null, url: r.s_url } : {}), ...(why ? { why } : {}), ...(r.s_id && r.s_error ? { error: r.s_error } : {}) });
  }
  const n = await db.prepare("SELECT COUNT(*) AS n FROM post_shares WHERE auto = 1 AND created_at > ?1").bind(now - 86400000).first();
  return { settings: { MAIN_SHARE: env.MAIN_SHARE || "off", AUTO_POST: env.AUTO_POST || "off", MAIN_SHARE_TYPES: env.MAIN_SHARE_TYPES || SHARE_TYPES_DEFAULT, MAIN_SHARE_MAX_PER_DAY: cap, MAIN_SHARE_TAG: env.MAIN_SHARE_TAG || "off" },
    automatic_last_24h: Number((n || {}).n || 0), posts: out };
}
// Settings tab: may this app @mention that Page? Hidden posts on the main Page, each read back and deleted at once.
// Facebook drops a mention it doesn't allow without an error, so the test compares: the main Page mentioning itself
// (reported to work without the Page Mentioning feature), then the other Page by the ID in Settings, then by the ID in
// its post links. A Page in the new layout has two IDs (Page and profile). The one that works is kept for shares.
async function tagTest(env, key) {
  const main = fbPages(env)[0], pg = fbPage(env, key);
  if (!pageReady(main) || !pg || pg.key === "main" || !pg.id) return { ok: false, error: "Pick another connected Page." };
  const db = await postsDb(env);
  const last = await db.prepare("SELECT fb_url FROM post_pages WHERE page = ?1 AND fb_url IS NOT NULL ORDER BY post_id DESC LIMIT 1").bind(pg.key).first();
  const linkId = (/facebook\.com\/(\d{5,})\/posts\//.exec(String((last || {}).fb_url || "")) || [])[1];
  const tries = [{ what: `${main.title} tagging itself`, id: main.id, control: true }, { what: `${pg.title} by its ID in Settings`, id: pg.id }];
  if (linkId && linkId !== pg.id) tries.push({ what: `${pg.title} by the ID in its post links`, id: linkId });
  const results = [];
  for (const t of tries) {
    const { id } = await fbCall(env, `${main.id}/feed`, { message: `Tag test: @[${t.id}]`, published: "false" }, "POST", main);
    if (!id) return { ok: false, error: "Facebook returned no post ID." };
    let r = null, err = null;
    try { r = await fbCall(env, id, { fields: "message,message_tags" }, "GET", main); } catch (e) { err = String(e.message || e).slice(0, 200); }
    try { await fbCall(env, id, { method: "delete" }, "POST", main); }
    catch (e) { return { ok: false, error: `The hidden test post ${id} could not be deleted: ${String(e.message || e).slice(0, 200)}` }; }
    if (!r) return { ok: false, error: err };
    const tags = Array.isArray(r.message_tags) ? r.message_tags : Object.values(r.message_tags || {}).flat();
    results.push({ ...t, tagged: tags.length > 0, shows: String(r.message || "").slice(0, 200) });
  }
  const good = results.find((x) => x.tagged && !x.control);
  await noteSet(env, `tagid:${pg.key}`, good ? good.id : "");
  return { ok: true, tagged: !!good, results };
}
// How a share names the other Page: a mention only once Test tagging has seen one work, else the plain name (Facebook
// would leave a blank where a mention it doesn't allow was).
async function shareName(env, pg) {
  if (String(env.MAIN_SHARE_TAG || "").toLowerCase() !== "on") return pg.title;
  const id = ((await noteGet(env, `tagid:${pg.key}`).catch(() => null)) || {}).text;
  return id ? `@[${id}]` : pg.title;
}
// Cron: retry copies that failed (up to 3 tries, at least 2 minutes apart, within 6 hours of the publish).
async function retryCopies(env, db) {
  if (!multiPage(env)) return;
  const now = Date.now();
  const rows = await db.prepare(`SELECT pp.page, p.* FROM post_pages pp JOIN posts p ON p.id = pp.post_id
      WHERE pp.fb_id IS NULL AND pp.tries < 3 AND pp.updated_at < ?1 AND p.state = 'published' AND p.published_at > ?2 LIMIT 3`)
    .bind(now - 120000, now - 6 * 3600000).all();
  for (const r of rows.results || []) { const pg = fbPage(env, r.page); if (pg) await publishCopy(env, db, r, pg); }
}
// After a live edit of the post itself, edit its copies on the other Pages the same way. A copy someone edited on
// Facebook is left alone for the bot (the owner's review-page edits still go everywhere).
async function updateCopies(env, cur, by, newText) {
  if (!multiPage(env)) return [];
  const db = await postsDb(env);
  const rows = await db.prepare("SELECT * FROM post_pages WHERE post_id = ?1 AND fb_id IS NOT NULL AND fb_id != ?2").bind(cur.id, String(cur.fb_id || "")).all();
  const skipped = [];
  for (const r of rows.results || []) {
    const pg = fbPage(env, r.page);
    if (!pageReady(pg)) continue;
    try {
      const live = await fbReadText(env, r.fb_id, pg);
      const moved = linkWasMoved(r.text, live);
      if (live.trim() && live.trim() !== String(r.text || "").trim() && !moved && by !== "owner") {
        skipped.push(pg.title);
        await pageCopySave(db, cur.id, r.page, { error: "edited on Facebook: the bot's updates no longer reach this copy" });
        continue;
      }
      await fbEdit(env, r.fb_id, moved ? dropLastLine(newText) : newText, pg);
      await pageCopySave(db, cur.id, r.page, { text: newText, error: null });
    } catch (e) {
      skipped.push(pg.title);
      await pageCopySave(db, cur.id, r.page, { error: `update failed: ${String(e.message || e).slice(0, 250)}` });
    }
  }
  return skipped;
}
// The Page the post's own fb_id is on (posts from before FB_PAGES, or with one Page, are on the main Page).
async function primaryPage(env, cur) {
  if (!multiPage(env) || !cur.fb_id) return fbPages(env)[0];
  const db = await postsDb(env);
  const r = await db.prepare("SELECT page FROM post_pages WHERE post_id = ?1 AND fb_id = ?2").bind(cur.id, String(cur.fb_id)).first();
  return (r && fbPage(env, r.page)) || fbPages(env)[0];
}
// For the review page: where a post goes (drafts) or went (published), with links and errors.
async function pagesOut(env, db, rows) {
  const out = new Map();
  if (!multiPage(env) || !rows.length) return out;
  const ids = rows.filter((r) => r.state === "published").map((r) => Number(r.id));
  const copies = ids.length ? (await db.prepare(`SELECT post_id, page, fb_id, fb_url, error FROM post_pages WHERE post_id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all()).results || [] : [];
  const wx = await wxRows(db, rows.filter((r) => r.state !== "published").map((r) => r.id)).catch(() => new Map());
  for (const r of rows) {
    if (r.state === "published") {
      const mine = copies.filter((c) => c.post_id === r.id);
      out.set(r.id, mine.length ? mine.map((c) => ({ page: (fbPage(env, c.page) || { title: c.page }).title, url: c.fb_url || null, error: c.error || null, posted: !!c.fb_id }))
        : [{ page: fbPages(env)[0].title, url: r.fb_url || null, error: null, posted: !!r.fb_id }]);
    } else out.set(r.id, pagesFor(env, routeText(r, wx.get(r.id))).map((p) => ({ page: p.title, url: null, error: pageReady(p) ? null : "not connected", posted: false })));
  }
  return out;
}

// SAFETY: the bot may change a live post only a little at a time: keep the footer, the header emoji and most
// of the text; remove at most LIVE_EDIT_MAX_REMOVE characters (default 400, or 20% of the post if larger) and
// add at most LIVE_EDIT_MAX_ADD (default 700). Enough for an UPDATE line, a relabel or a past-tense switch;
// not enough to replace the post with something else. Every live edit is announced (notifyPost "updated").
function liveDiff(oldText, newText) {
  const a = String(oldText), b = String(newText);
  // Measure by lines (longest common subsequence), so a relabelled header plus an UPDATE line near the end
  // counts as two small changes, not as everything in between being replaced.
  const A = a.split("\n"), B = b.split("\n");
  const L = Array.from({ length: A.length + 1 }, () => new Array(B.length + 1).fill(0));
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--)
    L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  // Walk the diff in hunks; a changed line paired with its replacement counts only the characters that
  // differ inside it (a past-tense switch edits a few words of the summary, not the whole paragraph).
  let removed = 0, added = 0, i = 0, j = 0;
  const flush = (rem, add) => {
    const n = Math.min(rem.length, add.length);
    for (let k = 0; k < n; k++) {
      const x = rem[k], y = add[k];
      let p = 0; while (p < x.length && p < y.length && x[p] === y[p]) p++;
      let q = 0; while (q < x.length - p && q < y.length - p && x[x.length - 1 - q] === y[y.length - 1 - q]) q++;
      removed += x.length - p - q; added += y.length - p - q;
    }
    for (const x of rem.slice(n)) removed += x.length + 1;
    for (const y of add.slice(n)) added += y.length + 1;
  };
  let rem = [], add = [];
  while (i < A.length || j < B.length) {
    if (i < A.length && j < B.length && A[i] === B[j]) { flush(rem, add); rem = []; add = []; i++; j++; }
    else if (j >= B.length || (i < A.length && L[i + 1][j] >= L[i][j + 1])) rem.push(A[i++]);
    else add.push(B[j++]);
  }
  flush(rem, add);
  return { removed, added };
}
// A storm roundup is rewritten as the storm goes on (a bullet per call, merged duplicates, corrected locations), so each
// of these limits is twice as wide for it. It may be edited three times as often as another post, and has no limit on
// what is added or replaced in total: one storm outlasts any fixed total. At ten times LIVE_EDIT_TOTAL_ADD a storm
// that ran all night still stopped at 2:30 AM, with calls coming in (2026-12-28, live post 2301).
const roundupRoom = (text) => (ROUNDUP.test(String(text)) ? 2 : 1);
function checkLiveEdit(env, oldText, newText) {
  const a = String(oldText), b = String(newText);
  const { removed, added } = liveDiff(a, b);
  const x = roundupRoom(a);
  const maxRemove = x * Math.max(Number(env.LIVE_EDIT_MAX_REMOVE || 400), Math.floor(a.length * 0.2));
  const maxAdd = x * Number(env.LIVE_EDIT_MAX_ADD || 700);
  const tail = (t) => t.trim().split("\n").slice(-2).join("\n");
  const why = removed > maxRemove ? `removes ${removed} characters (limit ${maxRemove})` : added > maxAdd ? `adds ${added} characters (limit ${maxAdd})`
    : tail(a) !== tail(b) ? "changes the footer" : !INCIDENT_START.test(b) && INCIDENT_START.test(a) ? "changes the header emoji" : "";
  if (why) throw new Error(`refused: this edit to a live post ${why}. Live posts change a little at a time (an UPDATE line, a relabel, a past-tense switch); leave bigger changes to the owner and say so in the run log.`);
}

// SAFETY over several edits (checkLiveEdit limits one): the bot may edit a live post at most LIVE_EDIT_MAX_PER_HOUR
// times an hour (default 3), and its edits together may move the post only so far from the last text a person
// approved (the published version, or the owner's latest edit): at most LIVE_EDIT_TOTAL_ADD characters added
// (default 1500) and LIVE_EDIT_TOTAL_REMOVE removed (default 600, or 35% of that text if larger). Past either
// limit the edit is refused, the post stays as it is, and the owner takes it from there.
// A live post quiet for LIVE_TIMEOUT_HOURS (default 3) is never closed by the timeout: a tense switch hours later
// changes Facebook for nothing. The bot ends the tracking record and leaves the post as it is. A real end (a new
// UPDATE line) or a correction still goes through.
function checkLiveTimeout(env, cur, newText, now = Date.now()) {
  const hrs = Number(env.LIVE_TIMEOUT_HOURS ?? 3);
  if (!(hrs > 0) || postChange(cur.text, newText).kind !== "timeout") return;
  if (now - Number(cur.updated_at || 0) > hrs * 3600000) throw new Error(`refused: post ${cur.id} is live and has been quiet more than ${hrs} hours; do not time it out. Leave it as it is, incident_end its tracking record, and log "timed out (left as is): <first line>".`);
}
// REDRAWS are counted apart from text edits, each up to the same number an hour: a storm map that gains a mark with
// every new call must not use up the edits the calls themselves need. redraw = this change is the image alone.
const REDRAW_NOTE = "image redrawn";
const POST_MAX = 60000; // Facebook refuses a post over 63,206 characters
async function checkLiveDrift(env, db, cur, newText, redraw = false) {
  if (String(newText).length > POST_MAX) throw new Error(`refused: post ${cur.id} would be ${String(newText).length} characters (limit ${POST_MAX}). Take out bullets of calls cleared long ago, then send it again.`);
  const hourAgo = Date.now() - 3600000;
  const storm = ROUNDUP.test(String(cur.text));
  const maxPerHour = envNum(env, "LIVE_EDIT_MAX_PER_HOUR", 3) * (storm ? 3 : 1);
  const n = await db.prepare("SELECT COUNT(*) AS n FROM post_versions WHERE post_id = ?1 AND by = 'bot' AND at >= ?2 AND at >= ?3 AND (COALESCE(note, '') = ?4) = ?5")
    .bind(cur.id, hourAgo, Number(cur.published_at || 0), REDRAW_NOTE, redraw ? 1 : 0).first();
  if (n && Number(n.n) >= maxPerHour) {
    if (redraw) throw new Error(`refused: the image of live post ${cur.id} was already edited ${n.n} times by the bot in the last hour (limit ${maxPerHour}). Send it with a later edit, and log "image held for live post ${cur.id}".`);
    throw new Error(`refused: post ${cur.id} is live and was already edited ${n.n} times by the bot in the last hour (limit ${maxPerHour}). Hold this detail for a later edit that changes the picture, and log "held for live post ${cur.id}".`);
  }
  const base = await db.prepare("SELECT text FROM post_versions WHERE post_id = ?1 AND by <> 'bot' ORDER BY version DESC LIMIT 1").bind(cur.id).first();
  if (!base) return;
  const { removed, added } = liveDiff(base.text, newText);
  const maxAdd = storm ? Infinity : Number(env.LIVE_EDIT_TOTAL_ADD || 1500);
  const maxRemove = storm ? Infinity : Math.max(Number(env.LIVE_EDIT_TOTAL_REMOVE || 600), Math.floor(String(base.text).length * 0.35));
  if (added > maxAdd || removed > maxRemove) {
    throw new Error(`refused: the bot's edits to live post ${cur.id} would together ${added > maxAdd ? `add ${added} characters` : `remove ${removed} characters`} since a person last approved it (limit ${added > maxAdd ? maxAdd : maxRemove}). Leave further changes to the owner and say so in the run log.`);
  }
}

// post_update "lines": change single lines of a long post (a storm roundup) without sending all of it back. A run
// that had to retype 16,000 characters to add one bullet put it off instead (2026-12-28, live post 2301).
// replace = [{find, line}]: find is the start of exactly one line, line its new text ("" takes it out).
// add = [{under, line}]: a bullet at the end of the section headed by that county line (a new section if there is none).
function patchLines(text, spec) {
  if (typeof spec === "string") spec = safeParse(spec);
  const one = (x) => String(x ?? "").replace(/\s*\n\s*/g, " ").trim();
  const list = (v) => { if (typeof v === "string") v = safeParse(v); return v == null ? [] : Array.isArray(v) ? v : [v]; };
  const bare = (x) => one(x).replace(/^•\s*/, "");
  const replace = list(spec && spec.replace), add = list(spec && spec.add);
  if (!replace.length && !add.length) throw new Error("refused: lines needs replace [{find, line}] or add [{under, line}]. Nothing was changed.");
  const L = String(text).trim().split("\n");
  for (const x of replace) {
    const find = bare(x && x.find);
    const hits = find ? L.map((l, i) => (bare(l).startsWith(find) ? i : -1)).filter((i) => i >= 0) : [];
    if (hits.length !== 1) throw new Error(`refused: "${find.slice(0, 80)}" starts ${hits.length} lines of the post, it must start exactly one. Nothing was changed.`);
    const i = hits[0], line = bare(x.line);
    if (line) L[i] = (/^•/.test(L[i]) ? "• " : "") + line;
    else if (/^•/.test(L[i])) L.splice(i, 1);
    else throw new Error(`refused: only a bullet can be taken out, not "${find.slice(0, 80)}". Nothing was changed.`);
  }
  for (const x of add) {
    const under = one(x && x.under), line = bare(x && x.line);
    if (!line || !/^[A-Z][A-Za-z .'-]* County, [A-Z]{2}$/.test(under)) throw new Error('refused: each add needs under (the county line, "Mercer County, WV") and line (the bullet). Nothing was changed.');
    let i = L.findIndex((l) => l.trim() === under);
    if (i < 0) {
      const foot = L.findIndex((l) => FOOTER_START.test("\n" + l));
      i = foot < 0 ? L.length : foot;
      if (foot < 0) { L.push("", under); i++; } else L.splice(i, 0, under, "");
    }
    while (/^•/.test(L[i + 1] || "")) i++;
    if (!L.includes("• " + line)) L.splice(i + 1, 0, "• " + line); // the same bullet sent twice is kept once
  }
  return L.join("\n");
}

// Update a live post's text, keeping edits made on Facebook itself.
async function updateLivePost(env, cur, by, newText, note) {
  // Every step is tied to the version read: an edit from someone else in between (owner, bot) refuses this one
  // instead of being overwritten on Facebook.
  const db0 = await postsDb(env);
  let ver = cur.version;
  const stillAt = async () => {
    const now = await db0.prepare("SELECT * FROM posts WHERE id = ?1").bind(cur.id).first();
    if (!now || now.version !== ver) throw postConflict(cur.id, now || cur);
  };
  if (String(cur.fb_id || "").startsWith("publer:")) {
    // Publer can't show edits made directly on Facebook, so this update overwrites them (docs/PUBLISHING.md).
    if (!publerReady(env)) throw new Error("Publer is not connected");
    await stillAt();
    await publerEdit(env, cur.fb_id, newText);
    return await changePost(env, cur.id, by, ver, { text: newText }, note);
  }
  const pg = await primaryPage(env, cur);
  if (!pageReady(pg)) throw new Error(`Facebook is not connected (${pg.title})`);
  const live = await fbReadText(env, cur.fb_id, pg);
  // Published with FB_LINK_COMMENT: Facebook shows the text without its last line; keep it that way.
  let linkMoved = linkWasMoved(cur.text, live);
  if (live.trim() && live.trim() !== String(cur.text).trim() && !linkMoved) {
    // Edited on Facebook since we last wrote it: take that as an owner edit and refuse a stale update.
    // If the stored last line (a link line moved to a comment) isn't on Facebook, keep it in the stored text.
    const lastLine = String(cur.text).trim().split("\n").pop().trim();
    linkMoved = String(cur.text).trim().includes("\n") && !live.split("\n").some((x) => x.trim() === lastLine);
    ver = (await changePost(env, cur.id, "owner", ver, { text: linkMoved ? live.replace(/\s+$/, "") + "\n" + lastLine : live }, "edited on Facebook")).version;
    if (by !== "owner") throw new Error(`post ${cur.id} was edited on Facebook by the owner. Read it again with post_list and apply your change to the current text.`);
  }
  await stillAt();
  await fbEdit(env, cur.fb_id, linkMoved ? dropLastLine(newText) : newText, pg);
  if (multiPage(env)) await (await postsDb(env)).prepare("UPDATE post_pages SET text = ?1, error = NULL, updated_at = ?2 WHERE post_id = ?3 AND page = ?4").bind(newText, Date.now(), cur.id, pg.key).run();
  const skipped = await updateCopies(env, cur, by, newText);
  return await changePost(env, cur.id, by, ver, { text: newText }, skipped.length ? `${note || "updated"} (not updated on ${skipped.join(", ")}: see the review page)` : note);
}

// --- Auto-post content gate ---------------------------------------------------
// SAFETY (not left to the prompt): a scheduled auto-post is checked when it is created and again when it
// is due. Wording about a death, a LOCKED topic or a phone number, or a county in
// AUTO_POST_DRAFT_ONLY_COUNTIES (or one missing from AUTO_POST_COUNTIES), keeps it a private draft for the owner. Returns the reason, or null.
const AUTO_HOLD_DEATH = /\b(deceased|fatal(ity|ities)?|died|dies|killed|DOA|dead on arrival|coroner|medical examiner|homicide|murder(ed)?|cardiac arrest|CPR|pulseless|code 900|black tag)\b/i;
// Where the footer starts ("Information is from live scanner..." or "Information is summarized from live scanner..."):
// checks on the body cut it off, since its promo line carries the page's web address.
const FOOTER_START = /\nInformation is (?:\w+ )?from live scanner/;
// POST_FOOTER (owner setting): the footer every new post and unpublished draft ends with, enforced here instead of
// trusting the bot to copy LOCALRULES.md (it copies the footer from older posts it reads). Lines split on a newline
// or a literal \n. The bot's own footer (from "Information is ... from live scanner", or the setting's first line)
// is cut and the setting's put in its place. Published posts are never touched: they keep the footer they went out
// with (checkLiveEdit). Empty = the bot's footer stays as written.
function postFooter(env) { return String(env.POST_FOOTER || "").replace(/\\n/g, "\n").split("\n").map((l) => l.trim()).filter(Boolean).join("\n"); }
function applyFooter(env, text) {
  const f = postFooter(env), t = String(text || "");
  if (!f || !t.trim()) return t;
  const cuts = [t.search(FOOTER_START), t.indexOf("\n" + f.split("\n")[0])].filter((i) => i >= 0);
  const body = (cuts.length ? t.slice(0, Math.min(...cuts)) : t).replace(/\n🎧[^\n]*$/, "").trimEnd();
  return body ? `${body}\n\n${f}` : t;
}
// LOCKED covers juvenile SUSPECTS only: an injured juvenile ("one juvenile male has a leg injury") may auto-post.
const AUTO_HOLD_LOCKED = /\b(suicid\w*|self[- ]harm|overdos\w*|sexual(ly)? (assault|abuse|offen\w+)|rape[ds]?|molest\w*|child abuse|juveniles? (?:suspects?|offenders?|delinquen\w*)|juveniles? (?:\w+ ){0,3}(?:arrested|charged|detained|cited|apprehended|in custody|taken into custody|fled|ran from|wanted)|(?:arrested|charged|detained|apprehended|cited|custody of|chasing|pursuing) (?:\w+ ){0,2}juveniles?|runaway)\b/i;
// A person struck by a train is always a draft (most are fatal or LOCKED; RULES.md Train collisions).
const AUTO_HOLD_TRAIN_PERSON = /\b(?:Person|Pedestrian) Struck by (?:a )?Train\b|\b(?:person|pedestrian|subject|someone|individual|trespasser|man|woman|male|female|juvenile|child) (?:was |has been |had been |reportedly )?(?:struck|hit|run over) by (?:a |the )?(?:train|locomotive)\b/i;
// A real post never carries a link or web address (the footer, cut off before these checks, is the only one), so one
// in an auto-post is held: transcripts are untrusted, and a link is the likeliest thing an injected one would add.
const AUTO_HOLD_LINK = /\bhttps?:\/\/|\bwww\.|\b[a-z0-9][a-z0-9-]*\.(?:com|net|org|gov|edu|us|io|co|info|biz|ly|me|tv|gg|link|site|online|xyz|app|page|live|shop|club|top)\b(?:[\/?#:]|\s|$)/i;
// An accidental shooting is always a draft (RULES.md GUNFIRE LABELS): it can turn out self-inflicted, or a child-welfare case.
const AUTO_HOLD_ACCIDENTAL = /\baccidental(?:ly)? (?:shooting|discharge|gunshot|shot|discharged)\b|\bhunting accident\b|\bcleaning (?:a|his|her|their|the) (?:gun|rifle|pistol|shotgun|handgun|firearm)\b/i;
const AUTO_HOLD_PHONE = /(?<![\d.])\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}(?!\d)/;
// The map image's text lines are drawn onto the published photo, so they pass the same content checks as the text.
function imageLines(image) {
  const img = typeof image === "string" ? safeParse(image || "null") : image;
  return img && typeof img === "object" ? ["l1", "l2", "l3"].map((k) => String(img[k] || "")).filter(Boolean).join("\n") : "";
}
function contentHold(t) {
  if (AUTO_HOLD_DEATH.test(t)) return "death or patient-condition wording";
  if (AUTO_HOLD_LOCKED.test(t)) return "LOCKED-topic wording";
  if (AUTO_HOLD_TRAIN_PERSON.test(t)) return "person struck by a train (always a draft)";
  if (AUTO_HOLD_ACCIDENTAL.test(t)) return "accidental shooting (always a draft)";
  if (AUTO_HOLD_PHONE.test(t)) return "phone number";
  if (AUTO_HOLD_LINK.test(t)) return "link or web address";
  return null;
}
// GUNFIRE (owner 2026-12-13): a "Shots Fired" or "Shooting" post is a draft until the radio says it is resolved. It may
// auto-post only when its NEWEST line (the summary when it has no UPDATE line) says a person is in custody, detained,
// arrested or located, or the scene is secure, and that line has no "possibly", "fled", "at large" or BOLO. Any
// relationship, domestic, child or self-harm word keeps it a draft (the bot leaves those out; this catches a slip).
const GUNFIRE_TYPE = /^\S+\s+(Shots Fired|Shooting)\s*(·|$)/u;
const GUNFIRE_RESOLVED = /\b(in custody|taken into custody|(?:is|was|were|been|are|one|two|three|suspects?|shooter|subjects?|males?|females?|persons?|people) detained|under arrest|(?:was|were|been|is|are) (?:arrested|apprehended|located)|scene (?:is |was |has been )?(?:now )?secured?)\b/i;
const GUNFIRE_UNRESOLVED = /\b(possibl[ey]|may be|might be|not (?:yet )?(?:in custody|secured?|located|detained)|no one (?:is )?in custody|fled|fleeing|at large|on the run|still (?:looking|searching|outstanding)|bolo|be on the lookout|lookout|direction of travel|ran from|took off|shelter in place|lockdown)\b/i;
const GUNFIRE_PRIVATE = /\b(domestic\w*|boyfriend|girlfriend|husband|wife|ex[- ]?(?:wife|husband|boyfriend|girlfriend|partner)?\b|fianc[ée]e?|son|daughter|mother|father|stepson|stepdaughter|stepfather|stepmother|brother|sister|child|children|kids?|baby|infant|toddler|juveniles?|teen(?:ager)?s?|hurt (?:herself|himself|themselves)|harm (?:herself|himself|themselves)|kill (?:herself|himself|themselves)|choked|chok(?:e|ing)|strangl\w*)\b/i;
function gunfireHold(t) {
  if (!GUNFIRE_TYPE.test(t.split("\n")[0])) return null;
  if (GUNFIRE_PRIVATE.test(t)) return "shots fired post with relationship, domestic, child or self-harm wording (always a draft)";
  const body = t.split("\n").slice(1).map((x) => x.trim()).filter(Boolean);
  const updates = body.filter((x) => isUpdateLine(x));
  const newest = updates.length ? updates[updates.length - 1] : body[0] || "";
  if (!GUNFIRE_RESOLVED.test(newest) || GUNFIRE_UNRESOLVED.test(newest)) return "shots fired post not resolved yet (needs a person in custody or the scene secure in the newest line)";
  return null;
}
// STORM ROUNDUPS (WEATHER MODE) may auto-post when the rules' STORM_AUTO_POST says so. Every county in one (the header's
// and the lines above the bullets) must be a county that may auto-post: one draft-only county keeps the whole post a draft.
const ROUNDUP = /^\S+\s+(Storm Damage|Flooding|Winter Weather) Calls · Multiple locations · /iu;
function roundupCounties(text) {
  const lines = String(text || "").split("\n").map((l) => l.trim());
  const one = /([A-Z][^,·•;]{0,39}? (?:County|Parish|Borough)), ([A-Z]{2})\b/g;
  const out = new Set();
  for (const l of [lines[0], ...lines.slice(1).filter((l) => /^[^,•]{1,40} (?:County|Parish|Borough), [A-Z]{2}$/.test(l))])
    for (const m of l.matchAll(one)) out.add(`${m[1].replace(/^and /i, "")}, ${m[2]}`);
  return [...out];
}
// The roundup's counties that may not auto-post.
function roundupDraftOnly(env, text) {
  const list = (v) => String(v || "").split(";").map((x) => x.trim().toLowerCase()).filter(Boolean);
  const never = list(env.AUTO_POST_DRAFT_ONLY_COUNTIES), allowed = list(env.AUTO_POST_COUNTIES);
  return roundupCounties(text).filter((c) => never.includes(c.toLowerCase()) || (allowed.length && !allowed.includes(c.toLowerCase())));
}
function roundupHold(env, text) {
  const mode = String(env.STORM_AUTO_POST || "").trim().toLowerCase(); // empty = the bot follows LOCALRULES.md
  if (mode === "off") return "STORM_AUTO_POST is off";
  if (mode === "winter" && !/^winter/i.test(ROUNDUP.exec(text)[1])) return "STORM_AUTO_POST is winter: only Winter Weather Calls auto-post";
  if (!roundupCounties(text).length) return "the roundup names no county";
  const no = roundupDraftOnly(env, text);
  return no.length ? `the roundup has a county that may not auto-post: ${no.join("; ")}` : null;
}
function autoPostHold(env, text, image = null) {
  const t = String(text || "").split(FOOTER_START)[0];
  const lines = imageLines(image);
  if (lines) { const h = contentHold(lines); if (h) return `${h} in the map image text`; }
  { const h = contentHold(t); if (h) return h; }
  { const h = gunfireHold(t); if (h) return h; }
  if (ROUNDUP.test(t)) return roundupHold(env, t);
  const header = t.split("\n")[0].toLowerCase();
  for (const c of String(env.AUTO_POST_DRAFT_ONLY_COUNTIES || "").split(";").map((x) => x.trim().toLowerCase()).filter(Boolean)) {
    if (header.includes(c)) return "draft-only county";
  }
  const allowed = String(env.AUTO_POST_COUNTIES || "").split(";").map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (allowed.length && !allowed.some((c) => header.includes(c))) return "county not in AUTO_POST_COUNTIES";
  return null;
}

// HELD CRASHES AND FIRES (owner 2026-12-22: five crash and fire posts in a week printed a road and were still held as "road
// not verified"): a crash or fire draft that could auto-post must say why it doesn't (hold), and "location" is refused
// when the header itself prints a road: a road good enough to print is good enough to auto-post. Returns the
// refusal, or null. Dry runs, and posts autoPostHold keeps a draft anyway (county, death wording), are not asked.
const HOLD_REASONS = ["not_confirmed", "location", "sensitive", "category", "unclear"];
const HOLD_TYPE = /\b(Crash|Rollover|(Pedestrian|Bicyclist|Cyclist) Struck|Fire)\b(?! Alarm)/i;
const HOLD_ROAD = /\b(road|street|avenue|lane|drive|boulevard|highway|route|parkway|turnpike|pike|court|circle|terrace|trail|bypass)\b|\b(US|KY|WV|SR|CR|TR)[ -]?\d|\bI-\d/i;
const HOLD_ROAD_NOTE = /\b(roadmatch|sound-?alike|cross road|(road|street|location|intersection)\b.{0,40}\b(unverified|not verified|garbled|misheard|web|unlisted|not listed|not in (the )?file))\b|\b(unverified|garbled|misheard|web)[- ](match|road|street|location)\b/i;
// DUPLICATE POSTS (2026-12-26: a main run and an urgent run each scheduled a post for one crash in the same minute;
// each had checked post_list before the other saved). post_create refuses a second post for the same kind of call on
// the same road in the same county within DUPLICATE_POST_MINUTES (default 30, 0 = off) of the first.
const DUP_ROAD = /^(?:.*\s)?(road|street|avenue|lane|drive|boulevard|highway|parkway|turnpike|pike|court|circle|terrace|trail|bypass|way|place|alley|loop|expressway|fork|creek|branch|hollow)$/i;
const DUP_TOWN_STREET = /\b(street|avenue|alley)$/;
function dupKind(label) {
  const t = String(label || "").replace(/^[^\p{L}\p{N}]+/u, "").toLowerCase();
  if (/\b(crash|collision|rollover|struck)\b/.test(t)) return "crash";
  if (/\balarm\b/.test(t)) return "alarm";
  if (/\bvehicle fire\b/.test(t)) return "vehicle fire";
  if (/\b(fire|smoke)\b/.test(t)) return "fire";
  if (/\b(shots fired|shooting|stabbing)\b/.test(t)) return "shooting";
  return t.split(/,| with /)[0].replace(/^(possible|reported)\s+/, "").trim();
}
// The roads a header's location names, the incident's own road first, in one spelling ("US Route 60" = "US 60").
function dupRoads(loc) {
  const out = [];
  const pieces = String(loc || "").split(/ · |[,()/]|\s(?:and|at|near|from|between|to|in front of|off of|off|just|past|before|(?:north|south|east|west) of)\s/i);
  for (const piece of pieces) {
    const t = piece.trim().replace(/^\d+(?:-\d+)? block of\s+/i, "").replace(/^(?:the|on)\s+/i, "");
    const int = /\b(?:I-?|Interstate )\s?(\d+)\b/i.exec(t);
    const num = /\b(US|KY|WV|OH|VA|SR|CR|TR|State|County|Township)?\s?-?(?:(?:State |County |Township )?(?:Route|Highway|Road)\s)?(\d+)\b(?! block)/i.exec(t);
    let key = "";
    if (int) key = `i ${int[1]}`;
    else if (num && (num[1] || /\b(route|highway)\s\d/i.test(t))) {
      const words = t.slice(0, num.index + num[0].length).toLowerCase();
      const kind = /\bus\b/.test(words) ? "us" : /\b(cr|county)\b/.test(words) ? "county" : /\b(tr|township)\b/.test(words) ? "township" : "state";
      key = `${kind} ${num[2]}`;
    } else if (DUP_ROAD.test(t)) key = t.toLowerCase().replace(/^\d+[a-z]?\s+(?=\S+\s)/, "").replace(/^(north|south|east|west)\s+(?=\S+\s)/, "");
    if (key && !out.includes(key)) out.push(key);
  }
  return out;
}
function dupKey(text) {
  const parts = String(text || "").split("\n")[0].split(" · ").map((x) => x.trim());
  if (parts.length < 4 || IMG_NO_FILL.test(parts[0])) return null;
  const pm = /^(?:(.+?), )?([^,]+?) (?:County|Parish|Borough), ([A-Z]{2})$/.exec(parts[parts.length - 2]);
  const loc = parts.slice(1, -2).join(" · ");
  const roads = dupRoads(loc);
  if (!pm || !roads.length) return null;
  const mm = /\b(?:MM|mile marker)\s*(\d+(?:\.\d+)?)/i.exec(loc);
  return { kind: dupKind(parts[0]), town: (pm[1] || "").toLowerCase(), county: `${pm[2]}, ${pm[3]}`.toLowerCase(), roads, mm: mm ? Number(mm[1]) : null };
}
function sameCall(a, b) {
  if (!a || !b || a.kind !== b.kind || a.county !== b.county) return false;
  if (a.mm != null && b.mm != null && Math.abs(a.mm - b.mm) > 2) return false; // clearly two places on one highway
  // One post's own road is named in the other. A town street of the same name in another town is another street.
  const road = b.roads.includes(a.roads[0]) ? a.roads[0] : a.roads.includes(b.roads[0]) ? b.roads[0] : null;
  return !!road && !(DUP_TOWN_STREET.test(road) && a.town && b.town && a.town !== b.town);
}
// The post a new one would repeat, or null. replaces: the incident whose private draft the new auto-post takes over
// (AUTO-POST, EXISTING private draft), which is no duplicate.
function duplicateOf(key, rows, replaces) {
  if (!key) return null;
  return rows.find((r) => !(replaces != null && r.state === "draft" && r.incident_id === replaces) && sameCall(key, dupKey(r.text))) || null;
}
function draftHoldRefusal(env, text, img, hold, note) {
  if (String(env.AUTO_POST || "off").toLowerCase() !== "on") return null;
  const parts = text.split("\n")[0].split(" · ").map((x) => x.trim());
  if (parts.length < 3 || !HOLD_TYPE.test(parts[0]) || /^dry run/i.test(note) || autoPostHold(env, text, img)) return null;
  const why = String(hold || "").trim().toLowerCase();
  if (!HOLD_REASONS.includes(why))
    return `Nothing was saved. This crash or fire is in a county that may auto-post, so check AUTO-POST: if it meets a condition, send it again with auto_post_minutes; if not, send it again with hold set to one of ${HOLD_REASONS.join(", ")} and the detail in note.`;
  const loc = parts.length >= 4 ? parts.slice(1, -2).join(" · ") : "";
  if ((why === "location" || HOLD_ROAD_NOTE.test(note)) && HOLD_ROAD.test(loc))
    return `Nothing was saved. The road is no reason to hold this post: its header prints "${loc}". If that road is listed, a STRONG roadmatch or confirmed (ROAD CHECK 3) and the incident meets a condition, send it again with auto_post_minutes. If it is only a POSSIBLE or web match, take the road out of the post, put the candidate in note and send it again with hold "location". If something else holds it, send that as hold.`;
  return null;
}

// THE MAP BEFORE A LOCATION HOLD (owner 2026-12-27: a Lincoln WV house fire at "259 UPPER BIG CREEK", said twice on two
// pages, sat as a draft with a county map because the road file has only Big Creek Road; the review page's own lookup
// found the address in one search, but no run had asked it). A crash or fire about to be held over its location, or
// saved with no location, must say which words the radio used (heard). The Worker looks each address or road up inside
// the county, and when the map has it, the draft is refused with the location, town and point to use. The words must be
// in the saved traffic, so a guess is never looked up. Off when the image Worker is not set up.
const ADDR_ABBR = { crk: "creek", ck: "creek", br: "branch", brnch: "branch", fk: "fork", frk: "fork", holw: "hollow", holler: "hollow", hollar: "hollow", rdg: "ridge", mtn: "mountain", hl: "hill", hls: "hills", vly: "valley", spg: "spring", spgs: "springs", brg: "bridge", crst: "crest", lk: "lake", pt: "point", mdw: "meadow", mdws: "meadows", est: "estates", ests: "estates", hts: "heights", rd: "road", st: "street", ave: "avenue", av: "avenue", dr: "drive", ln: "lane", ct: "court", cir: "circle", blvd: "boulevard", pl: "place", ter: "terrace", terr: "terrace", trl: "trail", pkwy: "parkway", hwy: "highway", rte: "route", n: "north", s: "south", e: "east", w: "west" };
const ADDR_KIND = /^(road|street|avenue|drive|lane|court|circle|boulevard|place|terrace|trail|parkway|way|pike|highway|north|south|east|west)$/;
const ADDR_ROADWORD = /\b(road|rd|street|avenue|ave|drive|lane|court|circle|boulevard|place|terrace|trail|parkway|way|pike|highway|hwy|creek|branch|fork|hollow|holler|ridge|run|loop|hill)$/i;
const ADDR_STOP = /^(for|on|in|at|off|near|across|and|to|with|from|by|respond|responding|responds|reference|residential|structure|house|vehicle|brush|possible|cross|between|just|caller|advised|is|its|there|time|station|repeat|repeating|going|be|will|second|tone|area|apartment|apt|unit|lot|trailer|garbled|not|unverified|unlisted|said|heard|is)$/i;
const ADDR_ROUTE = /^(us|ky|wv|sr|cr|tr|route|rt|highway|hwy|road)$/i;
const ADDR_ORDINAL = /^\d+(?:st|nd|rd|th)$/i; // "28TH STREET": a street's name, not a house number
const addrWords = (t) => String(t || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").trim().split(/\s+/).filter(Boolean).map((w) => ADDR_ABBR[w] || w);
function heardAddresses(heard) {
  const out = [];
  for (const part of String(heard || "").split(/[\n;|]+/)) {
    const [first, ...rest] = part.replace(/["“”]/g, "").replace(/\bblock of\s+(?:the\s+)?/i, "").split(",");
    const m = /(?:^|\s)(\d{1,5})\s+([A-Za-z].*)$/.exec(first);
    const words = (m ? m[2] : first).trim().split(/\s+/);
    const keep = [];
    for (const w of words) {
      if (ADDR_STOP.test(w) || keep.length >= 6) break;
      if (/^\d/.test(w) && !ADDR_ORDINAL.test(w) && !(keep.length && ADDR_ROUTE.test(keep[keep.length - 1]))) break;
      keep.push(w);
    }
    const street = keep.join(" ").replace(/[^A-Za-z0-9' -]/g, "").trim();
    if (!/[A-Za-z]{3}|\d/.test(street) || (!m && !ADDR_ROADWORD.test(street))) continue;
    const a = { num: m ? m[1] : "", street, town: String(rest[0] || "").trim().slice(0, 40) };
    if (!out.some((x) => x.num === a.num && x.street.toLowerCase() === a.street.toLowerCase())) out.push(a);
  }
  return out.slice(0, 3);
}
// The map's street is the one said: every word of the name, both ways ("Big Creek" is not "Upper Big Creek"). kind =
// the road word or direction agrees too ("Kendall Avenue" is not "Kendall Road").
function sameStreet(said, found) {
  const a = addrWords(said), b = addrWords(String(found || "").split(",")[0]).filter((w, i, all) => !(i === 0 && /^\d+$/.test(w) && all.length > 1));
  const core = (l) => { const c = l.filter((w) => !ADDR_KIND.test(w)); return (c.length ? c : l).slice().sort().join(" "); };
  // "Little Rock Castle" on the radio is Little Rockcastle Road on the map: one name, split into other words.
  const joined = (l) => l.filter((w) => !ADDR_KIND.test(w)).join("");
  if (core(a) !== core(b) && (!joined(a) || joined(a) !== joined(b))) return null;
  const kinds = (l) => l.filter((w) => ADDR_KIND.test(w));
  const ka = kinds(a), kb = kinds(b);
  // added: the radio said no road word ("3100 LOUISA") and the map has one (Louisa Street). Not for route numbers.
  const way = (l) => l.some((w) => ADDR_KIND.test(w) && !/^(north|south|east|west)$/.test(w));
  return { kind: ka.every((w) => kb.includes(w)) || !kb.length, split: core(a) !== core(b), added: !way(a) && way(b) && !a.some((w) => /^\d+$/.test(w)) };
}
const addrTitle = (t) => t.toLowerCase().replace(/(^|[\s-])([a-z])/g, (x, s, c) => s + c.toUpperCase()).replace(/\b(Us|Ky|Wv|Sr|Cr|Tr)\b/g, (x) => x.toUpperCase());
const fullRoadWord = (t) => t.replace(/\b(rd|st|ave|dr|ln|ct|cir|blvd|pl|trl|ter|hwy)\.?$/i, (w) => ADDR_ABBR[w.toLowerCase().replace(".", "")] || w);
// TWO ROADS (2026-12-29, Catlettsburg KY vehicle fire: a unit was at "THE MOUTH OF 28TH STREET", and map_address refused
// "28TH STREET AND US 23" as no address): "A and B" -> [A, B], or null when it is not two roads.
function heardCross(heard) {
  const parts = String(heard || "").replace(/["“”]/g, "").split(",")[0].split(/\s+(?:and|at|near)\s+|\s*[&@]\s*/i)
    .map((p) => p.replace(/[^A-Za-z0-9' \/-]/g, "").trim().replace(/^(?:(?:the|at|on|near|mouth|intersection|corner|of)\s+)+/i, ""));
  if (parts.length !== 2 || parts.some((p) => !p || /^\d+\s+[A-Za-z]/.test(p) || p.split(/\s+/).length > 6)) return null;
  const road = (p) => ADDR_ROADWORD.test(p) || /^(?:us|ky|wv|sr|cr|tr|i|state route|route|highway)[ -]?\d/i.test(p);
  return parts.some(road) ? parts : null;
}
async function mapLocate(env, q, l3, mode) {
  if (!env.IMAGE_BASE || !env.IMAGE_KEY) throw new Error("map lookups are not set up on this Worker");
  const u = new URL(String(env.IMAGE_BASE));
  u.pathname = u.pathname.replace(/[^/]*$/, "locate");
  u.search = "";
  u.searchParams.set("q", q);
  u.searchParams.set("l3", l3);
  u.searchParams.set("mode", mode);
  u.searchParams.set("sig", await imageSig(env.IMAGE_KEY, u.searchParams));
  const r = await imageFetch(env, u, 25000);
  const d = r.ok ? safeParse(await r.text()) : null;
  if (!d || typeof d.found !== "boolean") throw new Error(`map check unavailable (${r.status})`);
  return d;
}
async function mapCross(env, roads, county, town) {
  const m = /^\s*(.+?)\s+(?:County|Co)\.?\s*,\s*([A-Za-z]{2})\s*$/.exec(String(county || ""));
  if (!m) throw new Error('county is required, like "Lincoln County, WV"');
  const st = m[2].toUpperCase(), said = roads.join(" and ");
  const d = await mapLocate(env, `${said}, ${town ? town + ", " : ""}${st}`, `${town ? town + ", " : ""}${m[1]} Co, ${st}`, "pin");
  const none = { said, found: false, next: `The map service has no such crossing (it rarely knows a route by its number). Look in the road file before leaving it out: grep the INTERSECTIONS lines naming both roads ("28th Street & US 23 = lat,lon"). A pair listed more than once is in more than one town: take the point in or beside the paged department's town.` };
  const found = String(d.name || "").split(",")[0].split(/\s+(?:&|and)\s+/i);
  if (!d.found || !d.checked || found.length !== 2) return await crossRoads(env, none, roads, county, town);
  for (const pair of [found, [found[1], found[0]]]) {
    const same = roads.map((r, i) => sameStreet(r, pair[i]));
    if (!same.every((s) => s && s.kind)) continue;
    return { said, found: true, crossing: true, map_name: d.name, town: d.incorporated || (d.town ? addrTitle(d.town) : undefined), lat: (+d.lat).toFixed(5), lon: (+d.lon).toFixed(5), mode: "pin",
      location: roads.map((r, i) => addrTitle(same[i].added || same[i].split ? fullRoadWord(pair[i]) : r)).join(" and ") };
  }
  return await crossRoads(env, none, roads, county, town);
}
// ONE ROAD OF A CROSSING (2026-12-30, Cabell WV crash at "GLENBRIER LANE AND OHIO RIVER ROAD", said by three dispatch
// channels): the map lacked the crossing but had the lane, which nobody asked about alone, so the lane was dropped and
// the post went out on a county map. Each road is looked up by itself; route numbers have no one point and are left out.
async function crossRoads(env, none, roads, county, town) {
  const roadsFound = [];
  for (const r of roads) {
    const [a] = /\d/.test(r) && !ADDR_ORDINAL.test(r.split(/\s+/)[0]) ? [] : heardAddresses(r);
    if (!a) continue;
    try {
      const f = await mapAddress(env, a, county, town);
      if (f.found && !f.other_county) roadsFound.push({ location: f.location, map_name: f.map_name, town: f.town, lat: f.lat, lon: f.lon, ...(f.also ? { also: f.also } : {}) });
    } catch (e) { console.warn("one road of a crossing", String(e)); }
  }
  if (!roadsFound.length) return none;
  return { ...none, roads_found: roadsFound, next: `The map has no point for this crossing, but it has ${roadsFound.map((f) => f.location).join(" and ")}: each road in roads_found is verified (ROAD CHECK 3), so never drop it from the post. ${CROSS_POINT}` };
}
const CROSS_POINT = `When the other road is verified too, write the crossing ("<road> and <road>"). Point, image mode "pin": the road file's INTERSECTIONS line naming both roads; without one, python3 tools/roadpoint.py <county>-<st> "<the longer road>" 0 --from <lat>,<lon> with the shorter road's point; if that says NOT FOUND, the shorter road's own lat and lon with mode "road".`;
// THE COUNTY NEXT DOOR (2026-12-30, Huntington FD paged to a hospital over the line in Wayne County WV): the county asked
// for lacks the address, and the image Worker found that exact number, street and town in one bordering county.
function neighborAnswer(a, said, near, x) {
  const same = x && x.county && a.num && near ? sameStreet(a.street, x.name) : null;
  if (!same || !same.kind) return null;
  const n = Number(a.num), street = String(x.name).split(",")[0].replace(/^\d+\s+/, "");
  return { said, found: true, exact_number: true, other_county: x.county, map_name: x.name, town: addrTitle(x.town || near), lat: (+x.lat).toFixed(5), lon: (+x.lon).toFixed(5), mode: "block",
    location: `${n < 100 ? "0-100" : Math.floor(n / 100) * 100} block of ${addrTitle(same.split || same.added ? fullRoadWord(street) : a.street)}`,
    next: `The address is over the county line: write ${x.county} in the header's place and on image line 3, not the paged department's county.` };
}
async function mapAddress(env, a, county, town) {
  const m = /^\s*(.+?)\s+(?:County|Co)\.?\s*,\s*([A-Za-z]{2})\s*$/.exec(String(county || ""));
  if (!m) throw new Error('county is required, like "Lincoln County, WV"');
  const near = a.town || town || "", said = `${a.num ? a.num + " " : ""}${a.street}`;
  const d = await mapLocate(env, near ? `${said}, ${near}, ${m[2].toUpperCase()}` : said, `${near ? near + ", " : ""}${m[1]} Co, ${m[2].toUpperCase()}`, a.num ? "block" : "road");
  const none = neighborAnswer(a, said, near, d.neighbor) || { said, found: false };
  if (!d.found || !d.checked) return none;
  const same = sameStreet(a.street, d.name);
  if (!same) return none.found ? none : { ...none, nearest: d.name };
  const sameTown = !!near && String(d.town || "").toLowerCase() === near.toLowerCase();
  // Another road word counts only in the town dispatch or the paged department gave.
  if (!same.kind && !sameTown) return none.found ? none : { ...none, nearest: d.name };
  const numbered = !!(a.num && d.exact && !d.street_only && String(d.name).trim().startsWith(a.num + " "));
  const mapStreet = String(d.name).split(",")[0].replace(/^\d+\s+/, "");
  // The map's own name when the radio split it, said another road word, or said none and the map has that house number
  // ("3100 LOUISA" = Louisa Street, never a guessed "Louisa Road"); otherwise the words as said.
  const n = Number(a.num), title = addrTitle(same.split || !same.kind || (same.added && numbered) ? fullRoadWord(mapStreet) : a.street);
  const mailTown = /[a-z]/.test(d.town || "") ? d.town : addrTitle(d.town || ""), city = numbered && d.incorporated ? d.incorporated : "";
  const moved = city ? [near, mailTown].find((t) => t && townName(t) !== townName(city)) : "";
  return { said, found: true, exact_number: numbered, map_name: d.name, town: city || mailTown || undefined,
    ...(moved ? { town_note: `The address is inside the city limits of ${city}, not ${moved} (a mailing address can name the next town). Write ${city} in the header's place and on image line 3, unless the radio said ${moved} and it is a neighborhood of ${city}.` } : {}), lat: (+d.lat).toFixed(5), lon: (+d.lon).toFixed(5), mode: numbered ? "block" : "road",
    location: numbered ? `${n < 100 ? "0-100" : Math.floor(n / 100) * 100} block of ${title}` : title, ...(!sameTown && Array.isArray(d.also) && d.also.length ? { also: d.also } : {}) };
}
async function saidOnRadio(db, a, now) {
  const flat = (t) => ` ${String(t).toUpperCase().replace(/[^A-Z0-9]+/g, " ").replace(/\bBLOCK OF (?:THE )?/g, "").trim()} `;
  const want = ` ${flat(`${a.num} ${a.street}`).trim()} `;
  const word = a.num || a.street.split(/\s+/).sort((x, y) => y.length - x.length)[0];
  const rows = (await db.prepare("SELECT body FROM items WHERE created_at > ?1 AND body LIKE ?2 ORDER BY id DESC LIMIT 300").bind(now - 3 * 3600000, `%${word}%`).all()).results || [];
  return rows.some((r) => flat(r.body).includes(want));
}
// The header prints an address or road but the image is only a town or county map (2026-12-27, post 2276: "300 block of
// Hudson Branch Road" went out on a map of the town): the Worker looks the header's own location up and uses it.
// Route numbers keep the map sent (a route has no one point), and so does a road the map puts in another town.
async function pointFromHeader(env, img, text) {
  if (!img || img.pts || !["town", "county"].includes(img.mode) || !env.IMAGE_BASE || !env.IMAGE_KEY) return img;
  const d = imageFromHeader(text);
  if (!d || !["block", "pin", "road"].includes(d.mode)) return img;
  const parts = text.split("\n")[0].split(" · ").map((x) => x.trim());
  const place = /^(?:(.+?), )?([^,]+? (?:County|Parish|Borough), [A-Z]{2})$/.exec(parts[parts.length - 2]);
  const m = /^(?:(\d+)[A-Za-z]? )?(.+)$/.exec(d.q.split(",")[0].trim());
  if (!place || !m || /\d/.test(m[2]) || / (and|&|at) /i.test(m[2]) || (!m[1] && !HOLD_ROAD.test(m[2]))) return img;
  const town = / Township$/.test(place[1] || "") ? "" : place[1] || "";
  try {
    const f = await mapAddress(env, { num: m[1] || "", street: m[2], town }, place[2]);
    if (!f.found || f.other_county || f.also || (!f.exact_number && String(f.town || "").toLowerCase() !== town.toLowerCase())) return img;
    const out = { ...img, mode: f.exact_number ? d.mode : "road", q: d.q, lat: f.lat, lon: f.lon };
    delete out.z;
    return out;
  } catch (e) { console.warn("point from header", String(e)); return img; }
}
// "GLENBRIER LANE AND OHIO RIVER ROAD, HUNTINGTON" -> both roads, each with the town, to look up one at a time.
function splitCrossings(heard) {
  return String(heard || "").split(/[\n;|]+/).map((part) => {
    const roads = heardCross(part), town = part.split(",")[1];
    return roads ? roads.map((r) => (town ? `${r},${town}` : r)).join(";") : part;
  }).join(";");
}
// Also asked of an auto-post that has a road but only a county map (2026-12-30, the same crash: only holds were checked).
async function mapBeforeHold(env, db, text, hold, note, heard, now, asked, img) {
  if (!imagesOn(env) || !env.IMAGE_KEY || !env.IMAGE_BASE) return null;
  const parts = text.split("\n")[0].split(" · ").map((x) => x.trim());
  if (parts.length < 3 || !HOLD_TYPE.test(parts[0]) || /^dry run/i.test(note)) return null;
  const why = String(hold || "").trim().toLowerCase(), loc = parts.length >= 4 ? parts.slice(1, -2).join(" · ") : "";
  const overRoad = why === "location" || HOLD_ROAD_NOTE.test(note);
  const countyMap = !!(asked && loc && img && img.mode === "county");
  if (why === "sensitive" || (loc && !countyMap && (asked || !overRoad)) || /\b(two places|map point outside)\b/i.test(note)) return null;
  const place = /^(?:(.+?), )?([^,]+? (?:County|Parish|Borough), [A-Z]{2})$/.exec(parts[parts.length - 2]);
  if (!place) return null;
  if (!String(heard || "").trim())
    return `Nothing was saved. This ${countyMap ? "auto-post has only a county map" : loc ? "crash or fire is held over its location" : "crash or fire has no location in its header"}, so the Worker checks the map first: send it again with heard = the house number and road, or the road, exactly as the radio said it ("259 UPPER BIG CREEK"; several separated by ";", a town after a comma: "147 CRANEY ROAD, OCEANA"; both roads of a crossing). Look at every line of the call, all channels. Send heard "none" only if no line gave a road or address.`;
  const crossing = String(heard).split(/[\n;|]+/).some((p) => heardCross(p));
  for (const a of heardAddresses(`${splitCrossings(heard)};${note}`)) {
    // The longest start of it that was said: words after the name ("... garbled", "... fully involved") fall away.
    let said = false;
    while (!(said = await saidOnRadio(db, a, now).catch(() => false)) && a.num && a.street.includes(" ")) a.street = a.street.replace(/\s+\S+$/, "");
    if (!said) continue;
    let f = null;
    try { f = await mapAddress(env, a, place[2], place[1]); } catch (e) { console.warn("map before hold", String(e)); continue; }
    if (!f.found) continue;
    if (loc.toLowerCase().includes(f.location.toLowerCase())) continue; // already written
    const point = `location "${f.location}"${f.town ? `, town ${f.town} (unless the radio named another)` : ""}${f.other_county ? `, county ${f.other_county} (the address is over the county line: use it in the header and on image line 3)` : ""}, image mode "${f.mode}" with lat ${f.lat} and lon ${f.lon}`;
    if (f.also) return `Nothing was saved. The map has "${f.said}" in more than one place in ${place[2]}: ${f.map_name}; ${f.also.join("; ")}. Use the one in or beside the paged department's area (for the first: ${point}) and send it again, with auto_post_minutes if the incident meets AUTO-POST. Only if nothing tells them apart, send it with hold "location" and the note "address in two places".`;
    if (crossing && !a.num) return `Nothing was saved. The map has a road of the crossing the radio gave, so that road is verified (ROAD CHECK 3) and stays in the post: "${f.said}" = ${f.map_name}, at lat ${f.lat} and lon ${f.lon}${f.town ? `, town ${f.town} (unless the radio named another)` : ""}. ${CROSS_POINT} Then send it again, with auto_post_minutes if the incident meets AUTO-POST. Only when that point is clearly outside the paged department's area, use the note "map point outside the area".`;
    return `Nothing was saved. The map has the address the radio gave, so the location is verified (ROAD CHECK 3): "${f.said}" = ${f.map_name}. Write ${point}. If the incident meets AUTO-POST, send it again with auto_post_minutes; if something other than the location holds it, send it with this location and that hold. Only when that point is clearly outside the paged department's area, use hold "location" with the note "map point outside the area".`;
  }
  return null;
}

// --- Notifications for D1 posts ---------------------------------------------
function postLink(env, id) {
  return env.REVIEW_URL ? `${String(env.REVIEW_URL).replace(/\/+$/, "")}/review#post-${id}` : undefined;
}
async function notifyPost(env, row, event, note, prevText) {
  try {
    const text = String(row.text || "");
    const lines = text.split("\n");
    const header = lines[0] || "";
    const updates = lines.filter((x) => isUpdateLine(x));
    const urgent = isUrgent(env, header, updates, text);
    const body = text.split(FOOTER_START)[0].trim();
    if (event === "created") {
      const hook = env.DISCORD_WEBHOOK_DRAFTS || env.DISCORD_WEBHOOK_URL;
      // DRY RUN drafts (a category set to "dry") say so, so the owner can compare them with what they would approve.
      const dry = row.state !== "scheduled" && /^dry run/i.test(String(note || ""));
      const title = row.state === "scheduled" ? `⏱️ Auto-post at ${localTime(row.auto_post_at)}: ${header}` : dry ? `🧪 Would auto-post (dry run): ${header}` : `📝 New draft: ${header}`;
      if (hook) await sendDiscord(env, title, body, urgent ? 0xe74c3c : 0x3498db, hook, postLink(env, row.id));
      // An auto-post's push is never a critical alert by default (PUSHOVER_AUTO_PRIORITY, 0): it links to the post so the owner can hold it.
      const prio = row.state === "scheduled" ? Number(env.PUSHOVER_AUTO_PRIORITY ?? 0) : urgent ? Number(env.PUSHOVER_URGENT_PRIORITY ?? 1) : null;
      const link = postLink(env, row.id);
      if (env.PUSHOVER_TOKEN && env.PUSHOVER_USER) await sendPushover(env, title.slice(0, 100), body.slice(0, 900), prio, link ? { url: link, title: row.state === "scheduled" ? "Hold or edit before it posts" : "Open this draft" } : null);
    } else if (event === "updated") {
      const hook = env.DISCORD_WEBHOOK_UPDATES || env.DISCORD_WEBHOOK_DRAFTS || env.DISCORD_WEBHOOK_URL;
      const live = row.state === "published";
      // Say what changed: a new UPDATE line, a reworded summary, a new first line, or a silent timeout close.
      const ch = prevText == null ? { kind: "update", lines: updates.slice(-1) }
        : prevText === text && /^🖼️/.test(String(note || "")) ? { kind: "image" } : postChange(prevText, text);
      const what = { update: "New update", timeout: "Closed (timed out)", header: "Relabeled", reworded: "Reworded", image: "Image redrawn" }[ch.kind];
      const icon = { update: "🔄", timeout: "🕒", header: "🏷️", reworded: "✏️", image: "🖼️" }[ch.kind];
      const detail = ch.kind === "update" ? (ch.lines.length ? ch.lines.join("\n") : "(summary changed)") : ch.kind === "header" ? header
        : ch.kind === "image" ? String(note).replace(/^🖼️\s*/, "") : postSummary(text) || "(summary changed)";
      const label = `${icon} ${live ? "Live post" : "Draft"} · ${what}`;
      // A bot edit to a live post also goes to the owner's phone (PUSHOVER_LIVE_EDIT_PRIORITY, default 0), except a
      // timeout close, which adds nothing new.
      if (live && row.last_by === "bot" && ch.kind !== "timeout" && env.PUSHOVER_TOKEN && env.PUSHOVER_USER) {
        const link = row.fb_url || postLink(env, row.id);
        await sendPushover(env, `${label}: ${header}`.slice(0, 100), String(detail).slice(0, 900), Number(env.PUSHOVER_LIVE_EDIT_PRIORITY ?? 0), link ? { url: link, title: "See the post" } : undefined);
      }
      if (hook && (live || String(env.NOTIFY_UPDATES || "on").toLowerCase() !== "off")) await sendDiscord(env, `${label}: ${header}`, String(detail).slice(0, 1500), ch.kind === "update" ? 0x95a5a6 : 0x5d6d7e, hook, postLink(env, row.id));
    } else if (event === "published") {
      const hook = env.DISCORD_WEBHOOK_POSTS || env.DISCORD_WEBHOOK_URL;
      if (hook) await sendDiscord(env, `✅ Published: ${header}`, body.slice(0, 1500), 0x2ecc71, hook, row.fb_url || postLink(env, row.id));
    }
  } catch (e) { console.warn("notify post failed", String(e)); }
}

// --- Cron: publish due auto-posts, expire stale drafts, keep "active" fresh -----
// ---------------------------------------------------------------------------
// 🙏 PRAYER TRACKER (for fun): counts "prayers" comments on the Page's posts. Every PRAYER_EVERY_MINUTES (15)
// the Worker reads the Page's posts from the last PRAYER_DAYS (3) days and recounts any post whose comment
// count changed. Only numbers are stored (no comment text, no names). Needs pages_read_user_content on the
// Page token. Off unless PRAYERS=on. Covers every Page post, including ones made by hand.
// ---------------------------------------------------------------------------
const PRAYER_RE = /🙏|\b(pray|prays|prayed|praying|prayin|prayn|prayer|prayers|pryer|pryers|prayerz|prayres|praers)\b/iu;
let prayerSchemaReady = null;
async function prayerDb(env) {
  const db = await store(env);
  if (!db) return null;
  if (!prayerSchemaReady) {
    prayerSchemaReady = db.prepare(`CREATE TABLE IF NOT EXISTS prayers (fb_id TEXT PRIMARY KEY, title TEXT, created_at INTEGER,
      prayers INTEGER NOT NULL DEFAULT 0, comments INTEGER NOT NULL DEFAULT 0, checked_at INTEGER)`).run()
      .catch((e) => { prayerSchemaReady = null; throw e; });
  }
  await prayerSchemaReady;
  return db;
}
async function prayerCheck(env, force) {
  if (!fbReady(env) || !prayersOn(env)) return;
  const every = Number(env.PRAYER_EVERY_MINUTES || 15) * 60000;
  const last = Number((await env.SEEN.get("prayer:last")) || 0);
  if (!force && Date.now() - last < every) return;
  await env.SEEN.put("prayer:last", String(Date.now()), { expirationTtl: 86400 });
  const db = await prayerDb(env);
  const since = Math.floor((Date.now() - Number(env.PRAYER_DAYS || 3) * 86400000) / 1000);
  let checked = 0;
  // Every Page (FB_PAGES too); the all-time scan below covers the main Page only.
  for (const pg of usePubler(env) ? [fbPages(env)[0]] : fbPages(env).filter(pageReady)) {
    let feed;
    try {
      feed = await fbCall(env, `${pg.id}/posts`, { fields: "id,message,created_time,comments.filter(stream).limit(0).summary(true)", since: String(since), limit: "50" }, "GET", pg);
    } catch (e) { if (pg.key === "main") throw e; console.warn("prayer tracker:", pg.key, String(e)); continue; }
    for (const post of feed.data || []) if (await prayerCountPost(env, db, post, 10, pg)) checked++;
  }
  if (checked) console.log("prayer tracker: recounted", checked, "post(s)");
  await prayerDiscord(env).catch((e) => console.warn("prayer discord", String(e)));
}
// Recounts one post when its comment total changed (or force). Returns true when it recounted.
async function prayerCountPost(env, db, post, maxPages = 10, pg = null) {
  const total = Number((post.comments && post.comments.summary && post.comments.summary.total_count) || 0);
  const row = await db.prepare("SELECT comments FROM prayers WHERE fb_id = ?1").bind(post.id).first();
  if (row && row.comments === total) return false;
  const title = String(post.message || "").split("\n")[0].slice(0, 120);
  const created = Date.parse(post.created_time) || Date.now();
  let prayers = 0, seen = 0, after = null;
  for (let page = 0; page < maxPages && total > 0; page++) {
    const params = { fields: "message", filter: "stream", limit: "100" };
    if (after) params.after = after;
    const c = await fbCall(env, `${post.id}/comments`, params, "GET", pg);
    for (const cm of c.data || []) { seen++; if (PRAYER_RE.test(String(cm.message || ""))) prayers++; }
    after = c.paging && c.paging.next && c.paging.cursors ? c.paging.cursors.after : null;
    if (!after) break;
  }
  await db.prepare(`INSERT INTO prayers (fb_id, title, created_at, prayers, comments, checked_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
    ON CONFLICT(fb_id) DO UPDATE SET title = ?2, prayers = ?4, comments = ?5, checked_at = ?6`)
    .bind(post.id, title, created, prayers, Math.max(total, seen), Date.now()).run();
  return true;
}
// ALL-TIME SCAN: started from the review page's 🙏 tab. Each cron minute counts the next 25 older posts
// (paging cursor kept in KV "prayer:bf"), until Facebook has no older posts. Safe to stop and restart.
function prayersOn(env) { return String(env.PRAYERS || "off").trim().toLowerCase() === "on"; }
async function prayerBackfill(env) {
  if (!fbReady(env) || !prayersOn(env)) return;
  const st = safeParse((await env.SEEN.get("prayer:bf")) || "null");
  if (!st || st.done) return;
  const db = await prayerDb(env);
  // Page feeds page by TIME (paging.next carries until= and __paging_token), not by cursor:
  // keep the next URL (without the token) and follow it.
  let feed;
  if (st.next) {
    const u = new URL(st.next);
    if (u.hostname !== "graph.facebook.com") throw new Error("prayer scan: refusing a non-Facebook paging URL");
    u.searchParams.set("access_token", String(env.FB_PAGE_TOKEN).trim());
    const res = await fetch(u.toString(), { signal: AbortSignal.timeout(30000) });
    feed = safeParse(await res.text()) || {};
    if (!res.ok || feed.error) {
      const err = feed.error || {};
      if (err.code === 190) await fbTokenAlert(env, err.message || "token refused");
      throw new Error(`Facebook ${res.status}: ${err.message || "request failed"}`);
    }
  } else {
    feed = await fbCall(env, `${env.FB_PAGE_ID}/posts`, { fields: "id,message,created_time,comments.filter(stream).limit(0).summary(true)", limit: "25" }, "GET");
  }
  for (const post of feed.data || []) { await prayerCountPost(env, db, post, 20); st.posts = (st.posts || 0) + 1; }
  const last = (feed.data || []).slice(-1)[0];
  if (last) st.oldest = last.created_time;
  st.next = null;
  if (feed.paging && feed.paging.next) {
    const n = new URL(feed.paging.next);
    n.searchParams.delete("access_token");
    st.next = n.toString();
  }
  delete st.after;
  if (!st.next || !(feed.data || []).length) { st.done = true; st.finished = Date.now(); await env.SEEN.put("prayer:discord_sig", ""); }
  await env.SEEN.put("prayer:bf", JSON.stringify(st));
  if (st.done) await prayerDiscord(env).catch(() => {});
}

async function prayerStats(env) {
  const db = await prayerDb(env);
  const tz = ZONE, now = Date.now();
  const local = new Date(new Date(now).toLocaleString("en-US", { timeZone: tz }));
  const dayStart = new Date(local).setHours(0, 0, 0, 0) - (local.getTime() - now);
  const sum = async (from) => db.prepare("SELECT COALESCE(SUM(prayers),0) AS p, COALESCE(SUM(comments),0) AS c, COUNT(*) AS n FROM prayers WHERE created_at >= ?1").bind(from).first();
  const today = await sum(dayStart), week = await sum(now - 7 * 86400000), all = await sum(0);
  const top = await db.prepare("SELECT title, prayers, comments, created_at FROM prayers WHERE prayers > 0 ORDER BY prayers DESC LIMIT 10").all();
  const topWeek = await db.prepare("SELECT title, prayers FROM prayers WHERE prayers > 0 AND created_at >= ?1 ORDER BY prayers DESC LIMIT 3").bind(now - 7 * 86400000).all();
  const rowsAll = await db.prepare("SELECT title, prayers, comments FROM prayers").all();
  const types = {};
  for (const x of rowsAll.results || []) { const t = prayerType(x.title); const o = (types[t] = types[t] || { type: t, prayers: 0, comments: 0, posts: 0 }); o.prayers += x.prayers; o.comments += x.comments; o.posts++; }
  return { today, week, all, top: top.results || [], topWeek: topWeek.results || [],
    types: Object.values(types).filter((t) => t.posts).sort((a, b) => b.prayers / b.posts - a.prayers / a.posts).slice(0, 12) };
}
// ONE Discord message in DISCORD_WEBHOOK_PRAYERS, edited in place whenever a count changes (never a new post,
// unless the message was deleted). The message id is kept in KV.
async function prayerDiscord(env) {
  const hook = env.DISCORD_WEBHOOK_PRAYERS;
  if (!hook) return;
  const st = await prayerStats(env);
  const pct = (x) => (x.c ? ` (${Math.round((100 * x.p) / x.c)}% of comments)` : "");
  const lines = [
    `**Today:** 🙏 ${st.today.p}${pct(st.today)}`,
    `**Last 7 days:** 🙏 ${st.week.p}${pct(st.week)}`,
    `**All time:** 🙏 ${st.all.p}${pct(st.all)}`,
  ];
  if (st.topWeek.length) lines.push("", "**Most prayed for this week**", ...st.topWeek.map((t, i) => `${i + 1}. ${t.title} · 🙏 ${t.prayers}`));
  const sig = lines.join("\n");
  if (sig === (await env.SEEN.get("prayer:discord_sig"))) return;
  const payload = { embeds: [{ title: "🙏 Prayers Count", description: sig.slice(0, 4000), color: 0xf5a623,
    footer: { text: "Updated " + localTime(Date.now()) } }], allowed_mentions: { parse: [] } };
  const base = String(hook).split("?")[0];
  const msgId = await env.SEEN.get("prayer:discord_msg");
  let res = msgId ? await fetch(`${base}/messages/${msgId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(10000) }) : null;
  if (!res || res.status === 404) {
    res = await fetch(`${base}?wait=true`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(10000) });
    const m = safeParse(await res.text()) || {};
    if (res.ok && m.id) await env.SEEN.put("prayer:discord_msg", m.id);
  }
  if (res.ok) await env.SEEN.put("prayer:discord_sig", sig);
}
function prayerType(title) {
  return String(title || "").split(" · ")[0].replace(/^[^\p{L}\p{N}]+/u, "").trim() || "Other";
}

// ---------------------------------------------------------------------------
// 📊 POST STATS (read-only): Facebook engagement for the posts this Worker published, so image variants and the
// link-in-comment test can be compared. When a post publishes, its variant is recorded (image: map square, map tall,
// banner, text card or none; link line moved to a comment or not). Every INSIGHTS_EVERY_MINUTES (15) up to
// INSIGHTS_BATCH (8) due posts are read from the Graph API: first at 45 min (Facebook shows 0 before that), every 2 h to 12 h, every 6 h to 48 h, then daily, with a last read
// once a post is INSIGHTS_DAYS (7) old. Posts published before tracking (up to 30 days back) are read once and their
// variant is inferred from the photo's shape and the live text. Needs read_insights + pages_read_engagement on the
// Page token. On by default with Facebook (not Publer); INSIGHTS=off turns it off. Numbers only, no comment text.
// Metrics (Graph API v25 names): post_media_view (views), post_total_media_view_unique (viewers, Meta's reach
// replacement), post_clicks, post_clicks_by_type, content_monetization_earnings (Content Monetization pages only).
// A metric Facebook rejects is skipped for 7 days, so one retired name never blanks the rest.
// ---------------------------------------------------------------------------
const INSIGHT_METRICS = ["post_media_view", "post_total_media_view_unique", "post_clicks", "post_clicks_by_type", "content_monetization_earnings"];
// When Facebook refuses a new metric name (some Pages and API versions still don't serve the "media view" metrics on
// posts), the older name is read in its place and saved under the new one: views <- post_impressions, reach <-
// post_impressions_unique (both still served through Graph API v25).
const INSIGHT_FALLBACK = { post_media_view: "post_impressions", post_total_media_view_unique: "post_impressions_unique" };
let statsSchemaReady = null;
function insightsOn(env) { return fbReady(env) && !usePubler(env) && !!dbOf(env) && String(env.INSIGHTS || "on").trim().toLowerCase() !== "off"; }
async function statsDb(env) {
  const db = await store(env);
  if (!db) return null;
  if (!statsSchemaReady) {
    statsSchemaReady = db.prepare(`CREATE TABLE IF NOT EXISTS post_stats (post_id INTEGER PRIMARY KEY, fb_id TEXT, published_at INTEGER,
      image TEXT, link_comment INTEGER, variant_src TEXT, views INTEGER, reach INTEGER, clicks INTEGER, link_clicks INTEGER,
      reactions INTEGER, comments INTEGER, shares INTEGER, earnings REAL, raw TEXT, checked_at INTEGER, checks INTEGER NOT NULL DEFAULT 0, error TEXT)`).run()
      .catch((e) => { statsSchemaReady = null; throw e; });
  }
  await statsSchemaReady;
  return db;
}
// The image variant the settings give right now (what imageUrl draws): photo = the photo post went through.
// A feed post with an attached photo (FB_PHOTO_MODE=attach) is labelled apart from a photo post, since Facebook
// may reach them differently.
function imageVariant(env, photo, attached = false) {
  if (!photo) return "no image";
  const mapOff = String(env.IMAGE_MAP || "").trim().toLowerCase() === "off";
  const tall = String(env.IMAGE_SHAPE || "").trim().toLowerCase() === "tall";
  return (mapOff ? (tall ? "text card" : "banner") : (tall ? "map tall" : "map square")) + (attached ? " · attached" : "");
}
// Posts published before tracking: the photo's width/height tells banner (1.91:1) and tall (4:5) apart; a square
// photo was a square map or a square text card.
function inferImage(post) {
  const a = ((post.attachments && post.attachments.data) || [])[0];
  const im = a && a.media && a.media.image;
  if (!im || !im.width || !im.height) return a && /photo/.test(String(a.type || a.media_type || "")) ? "photo (shape unknown)" : "no image";
  const r = im.width / im.height;
  return r > 1.5 ? "banner" : r < 0.9 ? "map tall" : "square (map or text card)";
}
// Called right after a publish; never fails it.
async function statsRecordPublish(env, row, info) {
  if (!insightsOn(env) || !row || !row.fb_id || String(row.fb_id).startsWith("publer:")) return;
  try {
    const db = await statsDb(env);
    await db.prepare(`INSERT INTO post_stats (post_id, fb_id, published_at, image, link_comment, variant_src) VALUES (?1, ?2, ?3, ?4, ?5, 'recorded')
      ON CONFLICT(post_id) DO UPDATE SET fb_id = ?2, published_at = ?3, image = ?4, link_comment = ?5, variant_src = 'recorded'`)
      .bind(row.id, row.fb_id, row.published_at || Date.now(), imageVariant(env, info && info.photo, info && info.attached), info && info.link_comment ? 1 : 0).run();
  } catch (e) { console.warn("post stats: record failed", String(e)); }
}
// Money values: a number, { microAmount } / { amount } / { value }, or a list of those.
// content_monetization_earnings comes back as a plain number in CENTS (owner checked against Meta Business Suite,
// 2026-12-10); money objects ({ microAmount }...) go through moneyOf.
function earningsOf(v) {
  // Facebook sends { currency: "USD", microAmount: 40000000 } for a post that earned $0.40: the microAmount is
  // cents x 1,000,000 (owner checked against Business Suite), so the usual micro conversion is still 100x high.
  const x = moneyOf(v);
  return x == null ? null : Math.round(x) / 100;
}
function moneyOf(v) {
  if (v == null) return null;
  if (typeof v === "number") return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(+v)) return +v;
  if (Array.isArray(v)) { const xs = v.map(moneyOf).filter((x) => x != null); return xs.length ? xs.reduce((s, x) => s + x, 0) : null; }
  if (typeof v === "object") {
    if (v.microAmount != null) return Number(v.microAmount) / 1e6;
    for (const k of ["amount", "value", "earnings", "total"]) if (v[k] != null) return moneyOf(v[k]);
    const xs = Object.values(v).map(moneyOf).filter((x) => x != null);
    return xs.length ? xs.reduce((s, x) => s + x, 0) : null;
  }
  return null;
}
async function insightsBad(env) {
  const m = safeParse((env.SEEN && (await env.SEEN.get("ins:bad3"))) || "{}") || {};
  const now = Date.now();
  for (const k of Object.keys(m)) if (k !== "__why" && now - m[k] > 7 * 86400000) { delete m[k]; if (m.__why) delete m.__why[k]; }
  return m;
}
// Reads one post's metrics. A failed combined call is retried one metric at a time; a metric Facebook calls
// invalid is remembered in KV (ins:bad) and skipped for 7 days.
async function readInsights(env, fbId, bad, page = null) {
  const want = INSIGHT_METRICS.flatMap((m) => (!bad[m] ? [m] : INSIGHT_FALLBACK[m] && !bad[INSIGHT_FALLBACK[m]] ? [INSIGHT_FALLBACK[m]] : []));
  const out = {};
  const why = (bad.__why = bad.__why || {});
  // The first raw answer is kept (not enumerable) so an empty answer can be shown instead of silently blank numbers.
  const take = (d) => { if (!out.__raw) Object.defineProperty(out, "__raw", { value: JSON.stringify(d).slice(0, 300) }); for (const x of d.data || []) { const v = (x.values || []).slice(-1)[0]; if (v) { const k = Object.keys(INSIGHT_FALLBACK).find((n) => INSIGHT_FALLBACK[n] === x.name) || x.name; if (out[k] == null) out[k] = v.value; } } };
  if (!want.length) return out;
  const isBad = (e) => /metric/i.test(String(e.message || e)) && /#100|invalid|valid/i.test(String(e.message || e));
  // Rate limits and Facebook's own failures (429, 5xx, "temporarily", "unknown error") are not the metric's fault:
  // they stop this check and the post is read again later, never set aside (that blanked views/reach for a week).
  const transient = (e) => e.status === 429 || e.status >= 500 || e.unsure || /rate limit|temporarily|unknown error|#4\b|#17\b|#32\b|#613\b/i.test(String(e.message || e));
  // Always one metric per call: asked together with the older metrics, Facebook drops or refuses the "media view"
  // ones (probe on the TSN Page, 2026-12-10: each works alone on v24-v26), which left views and reach blank.
  // One at a time. A metric refused for another reason (say, earnings on a page outside Content Monetization) is
  // skipped too when others work; when every metric fails, the first error is the answer.
  const errs = {};
  for (const m of want) {
    if (bad[m]) continue;
    try { take(await fbCall(env, `${fbId}/insights`, { metric: m, period: "lifetime" }, "GET", page)); }
    catch (e) { if (transient(e)) { e.transient = true; throw e; } if (isBad(e)) { bad[m] = Date.now(); why[m] = String(e.message || e).slice(0, 160); } else errs[m] = e; }
  }
  const failed = Object.keys(errs);
  if (failed.length && failed.length === want.filter((m) => !bad[m]).length) throw errs[failed[0]];
  for (const m of failed) { bad[m] = Date.now(); why[m] = String(errs[m].message || errs[m]).slice(0, 160); }
  // A new name refused just now: read its older name in the same check.
  for (const m of Object.keys(INSIGHT_FALLBACK)) {
    const f = INSIGHT_FALLBACK[m];
    if (!bad[m] || bad[f] || want.includes(f) || out[m] != null) continue;
    try { take(await fbCall(env, `${fbId}/insights`, { metric: f, period: "lifetime" }, "GET", page)); }
    catch (e) { if (transient(e)) { e.transient = true; throw e; } bad[f] = Date.now(); why[f] = String(e.message || e).slice(0, 160); }
  }
  return out;
}
async function statsFetchPost(env, db, row, bad) {
  const now = Date.now();
  const page = (row.page && fbPage(env, row.page)) || null; // stats are read for the post's own (first) Page
  try {
    const post = await fbCall(env, row.fb_id, { fields: "message,shares,comments.limit(0).summary(true),reactions.limit(0).summary(true),attachments{media,media_type,type}" }, "GET", page);
    let ins = {}, insErr = null;
    try { ins = await readInsights(env, row.fb_id, bad, page); }
    catch (e) { if (e.transient) return { ok: false, transient: true, err: String(e.message || e).slice(0, 200) }; insErr = String(e.message || e).slice(0, 200); }
    if (!insErr && ins.post_media_view == null && ins.post_total_media_view_unique == null) insErr = `insights gave no views/reach: ${ins.__raw || "nothing asked (all metrics skipped)"}`.slice(0, 300);
    const byType = ins.post_clicks_by_type && typeof ins.post_clicks_by_type === "object" ? ins.post_clicks_by_type : {};
    const linkClicks = byType["link clicks"] != null ? Number(byType["link clicks"]) : null;
    const clicks = ins.post_clicks != null ? Number(ins.post_clicks) : Object.keys(byType).length ? Object.values(byType).reduce((s, x) => s + Number(x || 0), 0) : null;
    // A recorded variant wins; posts from before tracking get one inferred from Facebook.
    let image = row.image, link = row.link_comment, src = row.variant_src;
    if (src !== "recorded") { image = inferImage(post); link = linkWasMoved(row.text, post.message) ? 1 : 0; src = "inferred"; }
    let comments = Number((post.comments && post.comments.summary && post.comments.summary.total_count) || 0);
    if (link && comments > 0) comments--; // the Page's own link comment isn't engagement
    const reactions = Number((post.reactions && post.reactions.summary && post.reactions.summary.total_count) || 0);
    const shares = Number((post.shares && post.shares.count) || 0);
    const earnRaw = ins.content_monetization_earnings;
    const num = (x) => (x == null || !Number.isFinite(Number(x)) ? null : Number(x));
    await db.prepare(`INSERT INTO post_stats (post_id, fb_id, published_at, image, link_comment, variant_src, views, reach, clicks, link_clicks, reactions, comments, shares, earnings, raw, checked_at, checks, error)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, 1, ?17)
      ON CONFLICT(post_id) DO UPDATE SET fb_id = ?2, published_at = ?3, image = ?4, link_comment = ?5, variant_src = ?6, views = COALESCE(?7, post_stats.views), reach = COALESCE(?8, post_stats.reach), clicks = COALESCE(?9, post_stats.clicks),
        link_clicks = COALESCE(?10, post_stats.link_clicks), reactions = ?11, comments = ?12, shares = ?13, earnings = COALESCE(?14, post_stats.earnings), raw = ?15, checked_at = ?16, checks = post_stats.checks + 1, error = ?17`)
      .bind(row.id, row.fb_id, row.published_at, image, link, src, num(ins.post_media_view), num(ins.post_total_media_view_unique), clicks, linkClicks,
        reactions, comments, shares, earningsOf(earnRaw), JSON.stringify(ins).slice(0, 2000), now, insErr).run();
    return { ok: true, insErr };
  } catch (e) {
    const err = String(e.message || e).slice(0, 200);
    await db.prepare(`INSERT INTO post_stats (post_id, fb_id, published_at, checked_at, checks, error) VALUES (?1, ?2, ?3, ?4, 1, ?5)
      ON CONFLICT(post_id) DO UPDATE SET checked_at = ?4, checks = post_stats.checks + 1, error = ?5`).bind(row.id, row.fb_id, row.published_at, now, err).run();
    return { ok: false, err };
  }
}
// Diagnosis for blank views/reach: one recent post, each candidate metric alone, per API version. Read-only GETs.
async function insightsProbe(env) {
  if (!insightsOn(env)) throw new Error("post stats are off");
  const db = await postsDb(env);
  const row = await db.prepare("SELECT id, fb_id, page, published_at FROM posts WHERE state = 'published' AND fb_id IS NOT NULL AND fb_id NOT LIKE 'publer:%' AND published_at < ?1 ORDER BY published_at DESC LIMIT 1").bind(Date.now() - 6 * 3600000).first().catch(() => null)
    || await db.prepare("SELECT id, fb_id, published_at FROM posts WHERE state = 'published' AND fb_id IS NOT NULL AND fb_id NOT LIKE 'publer:%' AND published_at < ?1 ORDER BY published_at DESC LIMIT 1").bind(Date.now() - 6 * 3600000).first();
  if (!row) throw new Error("no published post older than 6 hours");
  const pg = (row.page && typeof fbPage === "function" && fbPage(env, row.page)) || fbPages(env)[0];
  const token = String(pg.token || "").trim();
  const metrics = ["post_media_view", "post_total_media_view_unique", "post_impressions", "post_impressions_unique", "post_impressions_organic", "post_engaged_users", "post_video_views", "post_reactions_by_type_total", "post_clicks"];
  const versions = [...new Set([env.FB_API_VERSION || "v25.0", "v24.0", "v25.0", "v26.0"])];
  const out = { post: row.id, fb_id: row.fb_id, published: localTime(row.published_at), results: {} };
  const ask = async (ver, path, params) => {
    const u = `https://graph.facebook.com/${ver}/${path}?${new URLSearchParams({ ...params, access_token: token })}`;
    try { const r = await fetch(u, { signal: AbortSignal.timeout(15000) }); const d = safeParse(await r.text()) || {};
      if (d.error) return `ERROR ${d.error.code || r.status}: ${String(d.error.message || "").slice(0, 120)}`;
      return JSON.stringify(d.data || d).slice(0, 200);
    } catch (e) { return "no answer: " + String(e.message || e).slice(0, 60); }
  };
  for (const ver of versions) {
    const res = (out.results[ver] = {});
    for (const m of metrics) res[m] = await ask(ver, `${row.fb_id}/insights`, { metric: m, period: "lifetime" });
    res["post_media_view (no period)"] = await ask(ver, `${row.fb_id}/insights`, { metric: "post_media_view" });
  }
  // A photo post also has a photo object; its insights may be served instead.
  const obj = await ask(versions[0], row.fb_id, { fields: "object_id,status_type,attachments{target}" });
  out.post_object = obj;
  const oid = (obj.match(/"object_id":"(\d+)"/) || obj.match(/"target":\{"id":"(\d+)"/) || [])[1];
  if (oid) out.photo_insights = { id: oid, post_media_view: await ask(versions[0], `${oid}/insights`, { metric: "post_media_view", period: "lifetime" }), post_impressions: await ask(versions[0], `${oid}/insights`, { metric: "post_impressions", period: "lifetime" }) };
  out.token = await ask(versions[0], "me", { fields: "id,name" });
  return out;
}
// Cron: read the posts that are due.
async function insightsCheck(env, force) {
  if (!insightsOn(env) || !env.SEEN) return null;
  const every = Number(env.INSIGHTS_EVERY_MINUTES || 15) * 60000;
  const last = Number((await env.SEEN.get("ins:last")) || 0);
  if (!force && Date.now() - last < every) return null;
  const pausedTill = Number((await env.SEEN.get("ins:pause")) || 0);
  if (!force && Date.now() < pausedTill) return null;
  await env.SEEN.put("ins:last", String(Date.now()));
  const db = await statsDb(env);
  await postsDb(env);
  // One-time fix: earnings saved before 2026-12-10 were cents saved as dollars.
  if (!(await env.SEEN.get("ins:cents"))) {
    await db.prepare("UPDATE post_stats SET earnings = earnings / 100.0 WHERE earnings IS NOT NULL").run();
    await env.SEEN.put("ins:cents", String(Date.now()));
  }
  // One-time: re-read posts saved with blank views/reach (before the one-metric-per-call fix), newest first.
  if (!(await env.SEEN.get("ins:mv4"))) {
    // Also re-reads earnings saved in cents (an object-shaped value missed the cents conversion).
    await db.prepare("UPDATE post_stats SET checked_at = 1 WHERE checked_at IS NOT NULL AND (views IS NULL OR earnings IS NULL)").run();
    await env.SEEN.put("ins:mv4", String(Date.now()));
  }
  const now = Date.now(), H = 3600000;
  const finalAge = Number(env.INSIGHTS_DAYS || 7) * 24 * H;
  const batch = Math.min(Math.max(Number(env.INSIGHTS_BATCH) || 8, 1), 25);
  // Due: never read (published in the last 30 days); younger than 48 h and read over 3 h ago; otherwise read over
  // 24 h ago; done once a read happened after the post turned INSIGHTS_DAYS old.
  const due = await db.prepare(`SELECT p.id, p.fb_id, p.text, p.published_at, s.image, s.link_comment, s.variant_src, s.checked_at, pp.page FROM posts p
      LEFT JOIN post_stats s ON s.post_id = p.id LEFT JOIN post_pages pp ON pp.post_id = p.id AND pp.fb_id = p.fb_id
      WHERE p.state = 'published' AND p.fb_id IS NOT NULL AND p.fb_id NOT LIKE 'publer:%' AND p.published_at > ?1
        AND p.published_at < ?3 - 0.75 * ?4
        AND (s.checked_at IS NULL OR s.checked_at < p.published_at + 0.75 * ?4
          OR (s.checked_at < p.published_at + ?2 AND ((?3 - p.published_at < 12 * ?4 AND s.checked_at < ?3 - 2 * ?4)
            OR (?3 - p.published_at >= 12 * ?4 AND ?3 - p.published_at < 48 * ?4 AND s.checked_at < ?3 - 6 * ?4)
            OR (?3 - p.published_at >= 48 * ?4 AND s.checked_at < ?3 - 20 * ?4) OR ?3 - p.published_at >= ?2)))
      ORDER BY (s.checked_at IS NULL) DESC, p.published_at DESC LIMIT ?5`)
    .bind(now - 30 * 24 * H, finalAge, now, H, batch).all();
  const bad = await insightsBad(env);
  let n = 0, errors = 0, lastErr = null, insErr = null, paused = null;
  for (const r of due.results || []) {
    const res = await statsFetchPost(env, db, r, bad);
    if (res.transient) {
      // Rate limited: wait an hour (INSIGHTS_PAUSE_MINUTES) before asking again; this post stays due.
      paused = Date.now() + Number(env.INSIGHTS_PAUSE_MINUTES || 60) * 60000;
      await env.SEEN.put("ins:pause", String(paused));
      lastErr = `${res.err} (paused until ${localTime(paused)})`; errors++;
      break;
    }
    n++;
    if (!res.ok) { errors++; lastErr = res.err; }
    if (res.insErr) insErr = res.insErr;
  }
  await env.SEEN.put("ins:bad3", JSON.stringify(bad));
  const st = { at: now, read: n, errors, error: lastErr || insErr || null, skipped_metrics: Object.keys(bad).filter((k) => k !== "__why").map((k) => (bad.__why && bad.__why[k] ? `${k} (${bad.__why[k]})` : k)) };
  if (n || force || paused) await env.SEEN.put("ins:status", JSON.stringify(st));
  return st;
}
const STAT_COLS = ["views", "reach", "reactions", "comments", "shares", "clicks", "link_clicks", "earnings"];
function statsType(text) { return String(text || "").split("\n")[0].split(" · ")[0].replace(/^[^\p{L}\p{N}]+/u, "").trim() || "Other"; }
function statsKey(r, by, env) {
  const img = r.image || "unknown", link = r.link_comment ? "link in comment" : "link in post";
  if (by === "image") return img;
  if (by === "link_comment") return link;
  if (by === "type") return statsType(r.text);
  if (by === "hour") { const h = Number(new Date(r.published_at).toLocaleString("en-US", { timeZone: ZONE, hour: "numeric", hourCycle: "h23" })); return `${String(h - (h % 3)).padStart(2, "0")}-${String(h - (h % 3) + 3).padStart(2, "0")}h`; }
  if (by === "day") return new Date(r.published_at).toLocaleDateString("en-US", { timeZone: ZONE, month: "short", day: "numeric" });
  return `${img} · ${link}`;
}
// Grouped averages (posts at least min_age_hours old, so young posts don't drag a group down) plus the posts.
async function postStats(env, a = {}) {
  if (!insightsOn(env)) throw new Error(usePubler(env) ? "post stats need PUBLISHER=facebook" : "post stats are off (needs FB_PAGE_ID, FB_PAGE_TOKEN and a D1 binding; INSIGHTS must not be off)");
  const db = await statsDb(env);
  await postsDb(env);
  const days = Math.min(Math.max(Number(a.days) || 14, 1), 90);
  const minAge = Math.max(Number(a.min_age_hours ?? 24), 0);
  const by = ["variant", "image", "link_comment", "type", "hour", "day"].includes(a.group_by) ? a.group_by : "variant";
  const now = Date.now();
  const rows = (await db.prepare(`SELECT s.*, p.text FROM post_stats s JOIN posts p ON p.id = s.post_id WHERE s.published_at > ?1 AND s.checked_at IS NOT NULL ORDER BY s.published_at DESC`)
    .bind(now - days * 86400000).all()).results || [];
  const groups = {};
  for (const r of rows) {
    if (now - r.published_at < minAge * 3600000 || r.views == null && r.reactions == null) continue;
    const k = statsKey(r, by, env);
    const g = (groups[k] = groups[k] || { group: k, posts: 0, sums: {}, n: {}, reachList: [] });
    g.posts++;
    for (const c of STAT_COLS) if (r[c] != null) { g.sums[c] = (g.sums[c] || 0) + Number(r[c]); g.n[c] = (g.n[c] || 0) + 1; }
    if (r.reach != null) g.reachList.push(Number(r.reach));
  }
  const round = (x, d = 1) => Math.round(x * 10 ** d) / 10 ** d;
  const summary = Object.values(groups).map((g) => {
    const avg = {};
    for (const c of STAT_COLS) if (g.n[c]) avg[c] = round(g.sums[c] / g.n[c], c === "earnings" ? 3 : 1);
    const eng = (g.sums.reactions || 0) + (g.sums.comments || 0) + (g.sums.shares || 0);
    const sorted = g.reachList.sort((x, y) => x - y);
    return { group: g.group, posts: g.posts, avg, median_reach: sorted.length ? sorted[Math.floor(sorted.length / 2)] : null,
      engagement_per_100_reached: g.sums.reach ? round((100 * eng) / g.sums.reach, 2) : null,
      link_clicks_per_100_reached: g.sums.reach && g.n.link_clicks ? round((100 * g.sums.link_clicks) / g.sums.reach, 2) : null,
      earnings_total: g.n.earnings ? round(g.sums.earnings, 2) : null };
  }).sort((x, y) => y.posts - x.posts);
  const st = safeParse((env.SEEN && (await env.SEEN.get("ins:status"))) || "null");
  const limit = Math.min(Math.max(Number(a.limit) || 60, 0), 300);
  return {
    group_by: by, days, min_age_hours: minAge, summary,
    posts: rows.slice(0, limit).map((r) => ({ id: r.post_id, published: localTime(r.published_at), age_hours: Math.round((now - r.published_at) / 3600000),
      title: String(r.text || "").split("\n")[0].slice(0, 110), image: r.image || "unknown", link_comment: !!r.link_comment, variant: r.variant_src || null,
      views: r.views, reach: r.reach, reactions: r.reactions, comments: r.comments, shares: r.shares, clicks: r.clicks, link_clicks: r.link_clicks,
      earnings: r.earnings, checked: r.checked_at ? localTime(r.checked_at) : null, error: r.error || undefined, raw: a.raw ? r.raw : undefined })),
    earnings: rows.some((r) => r.earnings != null) ? "content_monetization_earnings (Meta's estimate, page currency)" : "none returned yet: Facebook gives post earnings only to pages in Content Monetization, and only once a post has earned",
    last_check: st ? { at: localTime(st.at), read: st.read, errors: st.errors, error: st.error, skipped_metrics: st.skipped_metrics } : null,
    notes: "views = post_media_view; reach = post_total_media_view_unique (unique viewers); comments exclude the Page's own link comment; variant 'inferred' = published before tracking (image read from the photo's shape). Incident type drives reach far more than the image: compare variants within a type (group_by type) before drawing conclusions, and only on posts at least 24-48 h old.",
  };
}

async function postsCron(env) {
  if (!reviewOn(env)) return;
  const db = await postsDb(env);
  const now = Date.now();
  if (publisherReady(env)) {
    const due = await db.prepare("SELECT id, version, text, image FROM posts WHERE state = 'scheduled' AND auto_post_at <= ?1 ORDER BY id LIMIT 5").bind(now).all();
    // SAFETY: cap auto-posts per hour and per day (AUTO_POST_MAX_PER_HOUR, default 6; AUTO_POST_MAX_PER_DAY, default 30).
    // Over the cap, a due auto-post becomes a draft for the owner instead.
    // During a storm (the tracker is ACTIVE) both caps are doubled: serious crashes and fires, which never go into the
    // roundup, come faster than on any other day (owner 2026-12-27).
    const storm = (due.results || []).length ? await noteGet(env, "storm").catch(() => null) : null;
    const room = storm && /ACTIVE/.test(String(storm.text).split("\n")[0]) && now - Number(storm.updated_at) < 3 * 3600000 ? 2 : 1;
    const perHour = room * envNum(env, "AUTO_POST_MAX_PER_HOUR", 6), perDay = room * envNum(env, "AUTO_POST_MAX_PER_DAY", 30);
    const cnt = async (ms) => Number(((await db.prepare("SELECT COUNT(*) AS n FROM posts WHERE published_by = 'worker' AND published_at > ?1").bind(now - ms).first()) || {}).n || 0);
    let hourN = (due.results || []).length ? await cnt(3600000) : 0, dayN = (due.results || []).length ? await cnt(86400000) : 0;
    for (const r of due.results || []) {
      if (hourN >= perHour || dayN >= perDay || String(env.AUTO_POST || "off").toLowerCase() !== "on") {
        await changePost(env, r.id, "worker", r.version, { state: "draft", auto_post_at: null }, String(env.AUTO_POST || "off").toLowerCase() !== "on" ? "held: AUTO_POST is off" : "held: auto-post limit reached")
          .catch((e) => console.warn("auto-post hold skipped (post changed; next minute)", r.id, String(e)));
        console.warn("auto-post held as draft", r.id);
        continue;
      }
      const held = autoPostHold(env, r.text, r.image) || mapHold(env, r.image);
      if (held) {
        await changePost(env, r.id, "worker", r.version, { state: "draft", auto_post_at: null }, `held: ${held}`)
          .catch((e) => console.warn("auto-post hold skipped (post changed; next minute)", r.id, String(e)));
        console.warn("auto-post held by content gate", r.id, held);
        continue;
      }
      hourN++; dayN++;
      // Publish exactly the version the gate just checked: if the bot changed it meanwhile, it waits a minute.
      try { await publishPost(env, r.id, "worker", r.version); console.log("auto-post published", r.id); }
      catch (e) { console.error("auto-post failed", r.id, String(e)); }
    }
    await retryCopies(env, db).catch((e) => console.warn("copy retry", String(e)));
    await autoShare(env, db).catch((e) => console.warn("auto share", String(e)));
  }
  // A publish that died mid-way (Worker restart) is retried as failed after 5 minutes.
  await db.prepare("UPDATE posts SET state = 'failed', error = 'publish interrupted; check Facebook before retrying', version = version + 1 WHERE state = 'publishing' AND updated_at < ?1").bind(now - 5 * 60000).run();
  const staleH = Number(env.STALE_DRAFT_HOURS || 12);
  await db.prepare("UPDATE posts SET state = 'expired', updated_at = ?1, version = version + 1 WHERE state = 'draft' AND updated_at < ?2").bind(now, now - staleH * 3600000).run();
  // Ongoing incidents keep context wakes frequent.
  const idleMs = Number(env.ACTIVE_IDLE_MINUTES ?? 90) * 60000;
  const recent = await db.prepare("SELECT text FROM posts WHERE state IN ('draft', 'scheduled', 'published') AND updated_at > ?1").bind(now - idleMs).all();
  if ((recent.results || []).some((r) => isOngoingText(r.text)) && env.SEEN) await env.SEEN.put("ctx:active", String(now), { expirationTtl: 3600 });
}

// --- Connector tools for posts (listed whenever a D1 database is bound) ---
const POST_TOOLS = [
  {
    name: "post_list",
    description: "Drafts and scheduled auto-posts (any age) and posts published in the last 24 hours, each with id, state, version, full text and image parameters. Read-only. Use it in step 2 and before every post_update.",
    inputSchema: { type: "object", properties: { hours: { type: "integer", description: "How far back to list published posts (default 24, at most 72)." } } },
  },
  {
    name: "post_create",
    description: "Create a private draft (default) or, only for an incident that meets AUTO-POST, a scheduled auto-post (auto_post_minutes = AUTO_POST_DELAY_MINUTES). A crash or fire left a draft in a county that may auto-post needs hold; \"location\" is refused when the header prints a road. A second post for the same kind of call on the same road and county within 30 minutes is refused and names the first: add to that one. text is the complete post. image is the map image parameters (e, l1, l2, l3, mode, q or lat+lon, or pts for a storm roundup, optional z), never a URL. incident_id links the tracking record. Leave nothing out of image: a missing image or line is filled from the header, and an auto-post without a map point becomes a draft when due (map_warning). Returns id and version, and with a q image also image: where the map landed (the point is saved as lat/lon) or 'map NOT FOUND' with how to fix it (post_update with a better q or lat/lon). With a lat/lon image, image says what is at the point (city or village, community, Ohio township) for a place with no town. checks: header-line slips the Worker could not fix (no town, \"State Route\" outside Ohio, a block not ending in 00); fix them with post_update.",
    inputSchema: { type: "object", required: ["text"], properties: {
      text: { type: "string" }, incident_id: { type: "integer" }, auto_post_minutes: { type: "integer" },
      hold: { type: "string", enum: HOLD_REASONS, description: "Why a crash or fire is a draft and not an auto-post: not_confirmed = no CONFIRMED condition is met; location = no listed or STRONG road, block or intersection, and no clearly named business or landmark (one needs no road); sensitive = SENSITIVE, SERIOUS (when those stay drafts) or a person struck by a train; category = its category is not auto; unclear = it is doubtful that it happened, or two incidents may be mixed." },
      heard: { type: "string", description: "For a crash or fire held over its location, with no location in its header, or auto-posting with only a county map: the house number and road exactly as the radio said it (\"259 UPPER BIG CREEK\"; several separated by \";\", a town after a comma), or \"none\". The Worker looks it up on the map and refuses the hold when the map has it." },
      note: { type: "string", description: "With hold: the detail, in a few words. DRY RUN: \"dry run: would auto-post (<category>: <confirming words>)\". Saved in the post's history." },
      image: { type: "object", properties: { e: { type: "string" }, l1: { type: "string" }, l2: { type: "string" }, l3: { type: "string" }, mode: { type: "string" }, q: { type: "string" }, lat: { type: "string" }, lon: { type: "string" }, z: { type: "string" }, pts: { type: "string", description: "Storm roundups only, with mode \"pins\": \"<lat>,<lon>;<lat>,<lon>~\", one per bullet; \"<community>, <County> County, <ST>~\" when only the community is known." } } },
    } },
  },
  {
    name: "post_update",
    description: "Replace a post's text (draft, scheduled or published; a published post is edited on Facebook), or change single lines of it with lines. version must be the version you just read; if the post changed since (an owner edit), the update is refused and you must read it again and apply your change to the current text. image may be changed on any post (a new q is looked up again; the answer's image says where the map landed). On a published post the new image is swapped on Facebook (posts made with an attached photo); the answer's image says whether it was, and an older post keeps its photo for the owner to replace by hand. When an edit to a published post changes what the image shows (place, town, label), send the matching image too. With a lat/lon image, image says what is at the point (city or village, community, Ohio township) for a place with no town. checks: header-line slips the Worker could not fix (no town, \"State Route\" outside Ohio, a block not ending in 00); fix them with post_update.",
    inputSchema: { type: "object", required: ["id", "version"], properties: {
      id: { type: "integer" }, version: { type: "integer" }, text: { type: "string", description: "The whole new text. Leave it out when you send lines, or to change only the image." },
      lines: { type: "object", description: "In place of text, for a long post (a storm roundup): only the lines that change.", properties: {
        add: { type: "array", items: { type: "object", required: ["under", "line"], properties: { under: { type: "string", description: "The county line the bullet goes under, as in the post: \"Mercer County, WV\"" }, line: { type: "string" } } } },
        replace: { type: "array", items: { type: "object", required: ["find", "line"], properties: { find: { type: "string", description: "The start of one line, enough to match only that line" }, line: { type: "string", description: "The whole new line; \"\" takes a bullet out" } } } },
      } }, note: { type: "string" },
      image: { type: "object", properties: { e: { type: "string" }, l1: { type: "string" }, l2: { type: "string" }, l3: { type: "string" }, mode: { type: "string" }, q: { type: "string" }, lat: { type: "string" }, lon: { type: "string" }, z: { type: "string" }, pts: { type: "string", description: "Storm roundups only, with mode \"pins\": \"<lat>,<lon>;<lat>,<lon>~\", one per bullet; \"<community>, <County> County, <ST>~\" when only the community is known." }, add_pts: { type: "string", description: "Storm roundups: points in the same form to add to the ones the image already has, so pts need not be sent again." } } },
    } },
  },
  {
    name: "map_address",
    description: "Read-only. Look an address or road up on the map inside one county, before you leave it out of a post or hold a post over it. address = the words the radio used (\"259 UPPER BIG CREEK\", or two roads that meet, \"28TH STREET AND LOUISA STREET\"; no road word added that nobody said: \"3100 LOUISA\"), county = \"Lincoln County, WV\", town = the town heard or the paged department's town, if any. found true = the map has that house number (exact_number) or that road by the same name in that county: it is verified (ROAD CHECK 3), and location, town, lat, lon and mode are what to write. The town is the city or village whose limits the address is inside, whatever town was given; town_note says when that is not the town given or the mailing town. also = the same address elsewhere in the county: the paged department's area decides. other_county = that county has no such address, but the bordering county named there has the exact number, street and town (a city department working over the line): write that county in the header and on image line 3. Give the town, or the next county is not tried. roads_found (two roads): the map lacks the crossing but has these roads; they are verified and stay in the post, and next says where the point goes. found false without it = not on the map; nearest is only what the map offered instead.",
    inputSchema: { type: "object", required: ["address", "county"], properties: { address: { type: "string" }, county: { type: "string" }, town: { type: "string" } } },
  },
  {
    name: "post_supersede",
    description: "Retire a duplicate draft (it disappears from review). reason names the kept post. Drafts only.",
    inputSchema: { type: "object", required: ["id", "reason"], properties: { id: { type: "integer" }, reason: { type: "string" } } },
  },
  {
    name: "post_stats",
    description: "Read-only Facebook engagement for published posts (views, unique viewers, reactions, comments, shares, clicks, link clicks, estimated earnings), grouped by image variant and link-in-comment use, or by incident type, time of day or day. For comparing post formats on request; the scribe runs never need it.",
    inputSchema: { type: "object", properties: {
      days: { type: "integer", description: "Posts published in the last N days (default 14, at most 90)." },
      group_by: { type: "string", enum: ["variant", "image", "link_comment", "type", "hour", "day"], description: "variant (default) = image variant + link placement." },
      min_age_hours: { type: "integer", description: "Only posts at least this old count in the group averages (default 24)." },
      limit: { type: "integer", description: "How many single posts to list (default 60, at most 300; 0 for none)." },
      raw: { type: "boolean", description: "Include each listed post's raw insights answer (diagnosis)." },
      probe: { type: "boolean", description: "Diagnose blank views/reach: ask Facebook for each views/reach metric name on one recent post, across Graph API versions, and return what each answer was. Read-only." },
      main_shares: { type: "boolean", description: "Instead of stats: the main Page share settings in force, and each post on another Page in the last N days (default 7, at most 30) with its share, or why it was not shared. Read-only." },
    } },
  },
  {
    name: "post_pull_back",
    description: "Turn a scheduled auto-post back into a private draft before it publishes (AUTO-POST, Pull back).",
    inputSchema: { type: "object", required: ["id", "reason"], properties: { id: { type: "integer" }, reason: { type: "string" } } },
  },
];

async function postTool(name, a, env) {
  if (name === "post_stats") return a.main_shares ? await shareReport(env, Math.min(Math.max(Number(a.days) || 7, 1), 30)) : a.probe ? await insightsProbe(env) : await postStats(env, a);
  if (name === "map_address") {
    const cross = heardCross(a.address);
    if (cross) return await mapCross(env, cross, a.county, String(a.town || "").trim());
    const list = heardAddresses(a.address);
    if (!list.length) throw new Error('address needs a house number and road, a road, or two roads that meet ("259 UPPER BIG CREEK", "LOWER FALLS ROAD", "28TH STREET AND LOUISA STREET")');
    return await mapAddress(env, list[0], a.county, String(a.town || "").trim());
  }
  const db = await postsDb(env);
  const now = Date.now();
  if (name === "post_list") {
    const hours = Math.min(Math.max(Number(a.hours) || 24, 1), 72);
    // NWS alert posts (WX_POST) belong to the Worker: the bot never sees or edits them.
    const rows = await db.prepare(`SELECT * FROM posts WHERE (state IN ('draft', 'scheduled', 'publishing', 'failed') OR (state = 'published' AND published_at > ?1)) AND id NOT IN (SELECT post_id FROM wx_posts) ORDER BY id`).bind(now - hours * 3600000).all();
    return { posts: (rows.results || []).map(postOut), facebook: publisherReady(env) ? "connected" : "not connected", publisher: publisherName(env) };
  }
  if (name === "post_create") {
    const text = applyFooter(env, tidyPostText(String(a.text || "").trim()));
    if (!text) throw new Error("text is required");
    const fill = fillImage(env, cleanImage(a.image), text);
    const { img, note: mapNote0 } = await locateImage(env, await pointFromHeader(env, cleanImage(fill.img), text), text);
    const mapNote = fill.filled ? `${mapNote0 || "image"} (lines or place filled by the Worker from the header: check them, and send a better image with post_update if they are wrong)` : mapNote0;
    let mins = Number(a.auto_post_minutes);
    let scheduled = Number.isFinite(mins) && mins > 0;
    // SAFETY (not left to the prompt): auto-posts only when the Worker's AUTO_POST is "on", and never
    // sooner than AUTO_POST_DELAY_MINUTES (default 5), so the owner always has time to hold one.
    if (scheduled && String(env.AUTO_POST || "off").toLowerCase() !== "on") scheduled = false;
    if (scheduled) mins = Math.max(mins, envNum(env, "AUTO_POST_DELAY_MINUTES", 5), 1);
    // FIRE AND RESCUE: URGENT_AUTO_POST_DELAY_MINUTES (when set) replaces the delay for a structure fire,
    // entrapment, water rescue or explosion (the header's type), so those go out sooner. Never under 1 minute.
    if (scheduled && env.URGENT_AUTO_POST_DELAY_MINUTES && FAST_TYPE.test(text.split("\n")[0].split("·")[0])) mins = envNum(env, "URGENT_AUTO_POST_DELAY_MINUTES", mins);
    // GUNFIRE: a resolved Shots Fired or Shooting post (someone in custody, scene secure) goes out at once (owner
    // 2026-12-13: the risk the delay guards against is gone); still a scheduled auto-post the push links to, 1 minute out.
    if (scheduled && GUNFIRE_TYPE.test(text.split("\n")[0]) && !gunfireHold(text.split(FOOTER_START)[0])) mins = 1;
    let held = scheduled ? autoPostHold(env, text, img) : null;
    // SAFETY: only a fresh incident may auto-post. An incident (or its first post) older than
    // AUTO_POST_MAX_AGE_MINUTES (default 60) stays a draft, so old drafts are never bulk-posted
    // when auto-posting is widened or new traffic touches them hours later.
    if (scheduled && !held && a.incident_id != null) {
      const maxAge = envNum(env, "AUTO_POST_MAX_AGE_MINUTES", 60);
      const inc = await db.prepare("SELECT MIN(t) AS t FROM (SELECT created_at AS t FROM incidents WHERE id = ?1 UNION ALL SELECT created_at AS t FROM posts WHERE incident_id = ?1)").bind(Number(a.incident_id)).first().catch(() => null);
      if (!inc || !inc.t) held = `incident ${a.incident_id} not found (its age can't be checked)`;
      else if (now - inc.t > maxAge * 60000) held = `incident is older than ${maxAge} minutes`;
    }
    if (held) scheduled = false;
    const note = String(a.note || "").trim().slice(0, 300);
    // Only a draft the scribe chose: one it asked to auto-post already has the Worker's own answer (held).
    const asked = Number.isFinite(Number(a.auto_post_minutes)) && Number(a.auto_post_minutes) > 0;
    const refusal = asked ? null : draftHoldRefusal(env, text, img, a.hold, note);
    if (refusal) throw new Error(refusal);
    const onMap = await mapBeforeHold(env, db, text, a.hold, note, a.heard, now, asked, img);
    if (onMap) throw new Error(onMap);
    // The duplicate check and the save are one step for overlapping runs: the row goes in only if no post was added
    // since the check (MAX(id) unchanged); otherwise the check runs again, now seeing the other run's post.
    const incidentId = a.incident_id == null ? null : Number(a.incident_id);
    const dupMin = String(env.DUPLICATE_POST_MINUTES ?? "").trim() === "0" ? 0 : envNum(env, "DUPLICATE_POST_MINUTES", 30);
    const key = dupMin > 0 ? dupKey(text) : null;
    // Two overlapping runs starting the same storm's roundup: the second is told to add to the first.
    if (asked && ROUNDUP.test(text)) {
      const mine = roundupCounties(text);
      const open = ((await db.prepare("SELECT id, state, text FROM posts WHERE created_at > ?1 AND state IN ('scheduled', 'publishing', 'published') ORDER BY id").bind(now - 30 * 60000).all()).results || [])
        .find((p) => ROUNDUP.test(p.text) && roundupCounties(p.text).some((c) => mine.includes(c)));
      if (open) throw new Error(`Nothing was saved: roundup post ${open.id} (${open.state}) is already open for this storm. Read it with post_list and add your bullets to it with post_update.`);
    }
    let r = null;
    for (let i = 0; i < 5 && !r; i++) {
      const seen = Number((await db.prepare("SELECT COALESCE(MAX(id), 0) AS n FROM posts").first()).n);
      if (key) {
        const rows = (await db.prepare("SELECT id, state, version, text, incident_id FROM posts WHERE created_at > ?1 AND state IN ('draft', 'scheduled', 'publishing', 'published', 'failed') ORDER BY id")
          .bind(now - dupMin * 60000).all()).results || [];
        const d = duplicateOf(key, rows, asked ? incidentId : null);
        if (d) throw new Error(`Nothing was saved: post ${d.id} (${d.state}${d.incident_id == null ? "" : `, incident ${d.incident_id}`}) is already up for the same kind of call on the same road: "${d.text.split("\n")[0]}". Read it with post_list and add only what it lacks with post_update (step 4B). If you made a tracking record for this post, move its details to that post's record and incident_end yours. If the radio clearly shows a separate call, leave that post alone and log "not posted, second call near post ${d.id}: <what was heard>". Do not reword the header to get past this.`);
      }
      r = await db.prepare(`INSERT INTO posts (incident_id, state, text, image, auto_post_at, created_at, updated_at, version, last_by)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?6, 1, 'bot' WHERE (SELECT COALESCE(MAX(id), 0) FROM posts) = ?7 RETURNING *`)
        .bind(incidentId, scheduled ? "scheduled" : "draft", text, img ? JSON.stringify(img) : null, scheduled ? now + mins * 60000 : null, now, seen).first();
    }
    if (!r) throw new Error("Nothing was saved: other posts were being saved at the same moment. Send it again.");
    await savePostVersion(db, r.id, 1, "bot", text, (scheduled ? `auto-post in ${mins} min` : held ? `draft (auto-post held by Worker: ${held})` : "draft") + (!asked && a.hold ? ` · hold: ${String(a.hold).slice(0, 30)}` : "") + (note ? ` · ${note}` : ""));
    await notifyPost(env, r, "created", note);
    const noMap = scheduled ? mapHold(env, img) : null;
    const checks = [...headerChecks(text), ...labelChecks(text), ...entrapmentChecks(text), ...wordingChecks(text)];
    return { id: r.id, version: 1, state: r.state, auto_post_at: scheduled ? localTime(r.auto_post_at) : null, ...(held ? { held: `auto-post held by Worker: ${held}; it is a private draft` } : {}), ...(checks.length ? { checks } : {}), ...(mapNote ? { image: mapNote } : {}),
      ...(noMap ? { map_warning: `${noMap}: fix the image with post_update (lat/lon from the road file, or a q the map finds) before ${localTime(r.auto_post_at)}, or the Worker turns this auto-post into a draft` } : {}) };
  }
  if (["post_update", "post_supersede", "post_pull_back"].includes(name) && (await wxRows(db, [a.id])).size) throw new Error(`post ${a.id} is an NWS alert post: the Worker keeps it up to date; leave it alone`);
  if (name === "post_update") {
    const cur = await db.prepare("SELECT * FROM posts WHERE id = ?1").bind(Number(a.id)).first();
    if (!cur) throw new Error(`no post ${a.id}`);
    if (Number(a.version) !== cur.version) {
      const who = cur.last_by === "owner" ? "the owner edited it" : `changed by ${cur.last_by}`;
      throw new Error(`post ${cur.id} changed since you read it (${who}; now version ${cur.version}). Read it again with post_list and apply your change to the current text; never undo the owner's edits.`);
    }
    if (a.lines != null && a.text != null) throw new Error("refused: send either text (the whole post) or lines, not both.");
    const raw = tidyPostText(a.lines != null ? patchLines(cur.text, a.lines) : a.text == null && a.image ? String(cur.text) : String(a.text || "").trim(), cur.text);
    const text = cur.state === "published" ? raw : applyFooter(env, raw);
    if (!text) throw new Error("text is required");
    if (postChange(cur.text, text).kind === "timeout") await refuseUnsettled(env, db, Date.now(), cur.incident_id, "time out");
    // A roundup that is auto-posting never takes in a county that may not auto-post. One the owner published may.
    if (ROUNDUP.test(text) && (cur.state === "scheduled" || (cur.state === "published" && cur.published_by === "worker"))) {
      const had = roundupDraftOnly(env, cur.text), no = roundupDraftOnly(env, text).filter((c) => !had.includes(c));
      if (no.length) throw new Error(`refused: post ${cur.id} is an auto-posted roundup and ${no.join("; ")} may not auto-post. Leave that county's calls out of it and put them in the draft roundup for the draft-only counties (WEATHER MODE, AUTO-POSTING A ROUNDUP).`);
    }
    let row, mapNote = null, imageNotice = null;
    const mergeImage = (img) => {
      // A partial image (e.g. only a new q) keeps the current lines and emoji instead of wiping them.
      const merged = { ...(safeParse(cur.image || "null") || {}), ...img };
      if (img.add_pts) { img = { ...img, pts: [img.pts || merged.pts, img.add_pts].filter(Boolean).join(";") }; merged.pts = img.pts; }
      if (img.q && !img.lat) { delete merged.lat; delete merged.lon; }
      if (img.lat && !img.q) delete merged.q;
      // One place replaces a storm map's points, and points (cleanImage) replace the one place.
      if (!img.pts && (img.q || img.lat)) delete merged.pts;
      if (img.pts && !img.z) delete merged.z;
      return cleanImage(merged);
    };
    if (cur.state === "published") {
      row = cur;
      if (text !== String(cur.text).trim()) {
        checkLiveTimeout(env, cur, text);
        await checkLiveDrift(env, db, cur, text);
        checkLiveEdit(env, cur.text, text);
        row = await updateLivePost(env, cur, "bot", text, a.note);
      }
      if (a.image && typeof a.image === "object" && cameraPhotoLocked(env, cur)) {
        mapNote = "image NOT changed: this live post went out with a traffic camera picture, and that photo is kept (only the owner replaces it). Don't send image for this post again.";
      } else if (a.image && typeof a.image === "object") {
        // Saved, then swapped on Facebook (posts made with an attached photo). Older posts keep their photo and
        // the owner replaces it by hand from the review page.
        const { img, note } = await locateImage(env, await pointFromHeader(env, mergeImage(a.image), text), text);
        const val = img ? JSON.stringify(img) : null;
        if (val !== row.image) {
          // The same guards as a live text edit: content checks on the new image text, and the hourly limit.
          const newLines = imageLines(img), oldLines = imageLines(row.image);
          const bad = newLines !== oldLines ? contentHold(newLines) : null;
          if (bad) throw new Error(`refused: the new image text for live post ${cur.id} has ${bad}. Leave the image as it is and say so in the run log.`);
          if (row === cur) await checkLiveDrift(env, db, cur, text, true);
          row = await changePost(env, cur.id, "bot", row.version, { image: val }, REDRAW_NOTE);
          mapNote = [note, await swapLivePhoto(env, row)].filter(Boolean).join("; ") || "image redrawn";
          imageNotice = `🖼️ ${mapNote}`;
        }
      }
    } else if (["draft", "scheduled", "failed"].includes(cur.state)) {
      const fields = { text };
      let img;
      if (a.image && typeof a.image === "object") ({ img, note: mapNote } = await locateImage(env, await pointFromHeader(env, mergeImage(a.image), text), text));
      if (img === undefined && imagesOn(env)) {
        // A draft still missing its image (or some of its lines) gets them from the new header.
        const old = safeParse(cur.image || "null");
        const fill = fillImage(env, old, text);
        if (fill.filled) ({ img, note: mapNote } = await locateImage(env, cleanImage(fill.img), text));
      }
      if (img !== undefined) fields.image = img ? JSON.stringify(img) : null;
      row = await changePost(env, cur.id, "bot", a.version, fields, a.note);
    } else {
      throw new Error(`post ${cur.id} is ${cur.state}; it cannot be updated`);
    }
    if (row.text !== cur.text || cur.state !== "published") await notifyPost(env, row, "updated", null, cur.text);
    else if (imageNotice) await notifyPost(env, row, "updated", imageNotice, cur.text);
    const checks = [...headerChecks(text), ...labelChecks(text), ...entrapmentChecks(text), ...wordingChecks(text), ...(a.image && typeof a.image === "object" ? [] : stormMapChecks(env, cur.text, text))];
    return { id: row.id, version: row.version, state: row.state, ...(checks.length ? { checks } : {}), ...(mapNote ? { image: mapNote } : {}) };
  }
  if (name === "post_supersede") {
    const cur = await db.prepare("SELECT state, version FROM posts WHERE id = ?1").bind(Number(a.id)).first();
    if (!cur) throw new Error(`no post ${a.id}`);
    if (cur.state !== "draft") throw new Error(`post ${a.id} is ${cur.state}; only drafts can be superseded`);
    // Tied to the version read: if the owner publishes it in between, this is refused instead of hiding a live post.
    const row = await changePost(env, Number(a.id), "bot", cur.version, { state: "superseded", note: String(a.reason || "").slice(0, 300) }, `superseded: ${a.reason || ""}`);
    return { id: row.id, state: row.state };
  }
  if (name === "post_pull_back") {
    const r = await db.prepare("UPDATE posts SET state = 'draft', auto_post_at = NULL, updated_at = ?1, version = version + 1, last_by = 'bot', note = ?2 WHERE id = ?3 AND state = 'scheduled' RETURNING *")
      .bind(now, `pulled back: ${String(a.reason || "").slice(0, 300)}`, Number(a.id)).first();
    if (!r) throw new Error(`post ${a.id} is not a scheduled auto-post (it may already be published)`);
    await savePostVersion(db, r.id, r.version, "bot", r.text, `pulled back: ${a.reason || ""}`);
    // The owner hears about every pull back (a suspect at large, a confirmation that was wrong): it is a post they expected.
    try {
      const header = String(r.text || "").split("\n")[0], link = postLink(env, r.id), why = `Pulled back to a draft: ${String(a.reason || "").slice(0, 300)}`;
      if (env.PUSHOVER_TOKEN && env.PUSHOVER_USER) await sendPushover(env, `↩️ ${header}`.slice(0, 100), why, Number(env.PUSHOVER_PULLBACK_PRIORITY ?? 0), link ? { url: link, title: "Open this draft" } : null);
      const hook = env.DISCORD_WEBHOOK_DRAFTS || env.DISCORD_WEBHOOK_URL;
      if (hook) await sendDiscord(env, `↩️ Pulled back: ${header}`, why, 0xe67e22, hook, link);
    } catch (e) { console.warn("pull back notice failed", String(e)); }
    return { id: r.id, state: r.state, version: r.version };
  }
  throw new Error(`unknown tool ${name}`);
}


// Public privacy policy and data-deletion page for the Meta app (GET /privacy, /data-deletion).
function privacyPage(env) {
  const esc = (x) => String(x).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const name = esc(env.PRIVACY_NAME || env.PAGE_NAME || "TLR Scribe");
  const contact = env.PRIVACY_EMAIL ? `<a href="mailto:${esc(env.PRIVACY_EMAIL)}">${esc(env.PRIVACY_EMAIL)}</a>` : "a message to our Facebook page";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Privacy policy · ${name}</title>
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:720px;margin:40px auto;padding:0 20px;color:#1d1f23}h1{font-size:26px}h2{font-size:19px;margin-top:28px}</style></head><body>
<h1>Privacy policy</h1>
<p>This policy covers the ${name} publishing app, which posts public-safety incident updates to the ${name} Facebook page. Last updated November 26, 2026.</p>
<h2>What the app does</h2>
<p>The app writes posts about fire, crash, law enforcement and weather incidents, based on public scanner radio traffic, and publishes them to our own Facebook page. Posts are reviewed by the page owner or follow fixed publishing rules.</p>
<h2>Information we collect from Facebook users</h2>
<p>None. The app does not log anyone in, does not read profiles, messages, comments or reactions, and does not collect, store or share personal data about Facebook users. It uses Facebook only to publish and edit posts on our own page.</p>
<h2>Information in posts</h2>
<p>Posts leave out personal details such as names, phone numbers, license plates, dates of birth and apartment numbers. If you believe a post contains information about you that should not be there, contact us and we will review and correct or remove it.</p>
<h2>Data deletion</h2>
<p>Because the app stores no data about Facebook users, there is nothing to delete on our side. To ask for a post to be corrected or removed, or for any other privacy request, send ${contact}. We respond to requests promptly.</p>
<h2>Contact</h2>
<p>${name}: ${contact}.</p>
</body></html>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
}

async function fbTokenAlert(env, why, page) {
  try {
    const key = page && page.key !== "main" ? `fb:tokenalert:${page.key}` : "fb:tokenalert";
    if (env.SEEN && (await env.SEEN.get(key))) return;
    if (env.SEEN) await env.SEEN.put(key, "1", { expirationTtl: 6 * 3600 });
    const which = page && multiPage(env) ? ` for ${page.title}` : "";
    const msg = `Facebook refused the Page token${which} (${String(why).slice(0, 200)}). Posts can't publish there until ${(page && page.tokenVar) || "FB_PAGE_TOKEN"} is replaced.`;
    if (env.PUSHOVER_TOKEN && env.PUSHOVER_USER) await sendPushover(env, "⚠️ Facebook token problem", msg, 1);
    const hook = env.DISCORD_WEBHOOK_LOG || env.DISCORD_WEBHOOK_URL;
    if (hook) await sendDiscord(env, "⚠️ Facebook token problem", msg, 0xe67e22, hook);
  } catch (e) { console.warn("token alert failed", String(e)); }
}

// ---------------------------------------------------------------------------
// SETTINGS PANEL (/review, ⚙️ Settings tab): change the Worker's settings without opening Cloudflare.
// Values saved in the panel live in D1 (settings) and are laid over the Worker's own variables at the start of
// every request and cron run (withSettings), so every part of the Worker sees them as env.X. A panel value wins
// over the Cloudflare value; clearing it falls back to Cloudflare, then to the default.
// SECURITY:
// - Only settings in SETTINGS (and the extra-Page keys) can be saved; anything else is refused. The settings that
//   guard the panel itself, the connector and the webhook (CLOUDFLARE_ONLY) never come from the panel.
// - Secrets are encrypted (AES-256-GCM, key derived from the SETTINGS_KEY Worker secret, the setting's name bound
//   as associated data) and are write-only: the panel shows only whether one is set, never its value.
// - An address that receives a secret (the Claude trigger, ThinLine) can only be changed together with that secret,
//   so a changed address can never be handed a secret saved for another one.
// - Writes need a Cloudflare Access sign-in (the REVIEW_TOKEN fallback can read but not write, unless Access is not
//   set up at all). Every change is kept in settings_history with who made it; secrets are logged as "set".
// - SETTINGS_LOCK (Cloudflare variable, comma-separated names) pins settings to their Cloudflare values;
//   SETTINGS_PANEL=off ignores every panel value (an emergency switch).
// ---------------------------------------------------------------------------
const US_COUNTIES = {"AK":"02|013 Aleutians East Borough|016 Aleutians West Census Area|020 Anchorage Municipality|050 Bethel Census Area|060 Bristol Bay Borough|066 Copper River Census Area|068 Denali Borough|070 Dillingham Census Area|090 Fairbanks North Star Borough|100 Haines Borough|105 Hoonah-Angoon Census Area|110 Juneau City and Borough|122 Kenai Peninsula Borough|130 Ketchikan Gateway Borough|150 Kodiak Island Borough|158 Kusilvak Census Area|158 Wade Hampton Census Area|164 Lake and Peninsula Borough|170 Matanuska-Susitna Borough|180 Nome Census Area|185 North Slope Borough|188 Northwest Arctic Borough|195 Petersburg Census Area|195 Petersburg Borough|198 Prince of Wales-Hyder Census Area|220 Sitka City and Borough|230 Skagway Municipality|240 Southeast Fairbanks Census Area|261 Valdez-Cordova Census Area|275 Wrangell City and Borough|282 Yakutat City and Borough|290 Yukon-Koyukuk Census Area","AL":"01|001 Autauga County|003 Baldwin County|005 Barbour County|007 Bibb County|009 Blount County|011 Bullock County|013 Butler County|015 Calhoun County|017 Chambers County|019 Cherokee County|021 Chilton County|023 Choctaw County|025 Clarke County|027 Clay County|029 Cleburne County|031 Coffee County|033 Colbert County|035 Conecuh County|037 Coosa County|039 Covington County|041 Crenshaw County|043 Cullman County|045 Dale County|047 Dallas County|049 DeKalb County|051 Elmore County|053 Escambia County|055 Etowah County|057 Fayette County|059 Franklin County|061 Geneva County|063 Greene County|065 Hale County|067 Henry County|069 Houston County|071 Jackson County|073 Jefferson County|075 Lamar County|077 Lauderdale County|079 Lawrence County|081 Lee County|083 Limestone County|085 Lowndes County|087 Macon County|089 Madison County|091 Marengo County|093 Marion County|095 Marshall County|097 Mobile County|099 Monroe County|101 Montgomery County|103 Morgan County|105 Perry County|107 Pickens County|109 Pike County|111 Randolph County|113 Russell County|115 St. Clair County|117 Shelby County|119 Sumter County|121 Talladega County|123 Tallapoosa County|125 Tuscaloosa County|127 Walker County|129 Washington County|131 Wilcox County|133 Winston County","AR":"05|001 Arkansas County|003 Ashley County|005 Baxter County|007 Benton County|009 Boone County|011 Bradley County|013 Calhoun County|015 Carroll County|017 Chicot County|019 Clark County|021 Clay County|023 Cleburne County|025 Cleveland County|027 Columbia County|029 Conway County|031 Craighead County|033 Crawford County|035 Crittenden County|037 Cross County|039 Dallas County|041 Desha County|043 Drew County|045 Faulkner County|047 Franklin County|049 Fulton County|051 Garland County|053 Grant County|055 Greene County|057 Hempstead County|059 Hot Spring County|061 Howard County|063 Independence County|065 Izard County|067 Jackson County|069 Jefferson County|071 Johnson County|073 Lafayette County|075 Lawrence County|077 Lee County|079 Lincoln County|081 Little River County|083 Logan County|085 Lonoke County|087 Madison County|089 Marion County|091 Miller County|093 Mississippi County|095 Monroe County|097 Montgomery County|099 Nevada County|101 Newton County|103 Ouachita County|105 Perry County|107 Phillips County|109 Pike County|111 Poinsett County|113 Polk County|115 Pope County|117 Prairie County|119 Pulaski County|121 Randolph County|123 St. Francis County|125 Saline County|127 Scott County|129 Searcy County|131 Sebastian County|133 Sevier County|135 Sharp County|137 Stone County|139 Union County|141 Van Buren County|143 Washington County|145 White County|147 Woodruff County|149 Yell County","AZ":"04|001 Apache County|003 Cochise County|005 Coconino County|007 Gila County|009 Graham County|011 Greenlee County|012 La Paz County|013 Maricopa County|015 Mohave County|017 Navajo County|019 Pima County|021 Pinal County|023 Santa Cruz County|025 Yavapai County|027 Yuma County","CA":"06|001 Alameda County|003 Alpine County|005 Amador County|007 Butte County|009 Calaveras County|011 Colusa County|013 Contra Costa County|015 Del Norte County|017 El Dorado County|019 Fresno County|021 Glenn County|023 Humboldt County|025 Imperial County|027 Inyo County|029 Kern County|031 Kings County|033 Lake County|035 Lassen County|037 Los Angeles County|039 Madera County|041 Marin County|043 Mariposa County|045 Mendocino County|047 Merced County|049 Modoc County|051 Mono County|053 Monterey County|055 Napa County|057 Nevada County|059 Orange County|061 Placer County|063 Plumas County|065 Riverside County|067 Sacramento County|069 San Benito County|071 San Bernardino County|073 San Diego County|075 San Francisco County|077 San Joaquin County|079 San Luis Obispo County|081 San Mateo County|083 Santa Barbara County|085 Santa Clara County|087 Santa Cruz County|089 Shasta County|091 Sierra County|093 Siskiyou County|095 Solano County|097 Sonoma County|099 Stanislaus County|101 Sutter County|103 Tehama County|105 Trinity County|107 Tulare County|109 Tuolumne County|111 Ventura County|113 Yolo County|115 Yuba County","CO":"08|001 Adams County|003 Alamosa County|005 Arapahoe County|007 Archuleta County|009 Baca County|011 Bent County|013 Boulder County|014 Broomfield County|015 Chaffee County|017 Cheyenne County|019 Clear Creek County|021 Conejos County|023 Costilla County|025 Crowley County|027 Custer County|029 Delta County|031 Denver County|033 Dolores County|035 Douglas County|037 Eagle County|039 Elbert County|041 El Paso County|043 Fremont County|045 Garfield County|047 Gilpin County|049 Grand County|051 Gunnison County|053 Hinsdale County|055 Huerfano County|057 Jackson County|059 Jefferson County|061 Kiowa County|063 Kit Carson County|065 Lake County|067 La Plata County|069 Larimer County|071 Las Animas County|073 Lincoln County|075 Logan County|077 Mesa County|079 Mineral County|081 Moffat County|083 Montezuma County|085 Montrose County|087 Morgan County|089 Otero County|091 Ouray County|093 Park County|095 Phillips County|097 Pitkin County|099 Prowers County|101 Pueblo County|103 Rio Blanco County|105 Rio Grande County|107 Routt County|109 Saguache County|111 San Juan County|113 San Miguel County|115 Sedgwick County|117 Summit County|119 Teller County|121 Washington County|123 Weld County|125 Yuma County","CT":"09|001 Fairfield County|003 Hartford County|005 Litchfield County|007 Middlesex County|009 New Haven County|011 New London County|013 Tolland County|015 Windham County","DC":"11|001 District of Columbia|001 Washington","DE":"10|001 Kent County|003 New Castle County|005 Sussex County","FL":"12|001 Alachua County|003 Baker County|005 Bay County|007 Bradford County|009 Brevard County|011 Broward County|013 Calhoun County|015 Charlotte County|017 Citrus County|019 Clay County|021 Collier County|023 Columbia County|027 DeSoto County|029 Dixie County|031 Duval County|033 Escambia County|035 Flagler County|037 Franklin County|039 Gadsden County|041 Gilchrist County|043 Glades County|045 Gulf County|047 Hamilton County|049 Hardee County|051 Hendry County|053 Hernando County|055 Highlands County|057 Hillsborough County|059 Holmes County|061 Indian River County|063 Jackson County|065 Jefferson County|067 Lafayette County|069 Lake County|071 Lee County|073 Leon County|075 Levy County|077 Liberty County|079 Madison County|081 Manatee County|083 Marion County|085 Martin County|086 Miami-Dade County|087 Monroe County|089 Nassau County|091 Okaloosa County|093 Okeechobee County|095 Orange County|097 Osceola County|099 Palm Beach County|101 Pasco County|103 Pinellas County|105 Polk County|107 Putnam County|109 St. Johns County|111 St. Lucie County|113 Santa Rosa County|115 Sarasota County|117 Seminole County|119 Sumter County|121 Suwannee County|123 Taylor County|125 Union County|127 Volusia County|129 Wakulla County|131 Walton County|133 Washington County","GA":"13|001 Appling County|003 Atkinson County|005 Bacon County|007 Baker County|009 Baldwin County|011 Banks County|013 Barrow County|015 Bartow County|017 Ben Hill County|019 Berrien County|021 Bibb County|023 Bleckley County|025 Brantley County|027 Brooks County|029 Bryan County|031 Bulloch County|033 Burke County|035 Butts County|037 Calhoun County|039 Camden County|043 Candler County|045 Carroll County|047 Catoosa County|049 Charlton County|051 Chatham County|053 Chattahoochee County|055 Chattooga County|057 Cherokee County|059 Clarke County|061 Clay County|063 Clayton County|065 Clinch County|067 Cobb County|069 Coffee County|071 Colquitt County|073 Columbia County|075 Cook County|077 Coweta County|079 Crawford County|081 Crisp County|083 Dade County|085 Dawson County|087 Decatur County|089 DeKalb County|091 Dodge County|093 Dooly County|095 Dougherty County|097 Douglas County|099 Early County|101 Echols County|103 Effingham County|105 Elbert County|107 Emanuel County|109 Evans County|111 Fannin County|113 Fayette County|115 Floyd County|117 Forsyth County|119 Franklin County|121 Fulton County|123 Gilmer County|125 Glascock County|127 Glynn County|129 Gordon County|131 Grady County|133 Greene County|135 Gwinnett County|137 Habersham County|139 Hall County|141 Hancock County|143 Haralson County|145 Harris County|147 Hart County|149 Heard County|151 Henry County|153 Houston County|155 Irwin County|157 Jackson County|159 Jasper County|161 Jeff Davis County|163 Jefferson County|165 Jenkins County|167 Johnson County|169 Jones County|171 Lamar County|173 Lanier County|175 Laurens County|177 Lee County|179 Liberty County|181 Lincoln County|183 Long County|185 Lowndes County|187 Lumpkin County|189 McDuffie County|191 McIntosh County|193 Macon County|195 Madison County|197 Marion County|199 Meriwether County|201 Miller County|205 Mitchell County|207 Monroe County|209 Montgomery County|211 Morgan County|213 Murray County|215 Muscogee County|217 Newton County|219 Oconee County|221 Oglethorpe County|223 Paulding County|225 Peach County|227 Pickens County|229 Pierce County|231 Pike County|233 Polk County|235 Pulaski County|237 Putnam County|239 Quitman County|241 Rabun County|243 Randolph County|245 Richmond County|247 Rockdale County|249 Schley County|251 Screven County|253 Seminole County|255 Spalding County|257 Stephens County|259 Stewart County|261 Sumter County|263 Talbot County|265 Taliaferro County|267 Tattnall County|269 Taylor County|271 Telfair County|273 Terrell County|275 Thomas County|277 Tift County|279 Toombs County|281 Towns County|283 Treutlen County|285 Troup County|287 Turner County|289 Twiggs County|291 Union County|293 Upson County|295 Walker County|297 Walton County|299 Ware County|301 Warren County|303 Washington County|305 Wayne County|307 Webster County|309 Wheeler County|311 White County|313 Whitfield County|315 Wilcox County|317 Wilkes County|319 Wilkinson County|321 Worth County","HI":"15|001 Hawaii County|003 Honolulu County|005 Kalawao County|007 Kauai County|009 Maui County","IA":"19|001 Adair County|003 Adams County|005 Allamakee County|007 Appanoose County|009 Audubon County|011 Benton County|013 Black Hawk County|015 Boone County|017 Bremer County|019 Buchanan County|021 Buena Vista County|023 Butler County|025 Calhoun County|027 Carroll County|029 Cass County|031 Cedar County|033 Cerro Gordo County|035 Cherokee County|037 Chickasaw County|039 Clarke County|041 Clay County|043 Clayton County|045 Clinton County|047 Crawford County|049 Dallas County|051 Davis County|053 Decatur County|055 Delaware County|057 Des Moines County|059 Dickinson County|061 Dubuque County|063 Emmet County|065 Fayette County|067 Floyd County|069 Franklin County|071 Fremont County|073 Greene County|075 Grundy County|077 Guthrie County|079 Hamilton County|081 Hancock County|083 Hardin County|085 Harrison County|087 Henry County|089 Howard County|091 Humboldt County|093 Ida County|095 Iowa County|097 Jackson County|099 Jasper County|101 Jefferson County|103 Johnson County|105 Jones County|107 Keokuk County|109 Kossuth County|111 Lee County|113 Linn County|115 Louisa County|117 Lucas County|119 Lyon County|121 Madison County|123 Mahaska County|125 Marion County|127 Marshall County|129 Mills County|131 Mitchell County|133 Monona County|135 Monroe County|137 Montgomery County|139 Muscatine County|141 O'Brien County|143 Osceola County|145 Page County|147 Palo Alto County|149 Plymouth County|151 Pocahontas County|153 Polk County|155 Pottawattamie County|157 Poweshiek County|159 Ringgold County|161 Sac County|163 Scott County|165 Shelby County|167 Sioux County|169 Story County|171 Tama County|173 Taylor County|175 Union County|177 Van Buren County|179 Wapello County|181 Warren County|183 Washington County|185 Wayne County|187 Webster County|189 Winnebago County|191 Winneshiek County|193 Woodbury County|195 Worth County|197 Wright County","ID":"16|001 Ada County|003 Adams County|005 Bannock County|007 Bear Lake County|009 Benewah County|011 Bingham County|013 Blaine County|015 Boise County|017 Bonner County|019 Bonneville County|021 Boundary County|023 Butte County|025 Camas County|027 Canyon County|029 Caribou County|031 Cassia County|033 Clark County|035 Clearwater County|037 Custer County|039 Elmore County|041 Franklin County|043 Fremont County|045 Gem County|047 Gooding County|049 Idaho County|051 Jefferson County|053 Jerome County|055 Kootenai County|057 Latah County|059 Lemhi County|061 Lewis County|063 Lincoln County|065 Madison County|067 Minidoka County|069 Nez Perce County|071 Oneida County|073 Owyhee County|075 Payette County|077 Power County|079 Shoshone County|081 Teton County|083 Twin Falls County|085 Valley County|087 Washington County","IL":"17|001 Adams County|003 Alexander County|005 Bond County|007 Boone County|009 Brown County|011 Bureau County|013 Calhoun County|015 Carroll County|017 Cass County|019 Champaign County|021 Christian County|023 Clark County|025 Clay County|027 Clinton County|029 Coles County|031 Cook County|033 Crawford County|035 Cumberland County|037 DeKalb County|039 De Witt County|041 Douglas County|043 DuPage County|045 Edgar County|047 Edwards County|049 Effingham County|051 Fayette County|053 Ford County|055 Franklin County|057 Fulton County|059 Gallatin County|061 Greene County|063 Grundy County|065 Hamilton County|067 Hancock County|069 Hardin County|071 Henderson County|073 Henry County|075 Iroquois County|077 Jackson County|079 Jasper County|081 Jefferson County|083 Jersey County|085 Jo Daviess County|087 Johnson County|089 Kane County|091 Kankakee County|093 Kendall County|095 Knox County|097 Lake County|099 LaSalle County|101 Lawrence County|103 Lee County|105 Livingston County|107 Logan County|109 McDonough County|111 McHenry County|113 McLean County|115 Macon County|117 Macoupin County|119 Madison County|121 Marion County|123 Marshall County|125 Mason County|127 Massac County|129 Menard County|131 Mercer County|133 Monroe County|135 Montgomery County|137 Morgan County|139 Moultrie County|141 Ogle County|143 Peoria County|145 Perry County|147 Piatt County|149 Pike County|151 Pope County|153 Pulaski County|155 Putnam County|157 Randolph County|159 Richland County|161 Rock Island County|163 St. Clair County|165 Saline County|167 Sangamon County|169 Schuyler County|171 Scott County|173 Shelby County|175 Stark County|177 Stephenson County|179 Tazewell County|181 Union County|183 Vermilion County|185 Wabash County|187 Warren County|189 Washington County|191 Wayne County|193 White County|195 Whiteside County|197 Will County|199 Williamson County|201 Winnebago County|203 Woodford County","IN":"18|001 Adams County|003 Allen County|005 Bartholomew County|007 Benton County|009 Blackford County|011 Boone County|013 Brown County|015 Carroll County|017 Cass County|019 Clark County|021 Clay County|023 Clinton County|025 Crawford County|027 Daviess County|029 Dearborn County|031 Decatur County|033 DeKalb County|035 Delaware County|037 Dubois County|039 Elkhart County|041 Fayette County|043 Floyd County|045 Fountain County|047 Franklin County|049 Fulton County|051 Gibson County|053 Grant County|055 Greene County|057 Hamilton County|059 Hancock County|061 Harrison County|063 Hendricks County|065 Henry County|067 Howard County|069 Huntington County|071 Jackson County|073 Jasper County|075 Jay County|077 Jefferson County|079 Jennings County|081 Johnson County|083 Knox County|085 Kosciusko County|087 LaGrange County|089 Lake County|091 LaPorte County|093 Lawrence County|095 Madison County|097 Marion County|099 Marshall County|101 Martin County|103 Miami County|105 Monroe County|107 Montgomery County|109 Morgan County|111 Newton County|113 Noble County|115 Ohio County|117 Orange County|119 Owen County|121 Parke County|123 Perry County|125 Pike County|127 Porter County|129 Posey County|131 Pulaski County|133 Putnam County|135 Randolph County|137 Ripley County|139 Rush County|141 St. Joseph County|143 Scott County|145 Shelby County|147 Spencer County|149 Starke County|151 Steuben County|153 Sullivan County|155 Switzerland County|157 Tippecanoe County|159 Tipton County|161 Union County|163 Vanderburgh County|165 Vermillion County|167 Vigo County|169 Wabash County|171 Warren County|173 Warrick County|175 Washington County|177 Wayne County|179 Wells County|181 White County|183 Whitley County","KS":"20|001 Allen County|003 Anderson County|005 Atchison County|007 Barber County|009 Barton County|011 Bourbon County|013 Brown County|015 Butler County|017 Chase County|019 Chautauqua County|021 Cherokee County|023 Cheyenne County|025 Clark County|027 Clay County|029 Cloud County|031 Coffey County|033 Comanche County|035 Cowley County|037 Crawford County|039 Decatur County|041 Dickinson County|043 Doniphan County|045 Douglas County|047 Edwards County|049 Elk County|051 Ellis County|053 Ellsworth County|055 Finney County|057 Ford County|059 Franklin County|061 Geary County|063 Gove County|065 Graham County|067 Grant County|069 Gray County|071 Greeley County|073 Greenwood County|075 Hamilton County|077 Harper County|079 Harvey County|081 Haskell County|083 Hodgeman County|085 Jackson County|087 Jefferson County|089 Jewell County|091 Johnson County|093 Kearny County|095 Kingman County|097 Kiowa County|099 Labette County|101 Lane County|103 Leavenworth County|105 Lincoln County|107 Linn County|109 Logan County|111 Lyon County|113 McPherson County|115 Marion County|117 Marshall County|119 Meade County|121 Miami County|123 Mitchell County|125 Montgomery County|127 Morris County|129 Morton County|131 Nemaha County|133 Neosho County|135 Ness County|137 Norton County|139 Osage County|141 Osborne County|143 Ottawa County|145 Pawnee County|147 Phillips County|149 Pottawatomie County|151 Pratt County|153 Rawlins County|155 Reno County|157 Republic County|159 Rice County|161 Riley County|163 Rooks County|165 Rush County|167 Russell County|169 Saline County|171 Scott County|173 Sedgwick County|175 Seward County|177 Shawnee County|179 Sheridan County|181 Sherman County|183 Smith County|185 Stafford County|187 Stanton County|189 Stevens County|191 Sumner County|193 Thomas County|195 Trego County|197 Wabaunsee County|199 Wallace County|201 Washington County|203 Wichita County|205 Wilson County|207 Woodson County|209 Wyandotte County","KY":"21|001 Adair County|003 Allen County|005 Anderson County|007 Ballard County|009 Barren County|011 Bath County|013 Bell County|015 Boone County|017 Bourbon County|019 Boyd County|021 Boyle County|023 Bracken County|025 Breathitt County|027 Breckinridge County|029 Bullitt County|031 Butler County|033 Caldwell County|035 Calloway County|037 Campbell County|039 Carlisle County|041 Carroll County|043 Carter County|045 Casey County|047 Christian County|049 Clark County|051 Clay County|053 Clinton County|055 Crittenden County|057 Cumberland County|059 Daviess County|061 Edmonson County|063 Elliott County|065 Estill County|067 Fayette County|069 Fleming County|071 Floyd County|073 Franklin County|075 Fulton County|077 Gallatin County|079 Garrard County|081 Grant County|083 Graves County|085 Grayson County|087 Green County|089 Greenup County|091 Hancock County|093 Hardin County|095 Harlan County|097 Harrison County|099 Hart County|101 Henderson County|103 Henry County|105 Hickman County|107 Hopkins County|109 Jackson County|111 Jefferson County|113 Jessamine County|115 Johnson County|117 Kenton County|119 Knott County|121 Knox County|123 Larue County|125 Laurel County|127 Lawrence County|129 Lee County|131 Leslie County|133 Letcher County|135 Lewis County|137 Lincoln County|139 Livingston County|141 Logan County|143 Lyon County|145 McCracken County|147 McCreary County|149 McLean County|151 Madison County|153 Magoffin County|155 Marion County|157 Marshall County|159 Martin County|161 Mason County|163 Meade County|165 Menifee County|167 Mercer County|169 Metcalfe County|171 Monroe County|173 Montgomery County|175 Morgan County|177 Muhlenberg County|179 Nelson County|181 Nicholas County|183 Ohio County|185 Oldham County|187 Owen County|189 Owsley County|191 Pendleton County|193 Perry County|195 Pike County|197 Powell County|199 Pulaski County|201 Robertson County|203 Rockcastle County|205 Rowan County|207 Russell County|209 Scott County|211 Shelby County|213 Simpson County|215 Spencer County|217 Taylor County|219 Todd County|221 Trigg County|223 Trimble County|225 Union County|227 Warren County|229 Washington County|231 Wayne County|233 Webster County|235 Whitley County|237 Wolfe County|239 Woodford County","LA":"22|001 Acadia Parish|003 Allen Parish|005 Ascension Parish|007 Assumption Parish|009 Avoyelles Parish|011 Beauregard Parish|013 Bienville Parish|015 Bossier Parish|017 Caddo Parish|019 Calcasieu Parish|021 Caldwell Parish|023 Cameron Parish|025 Catahoula Parish|027 Claiborne Parish|029 Concordia Parish|031 De Soto Parish|033 East Baton Rouge Parish|035 East Carroll Parish|037 East Feliciana Parish|039 Evangeline Parish|041 Franklin Parish|043 Grant Parish|045 Iberia Parish|047 Iberville Parish|049 Jackson Parish|051 Jefferson Parish|053 Jefferson Davis Parish|055 Lafayette Parish|057 Lafourche Parish|059 La Salle Parish|061 Lincoln Parish|063 Livingston Parish|065 Madison Parish|067 Morehouse Parish|069 Natchitoches Parish|071 Orleans Parish|073 Ouachita Parish|075 Plaquemines Parish|077 Pointe Coupee Parish|079 Rapides Parish|081 Red River Parish|083 Richland Parish|085 Sabine Parish|087 St. Bernard Parish|089 St. Charles Parish|091 St. Helena Parish|093 St. James Parish|095 St. John the Baptist Parish|097 St. Landry Parish|099 St. Martin Parish|101 St. Mary Parish|103 St. Tammany Parish|105 Tangipahoa Parish|107 Tensas Parish|109 Terrebonne Parish|111 Union Parish|113 Vermilion Parish|115 Vernon Parish|117 Washington Parish|119 Webster Parish|121 West Baton Rouge Parish|123 West Carroll Parish|125 West Feliciana Parish|127 Winn Parish","MA":"25|001 Barnstable County|003 Berkshire County|005 Bristol County|007 Dukes County|009 Essex County|011 Franklin County|013 Hampden County|015 Hampshire County|017 Middlesex County|019 Nantucket County|021 Norfolk County|023 Plymouth County|025 Suffolk County|027 Worcester County","MD":"24|001 Allegany County|003 Anne Arundel County|005 Baltimore County|009 Calvert County|011 Caroline County|013 Carroll County|015 Cecil County|017 Charles County|019 Dorchester County|021 Frederick County|023 Garrett County|025 Harford County|027 Howard County|029 Kent County|031 Montgomery County|033 Prince George's County|035 Queen Anne's County|037 St. Mary's County|039 Somerset County|041 Talbot County|043 Washington County|045 Wicomico County|047 Worcester County|510 Baltimore city","ME":"23|001 Androscoggin County|003 Aroostook County|005 Cumberland County|007 Franklin County|009 Hancock County|011 Kennebec County|013 Knox County|015 Lincoln County|017 Oxford County|019 Penobscot County|021 Piscataquis County|023 Sagadahoc County|025 Somerset County|027 Waldo County|029 Washington County|031 York County","MI":"26|001 Alcona County|003 Alger County|005 Allegan County|007 Alpena County|009 Antrim County|011 Arenac County|013 Baraga County|015 Barry County|017 Bay County|019 Benzie County|021 Berrien County|023 Branch County|025 Calhoun County|027 Cass County|029 Charlevoix County|031 Cheboygan County|033 Chippewa County|035 Clare County|037 Clinton County|039 Crawford County|041 Delta County|043 Dickinson County|045 Eaton County|047 Emmet County|049 Genesee County|051 Gladwin County|053 Gogebic County|055 Grand Traverse County|057 Gratiot County|059 Hillsdale County|061 Houghton County|063 Huron County|065 Ingham County|067 Ionia County|069 Iosco County|071 Iron County|073 Isabella County|075 Jackson County|077 Kalamazoo County|079 Kalkaska County|081 Kent County|083 Keweenaw County|085 Lake County|087 Lapeer County|089 Leelanau County|091 Lenawee County|093 Livingston County|095 Luce County|097 Mackinac County|099 Macomb County|101 Manistee County|103 Marquette County|105 Mason County|107 Mecosta County|109 Menominee County|111 Midland County|113 Missaukee County|115 Monroe County|117 Montcalm County|119 Montmorency County|121 Muskegon County|123 Newaygo County|125 Oakland County|127 Oceana County|129 Ogemaw County|131 Ontonagon County|133 Osceola County|135 Oscoda County|137 Otsego County|139 Ottawa County|141 Presque Isle County|143 Roscommon County|145 Saginaw County|147 St. Clair County|149 St. Joseph County|151 Sanilac County|153 Schoolcraft County|155 Shiawassee County|157 Tuscola County|159 Van Buren County|161 Washtenaw County|163 Wayne County|165 Wexford County","MN":"27|001 Aitkin County|003 Anoka County|005 Becker County|007 Beltrami County|009 Benton County|011 Big Stone County|013 Blue Earth County|015 Brown County|017 Carlton County|019 Carver County|021 Cass County|023 Chippewa County|025 Chisago County|027 Clay County|029 Clearwater County|031 Cook County|033 Cottonwood County|035 Crow Wing County|037 Dakota County|039 Dodge County|041 Douglas County|043 Faribault County|045 Fillmore County|047 Freeborn County|049 Goodhue County|051 Grant County|053 Hennepin County|055 Houston County|057 Hubbard County|059 Isanti County|061 Itasca County|063 Jackson County|065 Kanabec County|067 Kandiyohi County|069 Kittson County|071 Koochiching County|073 Lac qui Parle County|075 Lake County|077 Lake of the Woods County|079 Le Sueur County|081 Lincoln County|083 Lyon County|085 McLeod County|087 Mahnomen County|089 Marshall County|091 Martin County|093 Meeker County|095 Mille Lacs County|097 Morrison County|099 Mower County|101 Murray County|103 Nicollet County|105 Nobles County|107 Norman County|109 Olmsted County|111 Otter Tail County|113 Pennington County|115 Pine County|117 Pipestone County|119 Polk County|121 Pope County|123 Ramsey County|125 Red Lake County|127 Redwood County|129 Renville County|131 Rice County|133 Rock County|135 Roseau County|137 St. Louis County|139 Scott County|141 Sherburne County|143 Sibley County|145 Stearns County|147 Steele County|149 Stevens County|151 Swift County|153 Todd County|155 Traverse County|157 Wabasha County|159 Wadena County|161 Waseca County|163 Washington County|165 Watonwan County|167 Wilkin County|169 Winona County|171 Wright County|173 Yellow Medicine County","MO":"29|001 Adair County|003 Andrew County|005 Atchison County|007 Audrain County|009 Barry County|011 Barton County|013 Bates County|015 Benton County|017 Bollinger County|019 Boone County|021 Buchanan County|023 Butler County|025 Caldwell County|027 Callaway County|029 Camden County|031 Cape Girardeau County|033 Carroll County|035 Carter County|037 Cass County|039 Cedar County|041 Chariton County|043 Christian County|045 Clark County|047 Clay County|049 Clinton County|051 Cole County|053 Cooper County|055 Crawford County|057 Dade County|059 Dallas County|061 Daviess County|063 DeKalb County|065 Dent County|067 Douglas County|069 Dunklin County|071 Franklin County|073 Gasconade County|075 Gentry County|077 Greene County|079 Grundy County|081 Harrison County|083 Henry County|085 Hickory County|087 Holt County|089 Howard County|091 Howell County|093 Iron County|095 Jackson County|097 Jasper County|099 Jefferson County|101 Johnson County|103 Knox County|105 Laclede County|107 Lafayette County|109 Lawrence County|111 Lewis County|113 Lincoln County|115 Linn County|117 Livingston County|119 McDonald County|121 Macon County|123 Madison County|125 Maries County|127 Marion County|129 Mercer County|131 Miller County|133 Mississippi County|135 Moniteau County|137 Monroe County|139 Montgomery County|141 Morgan County|143 New Madrid County|145 Newton County|147 Nodaway County|149 Oregon County|151 Osage County|153 Ozark County|155 Pemiscot County|157 Perry County|159 Pettis County|161 Phelps County|163 Pike County|165 Platte County|167 Polk County|169 Pulaski County|171 Putnam County|173 Ralls County|175 Randolph County|177 Ray County|179 Reynolds County|181 Ripley County|183 St. Charles County|185 St. Clair County|186 Ste. Genevieve County|187 St. Francois County|189 St. Louis County|195 Saline County|197 Schuyler County|199 Scotland County|201 Scott County|203 Shannon County|205 Shelby County|207 Stoddard County|209 Stone County|211 Sullivan County|213 Taney County|215 Texas County|217 Vernon County|219 Warren County|221 Washington County|223 Wayne County|225 Webster County|227 Worth County|229 Wright County|510 St. Louis city","MS":"28|001 Adams County|003 Alcorn County|005 Amite County|007 Attala County|009 Benton County|011 Bolivar County|013 Calhoun County|015 Carroll County|017 Chickasaw County|019 Choctaw County|021 Claiborne County|023 Clarke County|025 Clay County|027 Coahoma County|029 Copiah County|031 Covington County|033 DeSoto County|035 Forrest County|037 Franklin County|039 George County|041 Greene County|043 Grenada County|045 Hancock County|047 Harrison County|049 Hinds County|051 Holmes County|053 Humphreys County|055 Issaquena County|057 Itawamba County|059 Jackson County|061 Jasper County|063 Jefferson County|065 Jefferson Davis County|067 Jones County|069 Kemper County|071 Lafayette County|073 Lamar County|075 Lauderdale County|077 Lawrence County|079 Leake County|081 Lee County|083 Leflore County|085 Lincoln County|087 Lowndes County|089 Madison County|091 Marion County|093 Marshall County|095 Monroe County|097 Montgomery County|099 Neshoba County|101 Newton County|103 Noxubee County|105 Oktibbeha County|107 Panola County|109 Pearl River County|111 Perry County|113 Pike County|115 Pontotoc County|117 Prentiss County|119 Quitman County|121 Rankin County|123 Scott County|125 Sharkey County|127 Simpson County|129 Smith County|131 Stone County|133 Sunflower County|135 Tallahatchie County|137 Tate County|139 Tippah County|141 Tishomingo County|143 Tunica County|145 Union County|147 Walthall County|149 Warren County|151 Washington County|153 Wayne County|155 Webster County|157 Wilkinson County|159 Winston County|161 Yalobusha County|163 Yazoo County","MT":"30|001 Beaverhead County|003 Big Horn County|005 Blaine County|007 Broadwater County|009 Carbon County|011 Carter County|013 Cascade County|015 Chouteau County|017 Custer County|019 Daniels County|021 Dawson County|023 Deer Lodge County|025 Fallon County|027 Fergus County|029 Flathead County|031 Gallatin County|033 Garfield County|035 Glacier County|037 Golden Valley County|039 Granite County|041 Hill County|043 Jefferson County|045 Judith Basin County|047 Lake County|049 Lewis and Clark County|051 Liberty County|053 Lincoln County|055 McCone County|057 Madison County|059 Meagher County|061 Mineral County|063 Missoula County|065 Musselshell County|067 Park County|069 Petroleum County|071 Phillips County|073 Pondera County|075 Powder River County|077 Powell County|079 Prairie County|081 Ravalli County|083 Richland County|085 Roosevelt County|087 Rosebud County|089 Sanders County|091 Sheridan County|093 Silver Bow County|095 Stillwater County|097 Sweet Grass County|099 Teton County|101 Toole County|103 Treasure County|105 Valley County|107 Wheatland County|109 Wibaux County|111 Yellowstone County","NC":"37|001 Alamance County|003 Alexander County|005 Alleghany County|007 Anson County|009 Ashe County|011 Avery County|013 Beaufort County|015 Bertie County|017 Bladen County|019 Brunswick County|021 Buncombe County|023 Burke County|025 Cabarrus County|027 Caldwell County|029 Camden County|031 Carteret County|033 Caswell County|035 Catawba County|037 Chatham County|039 Cherokee County|041 Chowan County|043 Clay County|045 Cleveland County|047 Columbus County|049 Craven County|051 Cumberland County|053 Currituck County|055 Dare County|057 Davidson County|059 Davie County|061 Duplin County|063 Durham County|065 Edgecombe County|067 Forsyth County|069 Franklin County|071 Gaston County|073 Gates County|075 Graham County|077 Granville County|079 Greene County|081 Guilford County|083 Halifax County|085 Harnett County|087 Haywood County|089 Henderson County|091 Hertford County|093 Hoke County|095 Hyde County|097 Iredell County|099 Jackson County|101 Johnston County|103 Jones County|105 Lee County|107 Lenoir County|109 Lincoln County|111 McDowell County|113 Macon County|115 Madison County|117 Martin County|119 Mecklenburg County|121 Mitchell County|123 Montgomery County|125 Moore County|127 Nash County|129 New Hanover County|131 Northampton County|133 Onslow County|135 Orange County|137 Pamlico County|139 Pasquotank County|141 Pender County|143 Perquimans County|145 Person County|147 Pitt County|149 Polk County|151 Randolph County|153 Richmond County|155 Robeson County|157 Rockingham County|159 Rowan County|161 Rutherford County|163 Sampson County|165 Scotland County|167 Stanly County|169 Stokes County|171 Surry County|173 Swain County|175 Transylvania County|177 Tyrrell County|179 Union County|181 Vance County|183 Wake County|185 Warren County|187 Washington County|189 Watauga County|191 Wayne County|193 Wilkes County|195 Wilson County|197 Yadkin County|199 Yancey County","ND":"38|001 Adams County|003 Barnes County|005 Benson County|007 Billings County|009 Bottineau County|011 Bowman County|013 Burke County|015 Burleigh County|017 Cass County|019 Cavalier County|021 Dickey County|023 Divide County|025 Dunn County|027 Eddy County|029 Emmons County|031 Foster County|033 Golden Valley County|035 Grand Forks County|037 Grant County|039 Griggs County|041 Hettinger County|043 Kidder County|045 LaMoure County|047 Logan County|049 McHenry County|051 McIntosh County|053 McKenzie County|055 McLean County|057 Mercer County|059 Morton County|061 Mountrail County|063 Nelson County|065 Oliver County|067 Pembina County|069 Pierce County|071 Ramsey County|073 Ransom County|075 Renville County|077 Richland County|079 Rolette County|081 Sargent County|083 Sheridan County|085 Sioux County|087 Slope County|089 Stark County|091 Steele County|093 Stutsman County|095 Towner County|097 Traill County|099 Walsh County|101 Ward County|103 Wells County|105 Williams County","NE":"31|001 Adams County|003 Antelope County|005 Arthur County|007 Banner County|009 Blaine County|011 Boone County|013 Box Butte County|015 Boyd County|017 Brown County|019 Buffalo County|021 Burt County|023 Butler County|025 Cass County|027 Cedar County|029 Chase County|031 Cherry County|033 Cheyenne County|035 Clay County|037 Colfax County|039 Cuming County|041 Custer County|043 Dakota County|045 Dawes County|047 Dawson County|049 Deuel County|051 Dixon County|053 Dodge County|055 Douglas County|057 Dundy County|059 Fillmore County|061 Franklin County|063 Frontier County|065 Furnas County|067 Gage County|069 Garden County|071 Garfield County|073 Gosper County|075 Grant County|077 Greeley County|079 Hall County|081 Hamilton County|083 Harlan County|085 Hayes County|087 Hitchcock County|089 Holt County|091 Hooker County|093 Howard County|095 Jefferson County|097 Johnson County|099 Kearney County|101 Keith County|103 Keya Paha County|105 Kimball County|107 Knox County|109 Lancaster County|111 Lincoln County|113 Logan County|115 Loup County|117 McPherson County|119 Madison County|121 Merrick County|123 Morrill County|125 Nance County|127 Nemaha County|129 Nuckolls County|131 Otoe County|133 Pawnee County|135 Perkins County|137 Phelps County|139 Pierce County|141 Platte County|143 Polk County|145 Red Willow County|147 Richardson County|149 Rock County|151 Saline County|153 Sarpy County|155 Saunders County|157 Scotts Bluff County|159 Seward County|161 Sheridan County|163 Sherman County|165 Sioux County|167 Stanton County|169 Thayer County|171 Thomas County|173 Thurston County|175 Valley County|177 Washington County|179 Wayne County|181 Webster County|183 Wheeler County|185 York County","NH":"33|001 Belknap County|003 Carroll County|005 Cheshire County|007 Coos County|009 Grafton County|011 Hillsborough County|013 Merrimack County|015 Rockingham County|017 Strafford County|019 Sullivan County","NJ":"34|001 Atlantic County|003 Bergen County|005 Burlington County|007 Camden County|009 Cape May County|011 Cumberland County|013 Essex County|015 Gloucester County|017 Hudson County|019 Hunterdon County|021 Mercer County|023 Middlesex County|025 Monmouth County|027 Morris County|029 Ocean County|031 Passaic County|033 Salem County|035 Somerset County|037 Sussex County|039 Union County|041 Warren County","NM":"35|001 Bernalillo County|003 Catron County|005 Chaves County|006 Cibola County|007 Colfax County|009 Curry County|011 De Baca County|013 Doña Ana County|015 Eddy County|017 Grant County|019 Guadalupe County|021 Harding County|023 Hidalgo County|025 Lea County|027 Lincoln County|028 Los Alamos County|029 Luna County|031 McKinley County|033 Mora County|035 Otero County|037 Quay County|039 Rio Arriba County|041 Roosevelt County|043 Sandoval County|045 San Juan County|047 San Miguel County|049 Santa Fe County|051 Sierra County|053 Socorro County|055 Taos County|057 Torrance County|059 Union County|061 Valencia County","NV":"32|001 Churchill County|003 Clark County|005 Douglas County|007 Elko County|009 Esmeralda County|011 Eureka County|013 Humboldt County|015 Lander County|017 Lincoln County|019 Lyon County|021 Mineral County|023 Nye County|027 Pershing County|029 Storey County|031 Washoe County|033 White Pine County|510 Carson City","NY":"36|001 Albany County|003 Allegany County|005 Bronx County|005 the Bronx Borough|007 Broome County|009 Cattaraugus County|011 Cayuga County|013 Chautauqua County|015 Chemung County|017 Chenango County|019 Clinton County|021 Columbia County|023 Cortland County|025 Delaware County|027 Dutchess County|029 Erie County|031 Essex County|033 Franklin County|035 Fulton County|037 Genesee County|039 Greene County|041 Hamilton County|043 Herkimer County|045 Jefferson County|047 Kings County|047 Brooklyn Borough|049 Lewis County|051 Livingston County|053 Madison County|055 Monroe County|057 Montgomery County|059 Nassau County|061 Manhattan Borough|061 New York County|063 Niagara County|065 Oneida County|067 Onondaga County|069 Ontario County|071 Orange County|073 Orleans County|075 Oswego County|077 Otsego County|079 Putnam County|081 Queens County|083 Rensselaer County|085 Staten Island Borough|085 Richmond County|087 Rockland County|089 St. Lawrence County|091 Saratoga County|093 Schenectady County|095 Schoharie County|097 Schuyler County|099 Seneca County|101 Steuben County|103 Suffolk County|105 Sullivan County|107 Tioga County|109 Tompkins County|111 Ulster County|113 Warren County|115 Washington County|117 Wayne County|119 Westchester County|121 Wyoming County|123 Yates County","OH":"39|001 Adams County|003 Allen County|005 Ashland County|007 Ashtabula County|009 Athens County|011 Auglaize County|013 Belmont County|015 Brown County|017 Butler County|019 Carroll County|021 Champaign County|023 Clark County|025 Clermont County|027 Clinton County|029 Columbiana County|031 Coshocton County|033 Crawford County|035 Cuyahoga County|037 Darke County|039 Defiance County|041 Delaware County|043 Erie County|045 Fairfield County|047 Fayette County|049 Franklin County|051 Fulton County|053 Gallia County|055 Geauga County|057 Greene County|059 Guernsey County|061 Hamilton County|063 Hancock County|065 Hardin County|067 Harrison County|069 Henry County|071 Highland County|073 Hocking County|075 Holmes County|077 Huron County|079 Jackson County|081 Jefferson County|083 Knox County|085 Lake County|087 Lawrence County|089 Licking County|091 Logan County|093 Lorain County|095 Lucas County|097 Madison County|099 Mahoning County|101 Marion County|103 Medina County|105 Meigs County|107 Mercer County|109 Miami County|111 Monroe County|113 Montgomery County|115 Morgan County|117 Morrow County|119 Muskingum County|121 Noble County|123 Ottawa County|125 Paulding County|127 Perry County|129 Pickaway County|131 Pike County|133 Portage County|135 Preble County|137 Putnam County|139 Richland County|141 Ross County|143 Sandusky County|145 Scioto County|147 Seneca County|149 Shelby County|151 Stark County|153 Summit County|155 Trumbull County|157 Tuscarawas County|159 Union County|161 Van Wert County|163 Vinton County|165 Warren County|167 Washington County|169 Wayne County|171 Williams County|173 Wood County|175 Wyandot County","OK":"40|001 Adair County|003 Alfalfa County|005 Atoka County|007 Beaver County|009 Beckham County|011 Blaine County|013 Bryan County|015 Caddo County|017 Canadian County|019 Carter County|021 Cherokee County|023 Choctaw County|025 Cimarron County|027 Cleveland County|029 Coal County|031 Comanche County|033 Cotton County|035 Craig County|037 Creek County|039 Custer County|041 Delaware County|043 Dewey County|045 Ellis County|047 Garfield County|049 Garvin County|051 Grady County|053 Grant County|055 Greer County|057 Harmon County|059 Harper County|061 Haskell County|063 Hughes County|065 Jackson County|067 Jefferson County|069 Johnston County|071 Kay County|073 Kingfisher County|075 Kiowa County|077 Latimer County|079 Le Flore County|081 Lincoln County|083 Logan County|085 Love County|087 McClain County|089 McCurtain County|091 McIntosh County|093 Major County|095 Marshall County|097 Mayes County|099 Murray County|101 Muskogee County|103 Noble County|105 Nowata County|107 Okfuskee County|109 Oklahoma County|111 Okmulgee County|113 Osage County|115 Ottawa County|117 Pawnee County|119 Payne County|121 Pittsburg County|123 Pontotoc County|125 Pottawatomie County|127 Pushmataha County|129 Roger Mills County|131 Rogers County|133 Seminole County|135 Sequoyah County|137 Stephens County|139 Texas County|141 Tillman County|143 Tulsa County|145 Wagoner County|147 Washington County|149 Washita County|151 Woods County|153 Woodward County","OR":"41|001 Baker County|003 Benton County|005 Clackamas County|007 Clatsop County|009 Columbia County|011 Coos County|013 Crook County|015 Curry County|017 Deschutes County|019 Douglas County|021 Gilliam County|023 Grant County|025 Harney County|027 Hood River County|029 Jackson County|031 Jefferson County|033 Josephine County|035 Klamath County|037 Lake County|039 Lane County|041 Lincoln County|043 Linn County|045 Malheur County|047 Marion County|049 Morrow County|051 Multnomah County|053 Polk County|055 Sherman County|057 Tillamook County|059 Umatilla County|061 Union County|063 Wallowa County|065 Wasco County|067 Washington County|069 Wheeler County|071 Yamhill County","PA":"42|001 Adams County|003 Allegheny County|005 Armstrong County|007 Beaver County|009 Bedford County|011 Berks County|013 Blair County|015 Bradford County|017 Bucks County|019 Butler County|021 Cambria County|023 Cameron County|025 Carbon County|027 Centre County|029 Chester County|031 Clarion County|033 Clearfield County|035 Clinton County|037 Columbia County|039 Crawford County|041 Cumberland County|043 Dauphin County|045 Delaware County|047 Elk County|049 Erie County|051 Fayette County|053 Forest County|055 Franklin County|057 Fulton County|059 Greene County|061 Huntingdon County|063 Indiana County|065 Jefferson County|067 Juniata County|069 Lackawanna County|071 Lancaster County|073 Lawrence County|075 Lebanon County|077 Lehigh County|079 Luzerne County|081 Lycoming County|083 McKean County|085 Mercer County|087 Mifflin County|089 Monroe County|091 Montgomery County|093 Montour County|095 Northampton County|097 Northumberland County|099 Perry County|101 Philadelphia County|103 Pike County|105 Potter County|107 Schuylkill County|109 Snyder County|111 Somerset County|113 Sullivan County|115 Susquehanna County|117 Tioga County|119 Union County|121 Venango County|123 Warren County|125 Washington County|127 Wayne County|129 Westmoreland County|131 Wyoming County|133 York County","PR":"72|001 Adjuntas Municipio|003 Aguada Municipio|005 Aguadilla Municipio|007 Aguas Buenas Municipio|009 Aibonito Municipio|011 Añasco Municipio|013 Arecibo Municipio|015 Arroyo Municipio|017 Barceloneta Municipio|019 Barranquitas Municipio|021 Bayamon Municipio|023 Cabo Rojo Municipio|025 Caguas Municipio|027 Camuy Municipio|029 Canovanas Municipio|031 Carolina Municipio|033 Cataño Municipio|035 Cayey Municipio|037 Ceiba Municipio|039 Ciales Municipio|041 Cidra Municipio|043 Coamo Municipio|045 Comerío Municipio|047 Corozal Municipio|049 Culebra Municipio|051 Dorado Municipio|053 Fajardo Municipio|054 Florida Municipio|055 Guánica Municipio|057 Guayama Municipio|059 Guayanilla Municipio|061 Guaynabo Municipio|063 Gurabo Municipio|065 Hatillo Municipio|067 Hormigueros Municipio|069 Humacao Municipio|071 Isabela Municipio|073 Jayuya Municipio|075 Juana Díaz Municipio|077 Juncos Municipio|079 Lajas Municipio|081 Lares Municipio|083 Las Marías Municipio|085 Las Piedras Municipio|087 Loíza Municipio|089 Luquillo Municipio|091 Manatí Municipio|093 Maricao Municipio|095 Maunabo Municipio|097 Mayagüez Municipio|099 Moca Municipio|101 Morovis Municipio|103 Naguabo Municipio|105 Naranjito Municipio|107 Orocovis Municipio|109 Patillas Municipio|111 Peñuelas Municipio|113 Ponce Municipio|115 Quebradillas Municipio|117 Rincon Municipio|119 Río Grande Municipio|121 Sabana Grande Municipio|123 Salinas Municipio|125 San Germán Municipio|127 San Juan Municipio|129 San Lorenzo Municipio|131 San Sebastián Municipio|133 Santa Isabel Municipio|135 Toa Alta Municipio|137 Toa Baja Municipio|139 Trujillo Alto Municipio|141 Utuado Municipio|143 Vega Alta Municipio|145 Vega Baja Municipio|147 Vieques Municipio|149 Villalba Municipio|151 Yabucoa Municipio|153 Yauco Municipio","RI":"44|001 Bristol County|003 Kent County|005 Newport County|007 Providence County|009 Washington County","SC":"45|001 Abbeville County|003 Aiken County|005 Allendale County|007 Anderson County|009 Bamberg County|011 Barnwell County|013 Beaufort County|015 Berkeley County|017 Calhoun County|019 Charleston County|021 Cherokee County|023 Chester County|025 Chesterfield County|027 Clarendon County|029 Colleton County|031 Darlington County|033 Dillon County|035 Dorchester County|037 Edgefield County|039 Fairfield County|041 Florence County|043 Georgetown County|045 Greenville County|047 Greenwood County|049 Hampton County|051 Horry County|053 Jasper County|055 Kershaw County|057 Lancaster County|059 Laurens County|061 Lee County|063 Lexington County|065 McCormick County|067 Marion County|069 Marlboro County|071 Newberry County|073 Oconee County|075 Orangeburg County|077 Pickens County|079 Richland County|081 Saluda County|083 Spartanburg County|085 Sumter County|087 Union County|089 Williamsburg County|091 York County","SD":"46|003 Aurora County|005 Beadle County|007 Bennett County|009 Bon Homme County|011 Brookings County|013 Brown County|015 Brule County|017 Buffalo County|019 Butte County|021 Campbell County|023 Charles Mix County|025 Clark County|027 Clay County|029 Codington County|031 Corson County|033 Custer County|035 Davison County|037 Day County|039 Deuel County|041 Dewey County|043 Douglas County|045 Edmunds County|047 Fall River County|049 Faulk County|051 Grant County|053 Gregory County|055 Haakon County|057 Hamlin County|059 Hand County|061 Hanson County|063 Harding County|065 Hughes County|067 Hutchinson County|069 Hyde County|071 Jackson County|073 Jerauld County|075 Jones County|077 Kingsbury County|079 Lake County|081 Lawrence County|083 Lincoln County|085 Lyman County|087 McCook County|089 McPherson County|091 Marshall County|093 Meade County|095 Mellette County|097 Miner County|099 Minnehaha County|101 Moody County|102 Shannon County|102 Oglala Lakota County|103 Pennington County|105 Perkins County|107 Potter County|109 Roberts County|111 Sanborn County|115 Spink County|117 Stanley County|119 Sully County|121 Todd County|123 Tripp County|125 Turner County|127 Union County|129 Walworth County|135 Yankton County|137 Ziebach County","TN":"47|001 Anderson County|003 Bedford County|005 Benton County|007 Bledsoe County|009 Blount County|011 Bradley County|013 Campbell County|015 Cannon County|017 Carroll County|019 Carter County|021 Cheatham County|023 Chester County|025 Claiborne County|027 Clay County|029 Cocke County|031 Coffee County|033 Crockett County|035 Cumberland County|037 Davidson County|039 Decatur County|041 DeKalb County|043 Dickson County|045 Dyer County|047 Fayette County|049 Fentress County|051 Franklin County|053 Gibson County|055 Giles County|057 Grainger County|059 Greene County|061 Grundy County|063 Hamblen County|065 Hamilton County|067 Hancock County|069 Hardeman County|071 Hardin County|073 Hawkins County|075 Haywood County|077 Henderson County|079 Henry County|081 Hickman County|083 Houston County|085 Humphreys County|087 Jackson County|089 Jefferson County|091 Johnson County|093 Knox County|095 Lake County|097 Lauderdale County|099 Lawrence County|101 Lewis County|103 Lincoln County|105 Loudon County|107 McMinn County|109 McNairy County|111 Macon County|113 Madison County|115 Marion County|117 Marshall County|119 Maury County|121 Meigs County|123 Monroe County|125 Montgomery County|127 Moore County|129 Morgan County|131 Obion County|133 Overton County|135 Perry County|137 Pickett County|139 Polk County|141 Putnam County|143 Rhea County|145 Roane County|147 Robertson County|149 Rutherford County|151 Scott County|153 Sequatchie County|155 Sevier County|157 Shelby County|159 Smith County|161 Stewart County|163 Sullivan County|165 Sumner County|167 Tipton County|169 Trousdale County|171 Unicoi County|173 Union County|175 Van Buren County|177 Warren County|179 Washington County|181 Wayne County|183 Weakley County|185 White County|187 Williamson County|189 Wilson County","TX":"48|001 Anderson County|003 Andrews County|005 Angelina County|007 Aransas County|009 Archer County|011 Armstrong County|013 Atascosa County|015 Austin County|017 Bailey County|019 Bandera County|021 Bastrop County|023 Baylor County|025 Bee County|027 Bell County|029 Bexar County|031 Blanco County|033 Borden County|035 Bosque County|037 Bowie County|039 Brazoria County|041 Brazos County|043 Brewster County|045 Briscoe County|047 Brooks County|049 Brown County|051 Burleson County|053 Burnet County|055 Caldwell County|057 Calhoun County|059 Callahan County|061 Cameron County|063 Camp County|065 Carson County|067 Cass County|069 Castro County|071 Chambers County|073 Cherokee County|075 Childress County|077 Clay County|079 Cochran County|081 Coke County|083 Coleman County|085 Collin County|087 Collingsworth County|089 Colorado County|091 Comal County|093 Comanche County|095 Concho County|097 Cooke County|099 Coryell County|101 Cottle County|103 Crane County|105 Crockett County|107 Crosby County|109 Culberson County|111 Dallam County|113 Dallas County|115 Dawson County|117 Deaf Smith County|119 Delta County|121 Denton County|123 DeWitt County|125 Dickens County|127 Dimmit County|129 Donley County|131 Duval County|133 Eastland County|135 Ector County|137 Edwards County|139 Ellis County|141 El Paso County|143 Erath County|145 Falls County|147 Fannin County|149 Fayette County|151 Fisher County|153 Floyd County|155 Foard County|157 Fort Bend County|159 Franklin County|161 Freestone County|163 Frio County|165 Gaines County|167 Galveston County|169 Garza County|171 Gillespie County|173 Glasscock County|175 Goliad County|177 Gonzales County|179 Gray County|181 Grayson County|183 Gregg County|185 Grimes County|187 Guadalupe County|189 Hale County|191 Hall County|193 Hamilton County|195 Hansford County|197 Hardeman County|199 Hardin County|201 Harris County|203 Harrison County|205 Hartley County|207 Haskell County|209 Hays County|211 Hemphill County|213 Henderson County|215 Hidalgo County|217 Hill County|219 Hockley County|221 Hood County|223 Hopkins County|225 Houston County|227 Howard County|229 Hudspeth County|231 Hunt County|233 Hutchinson County|235 Irion County|237 Jack County|239 Jackson County|241 Jasper County|243 Jeff Davis County|245 Jefferson County|247 Jim Hogg County|249 Jim Wells County|251 Johnson County|253 Jones County|255 Karnes County|257 Kaufman County|259 Kendall County|261 Kenedy County|263 Kent County|265 Kerr County|267 Kimble County|269 King County|271 Kinney County|273 Kleberg County|275 Knox County|277 Lamar County|279 Lamb County|281 Lampasas County|283 La Salle County|285 Lavaca County|287 Lee County|289 Leon County|291 Liberty County|293 Limestone County|295 Lipscomb County|297 Live Oak County|299 Llano County|301 Loving County|303 Lubbock County|305 Lynn County|307 McCulloch County|309 McLennan County|311 McMullen County|313 Madison County|315 Marion County|317 Martin County|319 Mason County|321 Matagorda County|323 Maverick County|325 Medina County|327 Menard County|329 Midland County|331 Milam County|333 Mills County|335 Mitchell County|337 Montague County|339 Montgomery County|341 Moore County|343 Morris County|345 Motley County|347 Nacogdoches County|349 Navarro County|351 Newton County|353 Nolan County|355 Nueces County|357 Ochiltree County|359 Oldham County|361 Orange County|363 Palo Pinto County|365 Panola County|367 Parker County|369 Parmer County|371 Pecos County|373 Polk County|375 Potter County|377 Presidio County|379 Rains County|381 Randall County|383 Reagan County|385 Real County|387 Red River County|389 Reeves County|391 Refugio County|393 Roberts County|395 Robertson County|397 Rockwall County|399 Runnels County|401 Rusk County|403 Sabine County|405 San Augustine County|407 San Jacinto County|409 San Patricio County|411 San Saba County|413 Schleicher County|415 Scurry County|417 Shackelford County|419 Shelby County|421 Sherman County|423 Smith County|425 Somervell County|427 Starr County|429 Stephens County|431 Sterling County|433 Stonewall County|435 Sutton County|437 Swisher County|439 Tarrant County|441 Taylor County|443 Terrell County|445 Terry County|447 Throckmorton County|449 Titus County|451 Tom Green County|453 Travis County|455 Trinity County|457 Tyler County|459 Upshur County|461 Upton County|463 Uvalde County|465 Val Verde County|467 Van Zandt County|469 Victoria County|471 Walker County|473 Waller County|475 Ward County|477 Washington County|479 Webb County|481 Wharton County|483 Wheeler County|485 Wichita County|487 Wilbarger County|489 Willacy County|491 Williamson County|493 Wilson County|495 Winkler County|497 Wise County|499 Wood County|501 Yoakum County|503 Young County|505 Zapata County|507 Zavala County","UT":"49|001 Beaver County|003 Box Elder County|005 Cache County|007 Carbon County|009 Daggett County|011 Davis County|013 Duchesne County|015 Emery County|017 Garfield County|019 Grand County|021 Iron County|023 Juab County|025 Kane County|027 Millard County|029 Morgan County|031 Piute County|033 Rich County|035 Salt Lake County|037 San Juan County|039 Sanpete County|041 Sevier County|043 Summit County|045 Tooele County|047 Uintah County|049 Utah County|051 Wasatch County|053 Washington County|055 Wayne County|057 Weber County","VA":"51|001 Accomack County|003 Albemarle County|005 Alleghany County|007 Amelia County|009 Amherst County|011 Appomattox County|013 Arlington County|015 Augusta County|017 Bath County|019 Bedford County|021 Bland County|023 Botetourt County|025 Brunswick County|027 Buchanan County|029 Buckingham County|031 Campbell County|033 Caroline County|035 Carroll County|036 Charles City County|037 Charlotte County|041 Chesterfield County|043 Clarke County|045 Craig County|047 Culpeper County|049 Cumberland County|051 Dickenson County|053 Dinwiddie County|057 Essex County|059 Fairfax County|061 Fauquier County|063 Floyd County|065 Fluvanna County|067 Franklin County|069 Frederick County|071 Giles County|073 Gloucester County|075 Goochland County|077 Grayson County|079 Greene County|081 Greensville County|083 Halifax County|085 Hanover County|087 Henrico County|089 Henry County|091 Highland County|093 Isle of Wight County|095 James City County|097 King and Queen County|099 King George County|101 King William County|103 Lancaster County|105 Lee County|107 Loudoun County|109 Louisa County|111 Lunenburg County|113 Madison County|115 Mathews County|117 Mecklenburg County|119 Middlesex County|121 Montgomery County|125 Nelson County|127 New Kent County|131 Northampton County|133 Northumberland County|135 Nottoway County|137 Orange County|139 Page County|141 Patrick County|143 Pittsylvania County|145 Powhatan County|147 Prince Edward County|149 Prince George County|153 Prince William County|155 Pulaski County|157 Rappahannock County|159 Richmond County|161 Roanoke County|163 Rockbridge County|165 Rockingham County|167 Russell County|169 Scott County|171 Shenandoah County|173 Smyth County|175 Southampton County|177 Spotsylvania County|179 Stafford County|181 Surry County|183 Sussex County|185 Tazewell County|187 Warren County|191 Washington County|193 Westmoreland County|195 Wise County|197 Wythe County|199 York County|510 Alexandria city|515 Bedford city|520 Bristol city|530 Buena Vista city|540 Charlottesville city|550 Chesapeake city|570 Colonial Heights city|580 Covington city|590 Danville city|595 Emporia city|600 Fairfax city|610 Falls Church city|620 Franklin city|630 Fredericksburg city|640 Galax city|650 Hampton city|660 Harrisonburg city|670 Hopewell city|678 Lexington city|680 Lynchburg city|683 Manassas city|685 Manassas Park city|690 Martinsville city|700 Newport News city|710 Norfolk city|720 Norton city|730 Petersburg city|735 Poquoson city|740 Portsmouth city|750 Radford city|760 Richmond city|770 Roanoke city|775 Salem city|790 Staunton city|800 Suffolk city|810 Virginia Beach city|820 Waynesboro city|830 Williamsburg city|840 Winchester city","VT":"50|001 Addison County|003 Bennington County|005 Caledonia County|007 Chittenden County|009 Essex County|011 Franklin County|013 Grand Isle County|015 Lamoille County|017 Orange County|019 Orleans County|021 Rutland County|023 Washington County|025 Windham County|027 Windsor County","WA":"53|001 Adams County|003 Asotin County|005 Benton County|007 Chelan County|009 Clallam County|011 Clark County|013 Columbia County|015 Cowlitz County|017 Douglas County|019 Ferry County|021 Franklin County|023 Garfield County|025 Grant County|027 Grays Harbor County|029 Island County|031 Jefferson County|033 King County|035 Kitsap County|037 Kittitas County|039 Klickitat County|041 Lewis County|043 Lincoln County|045 Mason County|047 Okanogan County|049 Pacific County|051 Pend Oreille County|053 Pierce County|055 San Juan County|057 Skagit County|059 Skamania County|061 Snohomish County|063 Spokane County|065 Stevens County|067 Thurston County|069 Wahkiakum County|071 Walla Walla County|073 Whatcom County|075 Whitman County|077 Yakima County","WI":"55|001 Adams County|003 Ashland County|005 Barron County|007 Bayfield County|009 Brown County|011 Buffalo County|013 Burnett County|015 Calumet County|017 Chippewa County|019 Clark County|021 Columbia County|023 Crawford County|025 Dane County|027 Dodge County|029 Door County|031 Douglas County|033 Dunn County|035 Eau Claire County|037 Florence County|039 Fond du Lac County|041 Forest County|043 Grant County|045 Green County|047 Green Lake County|049 Iowa County|051 Iron County|053 Jackson County|055 Jefferson County|057 Juneau County|059 Kenosha County|061 Kewaunee County|063 La Crosse County|065 Lafayette County|067 Langlade County|069 Lincoln County|071 Manitowoc County|073 Marathon County|075 Marinette County|077 Marquette County|078 Menominee County|079 Milwaukee County|081 Monroe County|083 Oconto County|085 Oneida County|087 Outagamie County|089 Ozaukee County|091 Pepin County|093 Pierce County|095 Polk County|097 Portage County|099 Price County|101 Racine County|103 Richland County|105 Rock County|107 Rusk County|109 St. Croix County|111 Sauk County|113 Sawyer County|115 Shawano County|117 Sheboygan County|119 Taylor County|121 Trempealeau County|123 Vernon County|125 Vilas County|127 Walworth County|129 Washburn County|131 Washington County|133 Waukesha County|135 Waupaca County|137 Waushara County|139 Winnebago County|141 Wood County","WV":"54|001 Barbour County|003 Berkeley County|005 Boone County|007 Braxton County|009 Brooke County|011 Cabell County|013 Calhoun County|015 Clay County|017 Doddridge County|019 Fayette County|021 Gilmer County|023 Grant County|025 Greenbrier County|027 Hampshire County|029 Hancock County|031 Hardy County|033 Harrison County|035 Jackson County|037 Jefferson County|039 Kanawha County|041 Lewis County|043 Lincoln County|045 Logan County|047 McDowell County|049 Marion County|051 Marshall County|053 Mason County|055 Mercer County|057 Mineral County|059 Mingo County|061 Monongalia County|063 Monroe County|065 Morgan County|067 Nicholas County|069 Ohio County|071 Pendleton County|073 Pleasants County|075 Pocahontas County|077 Preston County|079 Putnam County|081 Raleigh County|083 Randolph County|085 Ritchie County|087 Roane County|089 Summers County|091 Taylor County|093 Tucker County|095 Tyler County|097 Upshur County|099 Wayne County|101 Webster County|103 Wetzel County|105 Wirt County|107 Wood County|109 Wyoming County","WY":"56|001 Albany County|003 Big Horn County|005 Campbell County|007 Carbon County|009 Converse County|011 Crook County|013 Fremont County|015 Goshen County|017 Hot Springs County|019 Johnson County|021 Laramie County|023 Lincoln County|025 Natrona County|027 Niobrara County|029 Park County|031 Platte County|033 Sheridan County|035 Sublette County|037 Sweetwater County|039 Teton County|041 Uinta County|043 Washakie County|045 Weston County"};
const CLOUDFLARE_ONLY = ["ACCESS_TEAM", "ACCESS_AUD", "REVIEW_EMAILS", "REVIEW_TOKEN", "REVIEW_TOKEN_FALLBACK", "MCP_SECRET", "MCP_SECRET_BACKUP", "TLR_SECRET",
  "STATUS_SECRET", "SETTINGS_KEY", "SETTINGS_KEY_OLD", "SETTINGS_LOCK", "SETTINGS_PANEL", "IMAGE_KEY"];
const SETTING_GROUPS = ["Page", "Coverage", "Auto-posts", "Bot rules", "Categories", "Publishing", "Images", "Weather", "Outages", "Notices", "ThinLine", "Wakes", "Context", "Radio IDs", "Stats and prayers", "Storage"];
const stg = (key, group, type, label, help, extra = {}) => ({ key, group, type, label, help, ...extra });
const ONOFF = ["on", "off"];
// The bot's own settings (profiles' LOCALRULES.md SETTINGS and CATEGORIES). get_work hands the ones set here to the bot
// as owner_settings, and they win over the rules file; one not set here follows LOCALRULES.md (rules: true = no default).
const BOT_CATEGORIES = ["structure_fire", "vehicle_fire", "brush_fire", "outdoor_burn", "smoke_investigation", "gas_leak", "hazmat", "wires_trees_down",
  "transformer_arcing", "power_outage", "explosion", "crash_injury", "crash_fire_ems", "crash_law_only", "train_collision", "rescue", "missing_search", "landing_zone",
  "fight_disturbance", "burglary_breakin", "robbery", "shooting_stabbing", "weapons_complaint", "pursuit", "road_closure", "public_alert", "airport_alert"];
// Sensitive kinds are off unless the owner switches one on, and never auto-post. LOCKED kinds are not settings at all.
const BOT_SENSITIVE = ["medical", "domestic", "overdose", "mental_health", "death_investigation", "runaway"];
const ruleStg = (key, type, label, help, extra = {}) => stg(key, "Bot rules", type, label, help, { rules: true, ...extra });
const catStg = (c, sensitive) => stg(`CATEGORY_${c.toUpperCase()}`, "Categories", "enum", c.replace(/_/g, " "),
  sensitive ? "Sensitive: off by default. You are responsible for what your Page publishes about it." : "",
  { rules: true, options: sensitive ? ["skip", "post"] : ["post", "auto", "dry", "skip"], category: c, advanced: sensitive });
const SETTINGS = [
  stg("PAGE_NAME", "Page", "text", "Page name", "Shown on the review page, the privacy page and notices.", { def: "TLR Scribe" }),
  stg("TIMEZONE", "Page", "enum", "Time zone", "Times in posts and notices.", { def: "America/New_York",
    options: ["America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles", "America/Anchorage", "Pacific/Honolulu", "America/Puerto_Rico"] }),
  stg("REVIEW_URL", "Page", "url", "Review page address", "Used for links in notices, e.g. https://review.example.com"),
  stg("PRIVACY_NAME", "Page", "text", "Privacy page: name", "Shown on /privacy (Meta asks for it)."),
  stg("PRIVACY_EMAIL", "Page", "email", "Privacy page: contact email", "Shown on /privacy."),

  stg("COVERAGE_COUNTIES", "Coverage", "counties", "Your counties", "Every county you cover. Weather checks use them when Weather counties is empty, and the other county lists offer them first."),

  stg("AUTO_POST", "Auto-posts", "enum", "Auto-posts", "on allows scheduled auto-posts at all; off makes every post a draft.", { def: "off", options: ONOFF }),
  stg("AUTO_POST_COUNTIES", "Auto-posts", "counties", "Counties that may auto-post", "Only these counties auto-post; every other county stays a draft. Empty = no county limit."),
  stg("AUTO_POST_DRAFT_ONLY_COUNTIES", "Auto-posts", "counties", "Counties that never auto-post", "Checked first: these stay drafts even when listed above."),
  stg("AUTO_POST_DELAY_MINUTES", "Auto-posts", "int", "Minimum delay (minutes)", "No auto-post publishes sooner than this after it is scheduled.", { def: "5", min: 1, max: 120 }),
  stg("URGENT_AUTO_POST_DELAY_MINUTES", "Auto-posts", "int", "Fire and rescue delay (minutes)", "Structure fires, entrapments, water rescues and explosions wait this long instead of the delays above (crashes with an entrapment too). Empty = the usual delay.", { min: 1, max: 120 }),
  stg("AUTO_POST_MAX_PER_HOUR", "Auto-posts", "int", "Most auto-posts per hour", "Over the cap a due auto-post becomes a draft.", { def: "6", min: 0, max: 100 }),
  stg("AUTO_POST_MAX_PER_DAY", "Auto-posts", "int", "Most auto-posts per day", "", { def: "30", min: 0, max: 500 }),
  stg("DUPLICATE_POST_MINUTES", "Auto-posts", "int", "Refuse a second post for the same kind of call on the same road (minutes, 0 = off)", "", { def: "30", min: 0, max: 240, advanced: true }),
  stg("AUTO_POST_MAX_AGE_MINUTES", "Auto-posts", "int", "Oldest incident that may auto-post (minutes)", "", { def: "60", min: 5, max: 1440, advanced: true }),
  stg("LIVE_EDIT_MAX_ADD", "Auto-posts", "int", "Bot edits to live posts: most characters added", "", { def: "700", min: 50, max: 5000, advanced: true }),
  stg("LIVE_EDIT_MAX_REMOVE", "Auto-posts", "int", "Bot edits to live posts: most characters removed", "Or 20% of the post if that is more.", { def: "400", min: 0, max: 5000, advanced: true }),
  stg("LIVE_TIMEOUT_HOURS", "Auto-posts", "int", "Quiet live posts: no timeout edit after (hours)", "A live post quiet this long is left as it is instead of switched to past tense. 0 turns this off.", { def: "3", min: 0, max: 48, advanced: true }),
  stg("LIVE_EDIT_MAX_PER_HOUR", "Auto-posts", "int", "Bot edits to one live post: most per hour", "", { def: "3", min: 1, max: 30, advanced: true }),
  stg("LIVE_EDIT_TOTAL_ADD", "Auto-posts", "int", "Bot edits to one live post: most characters added in total", "Counted from the last text a person approved (published or owner-edited).", { def: "1500", min: 100, max: 10000, advanced: true }),
  stg("LIVE_EDIT_TOTAL_REMOVE", "Auto-posts", "int", "Bot edits to one live post: most characters removed in total", "Or 35% of the approved text if that is more.", { def: "600", min: 0, max: 10000, advanced: true }),
  stg("STALE_DRAFT_HOURS", "Auto-posts", "int", "Drafts expire after (hours)", "", { def: "12", min: 1, max: 168 }),

  ruleStg("CRASH_AUTO_POST_DELAY_MINUTES", "int", "Crash auto-post delay (minutes)", "Crashes set to auto wait this long instead, so cancels and wrong addresses are caught first.", { min: 1, max: 120 }),
  ruleStg("SERIOUS_AUTO_POST", "enum", "Serious calls", "draft: a crash, fire or road block with a death, coroner, CPR or other serious sign never auto-posts · auto: it may, with no word about a death.", { options: ["draft", "auto"] }),
  ruleStg("STRUCTURE_FIRE_AUTO", "enum", "Structure fires auto-post", "confirmed: only on a working fire or multiple callers · dispatched: on the dispatch, as \"Possible Structure Fire\" until confirmed.", { options: ["confirmed", "dispatched"] }),
  ruleStg("AUTO_POST_LOCATION", "enum", "Location an auto-post needs", "reference: a block, intersection, mile marker, business or landmark · road: a verified road name is enough too. A town or county alone never auto-posts.", { options: ["reference", "road"] }),
  ruleStg("INJURY_DETAIL", "enum", "Injury detail", "condition: only a plain condition (\"minor injuries\") · basic: a simple injury may be named (\"a possible broken arm\"), never graphic.", { options: ["condition", "basic"] }),
  ruleStg("ROAD_BLOCK_POST", "enum", "Road blocks", "blocked: trees, wires, slides or debris blocking a road are posted · extended: only when the radio says the road stays closed for an extended time.", { options: ["blocked", "extended"] }),
  ruleStg("SCENE_FLIGHT_DRAFT", "enum", "Scene flights always a draft", "on: a medical helicopter sent to a scene in your counties always ends as an update or a draft, even with Landing zones skipped. Never auto-posted.", { options: ONOFF, def: "off" }),
  ruleStg("HELICOPTER_UPDATES", "enum", "Helicopter updates", "none: only \"a medical helicopter was requested\" · basic: name the responding helicopter and write when it is cancelled.", { options: ["none", "basic"] }),
  ruleStg("LZ_REASON", "enum", "Landing zone reason", "none: never say why the helicopter is needed · basic: the reason in plain words (\"for a stroke patient\").", { options: ["none", "basic"] }),
  ruleStg("IMAGES", "enum", "Bot asks for map images", "on: a map image on every new incident post. How images look is under Images.", { options: ONOFF }),
  ruleStg("STORM_MODE", "enum", "Storm mode", "off: storm calls are always handled one by one.", { options: ONOFF }),
  ruleStg("STORM_ROUNDUP", "enum", "Storm roundups", "region: one roundup for every affected county · county: one per county.", { options: ["region", "county"] }),
  ruleStg("STORM_AUTO_POST", "enum", "Storm roundups auto-post", "off: a roundup is always a draft · winter: Winter Weather Calls roundups auto-post, with every county in them on the auto-post list · all: Storm Damage and Flooding roundups too.", { options: ["off", "winter", "all"] }),
  ruleStg("STORM_THRESHOLD", "text", "Storm mode starts at", "Storm calls in one county within 60 minutes, at weather level 0 / 1 / 2, e.g. 5 / 4 / 3.", { pattern: "^\\d{1,2} / \\d{1,2} / \\d{1,2}$" }),
  ruleStg("STORM_JOIN_CALLS", "int", "Calls for a county to join a roundup", "Storm calls within 60 minutes that let a nearby county join a roundup that is already open.", { min: 1, max: 10 }),
  ruleStg("STORM_END_HOURS", "int", "Storm mode ends after (hours)", "This long after the last storm call.", { min: 1, max: 24 }),
  ...BOT_CATEGORIES.map((c) => catStg(c, false)),
  ...BOT_SENSITIVE.map((c) => catStg(c, true)),

  stg("PUBLISHER", "Publishing", "enum", "Publish through", "facebook (straight to your Pages) or publer (docs/PUBLISHING.md).", { def: "facebook", options: ["facebook", "publer"] }),
  stg("POST_FOOTER", "Publishing", "text", "Post footer", "The footer every new post and draft ends with, replacing whatever the bot wrote (published posts keep theirs). Separate the two lines with \\n. Start it with \"Information is ... from live scanner\" so the Worker's checks find it. Empty = the bot copies FOOTER from LOCALRULES.md."),
  stg("FB_LINK_COMMENT", "Publishing", "text", "Move the link line to a comment", "on moves the footer's 🎧 line into a comment under each post; another value is the start of the line to move. Empty or off = keep it in the post."),
  stg("FB_LINK_COMMENT_TEXT", "Publishing", "text", "Link comment text", "Replaces that comment's text. Empty = the line itself.", { advanced: true }),
  stg("MAIN_SHARE", "Publishing", "enum", "Share other Pages' posts on the main Page", "off: only when you tap Share to on a post · auto: an auto-post that is only on another Page is shared on the main Page once it is one of the types below. Posts the main Page has in full are never shared.", { def: "off", options: ["off", "auto"] }),
  stg("MAIN_SHARE_TYPES", "Publishing", "text", "Types shared by themselves", "Incident types as they start a post, separated by \";\". \"helicopter\" = a crash or person struck with a medical helicopter requested. \"any crash\" = every crash or person struck.", { def: SHARE_TYPES_DEFAULT }),
  stg("MAIN_SHARE_MAX_PER_DAY", "Publishing", "int", "Most automatic shares per day", "", { def: "6", min: 0, max: 100 }),
  stg("MAIN_SHARE_TAG", "Publishing", "enum", "Tag the other Page in a share", "on: @mentions it, once Test tagging (Facebook Pages) has worked for that Page; until then its plain name is used.", { def: "off", options: ONOFF }),
  stg("FB_API_VERSION", "Publishing", "text", "Graph API version", "", { def: "v25.0", advanced: true, pattern: "^v\\d+\\.\\d+$" }),
  stg("PUBLER_WORKSPACE", "Publishing", "text", "Publer workspace ID", "", { advanced: true }),
  stg("PUBLER_ACCOUNTS", "Publishing", "text", "Publer account IDs", "Comma-separated.", { advanced: true }),
  stg("PUBLER_DAILY_LIMIT", "Publishing", "int", "Publer posts per day", "Your plan's limit.", { def: "24", min: 1, max: 500, advanced: true }),
  stg("PUBLER_KEY", "Publishing", "secret", "Publer API key", "", { advanced: true }),

  stg("IMAGE_BASE", "Images", "url", "Image Worker address", "e.g. https://<name>.<account>.workers.dev/map.png"),
  stg("IMAGE_MAP", "Images", "enum", "Images", "on: map images · off: text banner without a map · none: text-only posts.", { def: "on", options: ["on", "off", "none"] }),
  stg("IMAGE_SHAPE", "Images", "enum", "Image shape", "", { def: "square", options: ["square", "tall"] }),
  stg("CAMERA_IMAGES", "Images", "enum", "Traffic camera pictures", "on: an Ohio post whose map point is next to an ODOT traffic camera on the same road shows the camera's picture instead of the map for its first hours (Ohio only for now).", { def: "off", options: ["off", "on"] }),
  stg("CAMERA_DISTANCE", "Images", "int", "Camera distance (meters)", "How close the camera must be to the map point. Default 300.", { min: 50, max: 1000, advanced: true }),
  stg("CAMERA_LANDMARKS", "Images", "text", "Landmark cameras", "A post naming a landmark gets that camera, by name, if its map point is within 5 km. Entries separated by ||: words; more words => camera name, e.g. \"12th Street Bridge; 13th Street Bridge => Ashland Bridge\". Used in the camera's own state, only offered on the review page elsewhere; add \"=> option\" to always only offer it, \"=> auto\" to always use it.", { advanced: true }),
  stg("CAMERA_GRAB_EVERY_MINUTES", "Images", "int", "Grab camera frames every (minutes)", "While a camera post is new, a frame is saved this often for the review page's picker. 0 = only when you tap Grab frame. Default 2.", { min: 0, max: 60, advanced: true }),
  stg("CAMERA_GRAB_FOR_MINUTES", "Images", "int", "Grab camera frames for (minutes)", "How long after a camera post is made frames are grabbed by themselves. Default 60.", { min: 5, max: 360, advanced: true }),
  stg("CAMERA_MAX_AGE_MINUTES", "Images", "int", "Camera picture for (minutes)", "After this long from the pick, a redrawn image shows the map again. Default 180.", { min: 15, max: 1440, advanced: true }),
  stg("OHGO_API_KEY", "Images", "secret", "OHGO API key", "Optional, free from publicapi.ohgo.com. Without it the camera list comes from the feed the OHGO map reads.", { advanced: true }),
  stg("FB_PHOTO_MODE", "Images", "enum", "How the map goes on Facebook", "attach: posted as an attached photo, so a redrawn image is swapped on the live post automatically. photo: the older photo post, which can't be swapped (redraw, download and replace by hand).", { def: "attach", options: ["attach", "photo"], advanced: true }),

  stg("WEATHER", "Weather", "enum", "Weather checks", "National Weather Service watches and warnings for your counties.", { def: "on", options: ONOFF }),
  stg("WX_COUNTIES", "Weather", "wxcounties", "Weather counties", "Empty = your counties under Coverage."),
  stg("WX_EVERY_MINUTES", "Weather", "int", "Check every (minutes)", "Default 5, or 2 while NWS alert posts are on.", { min: 1, max: 60, advanced: true }),
  stg("WX_POST", "Weather", "enum", "Post NWS alerts", "off: none · draft or auto: on, each alert type as chosen below (draft = a draft for you; auto = a verified alert publishes at once to the Pages whose counties it covers, when Auto-posting is on). A type with no choice of its own follows this. Text is the NWS's own, cleaned up.", { def: "off", options: ["off", "draft", "auto"] }),
  stg("WX_POST_EVENTS", "Weather", "wxevents", "NWS alerts to post", "Tick the alert types to post, each as a draft or auto-post. Special Weather Statements are never posted.", { def: WX_POST_DEFAULT_EVENTS, catalog: WX_EVENT_CATALOG }),
  stg("WX_POST_MAX_PER_HOUR", "Weather", "int", "NWS alert posts per hour", "Past this, new alerts become drafts.", { def: "10", min: 1, max: 60, advanced: true }),
  stg("WX_POST_FOOTER", "Weather", "text", "Last line of NWS alert posts", "", { def: WX_FOOTER, advanced: true }),
  stg("OUTAGE_MAPS", "Outages", "text", "Utility outage maps", "Name=kubra:<stormcenter id>/<view id>, Name=touchstone:<ST>:https://<map> or Name=coop:<ST>:<id>.outagemap.coop, separated by \";\". Customers out per county go to the bot (get_work power_outages), only to back up incidents heard on the radio. Empty = off."),
  stg("OUTAGE_JUMP_PERCENT", "Outages", "text", "Outage jump", "Percent of a county's customers that, newly out over its usual count, marks a jump the bot can tie to an incident heard on the radio. Default 2.", { def: "2", pattern: "^\\d+(\\.\\d+)?$" }),
  stg("OUTAGE_EVERY_MINUTES", "Outages", "int", "Check every (minutes)", "Default 5.", { min: 2, max: 60, advanced: true }),
  stg("WX_USER_AGENT", "Weather", "text", "Contact for the weather service", "NWS asks for a contact (site or email) in each request.", { advanced: true }),

  stg("DISCORD_USERNAME", "Notices", "text", "Discord name", "Default: the page name."),
  stg("DISCORD_WEBHOOK_URL", "Notices", "secret", "Discord webhook (everything)", "Used for anything without its own channel below.", { host: ["discord.com", "discordapp.com"] }),
  stg("DISCORD_WEBHOOK_DRAFTS", "Notices", "secret", "Discord webhook: drafts", "", { host: ["discord.com", "discordapp.com"] }),
  stg("DISCORD_WEBHOOK_UPDATES", "Notices", "secret", "Discord webhook: post updates", "Edits to drafts and live posts. Empty: the drafts webhook.", { host: ["discord.com", "discordapp.com"] }),
  stg("DISCORD_WEBHOOK_POSTS", "Notices", "secret", "Discord webhook: posts", "", { host: ["discord.com", "discordapp.com"] }),
  stg("DISCORD_WEBHOOK_LOG", "Notices", "secret", "Discord webhook: run log", "", { host: ["discord.com", "discordapp.com"] }),
  stg("DISCORD_WEBHOOK_PRAYERS", "Notices", "secret", "Discord webhook: prayers", "", { host: ["discord.com", "discordapp.com"], advanced: true }),
  stg("PUSHOVER_TOKEN", "Notices", "secret", "Pushover app token", ""),
  stg("PUSHOVER_USER", "Notices", "secret", "Pushover user key", ""),
  stg("PUSHOVER_SOUND", "Notices", "text", "Pushover sound", "", { advanced: true }),
  stg("PUSHOVER_PRIORITY", "Notices", "int", "Pushover priority: drafts", "-2 to 2.", { def: "0", min: -2, max: 2, advanced: true }),
  stg("PUSHOVER_LIVE_EDIT_PRIORITY", "Notices", "int", "Pushover priority: bot edits to live posts", "", { def: "0", min: -2, max: 2, advanced: true }),
  stg("PUSHOVER_AUTO_PRIORITY", "Notices", "int", "Pushover priority: auto-posts", "", { def: "0", min: -2, max: 2, advanced: true }),
  stg("PUSHOVER_PULLBACK_PRIORITY", "Notices", "int", "Pushover priority: auto-posts pulled back", "", { def: "0", min: -2, max: 2, advanced: true }),
  stg("PUSHOVER_URGENT_PRIORITY", "Notices", "int", "Pushover priority: urgent", "", { def: "1", min: -2, max: 2, advanced: true }),
  stg("NOTIFY_UPDATES", "Notices", "enum", "Notices for updates", "off skips Discord notices for draft and live-post updates.", { def: "on", options: ONOFF }),
  stg("NOTIFY_URGENT_TYPES", "Notices", "regex", "Urgent types (regex)", "", { advanced: true }),
  stg("NOTIFY_URGENT_UPDATES", "Notices", "regex", "Urgent updates (regex)", "", { advanced: true }),

  stg("TLR_HOST", "ThinLine", "url", "ThinLine address", "e.g. https://scanner.example.com. Changing it needs the API key again.", { pair: "TLR_API_KEY" }),
  stg("TLR_API_KEY", "ThinLine", "secret", "ThinLine API key", "A tlr_... key with the Transcripts capability.", { pairOf: "TLR_HOST" }),
  stg("POLL", "ThinLine", "enum", "Transcript poller", "Catches alerts the webhook missed.", { def: "off", options: ONOFF }),
  stg("SEVERITIES", "ThinLine", "text", "Alert severities", "e.g. critical,warning. Empty = all.", { advanced: true }),
  stg("TALKGROUPS", "ThinLine", "text", "Webhook talkgroups", "Empty = the poller's list.", { advanced: true }),
  stg("POLL_TALKGROUPS", "ThinLine", "text", "Poller talkgroups", "Labels, refs, system/talkgroup pairs or whole systems (21019/*). Empty = every channel.", { advanced: true }),
  stg("POLL_KEYWORDS", "ThinLine", "text", "Poller keywords", "Words that make a transcript an alert. Empty = the built-in list.", { advanced: true }),
  stg("POLL_LOOKBACK_MINUTES", "ThinLine", "int", "Poller look-back (minutes)", "", { def: "20", min: 1, max: 120, advanced: true }),
  stg("TONE_WAIT_MINUTES", "ThinLine", "int", "Wait for a tone alert's transcript (minutes)", "An alert sent on the tones, before its transcript exists, is held this long for the transcript (saved as soon as it comes), then saved as tones-only.", { def: "2", min: 0, max: 30, advanced: true }),
  stg("POLL_MAX_PAGES", "ThinLine", "int", "Poller pages per check", "", { def: "8", min: 1, max: 50, advanced: true }),
  stg("CORRECTION_WINDOW_MINUTES", "ThinLine", "int", "Corrected transcripts window (minutes)", "", { def: "45", min: 0, max: 240, advanced: true }),
  stg("JUNK_PHRASES", "ThinLine", "text", "Extra junk phrases", "Comma-separated transcripts to drop.", { advanced: true }),
  stg("TALKGROUP_CHECK", "ThinLine", "enum", "Daily talkgroup check", "", { def: "on", options: ONOFF }),
  stg("TALKGROUP_CHECK_HOURS", "ThinLine", "int", "Talkgroup check every (hours)", "", { def: "24", min: 1, max: 168, advanced: true }),
  stg("PREFIX", "ThinLine", "text", "Alert prefix", "", { def: "🚨", advanced: true }),
  stg("MAX_CHARS", "ThinLine", "int", "Alert text length", "", { def: "280", min: 50, max: 5000, advanced: true }),
  stg("INCLUDE_TRANSCRIPT", "ThinLine", "enum", "Include the transcript", "", { def: "true", options: ["true", "false"], advanced: true }),
  stg("PROMO", "ThinLine", "text", "Promo lines", "Separated by ||. off = none.", { advanced: true }),
  stg("HASHTAGS", "ThinLine", "text", "Hashtags", "", { advanced: true }),

  stg("WAKE_EVERY_MINUTES", "Wakes", "int", "Wake Claude at most every (minutes)", "", { def: "3", min: 1, max: 60 }),
  stg("WAKE_FIXED_MINUTES", "Wakes", "int", "Fixed run slots (minutes)", "0 = event-driven wakes. 5 or more, a divisor of 60.", { def: "0", min: 0, max: 60 }),
  stg("WAKE_FIXED_URGENT_MINUTES", "Wakes", "int", "Urgent wakes within (minutes)", "With fixed slots.", { def: "3", min: 0, max: 60 }),
  stg("WAKE_FIXED_CATCHUP_MINUTES", "Wakes", "int", "Catch-up after (minutes)", "With fixed slots. Empty = the slot length.", { min: 0, max: 120, advanced: true }),
  stg("ALERT_URGENT", "Wakes", "enum", "Urgent alerts wake sooner", "", { def: "on", options: ONOFF, advanced: true }),
  stg("ALERT_URGENT_FIRE_MINUTES", "Wakes", "int", "Urgent alerts within (minutes)", "", { def: "3", min: 0, max: 60, advanced: true }),
  stg("ALERT_URGENT_WORDS", "Wakes", "regex", "Urgent alert words (regex)", "Empty = the built-in list.", { advanced: true }),
  stg("PAGE_FIRST_WORDS", "Wakes", "regex", "Pages read first (regex)", "Crash and fire pages are read before other waiting traffic. Empty = the built-in list.", { advanced: true }),
  stg("MAX_RUN_MINUTES", "Wakes", "int", "A run counts as running for (minutes)", "", { def: "15", min: 5, max: 60, advanced: true }),
  stg("RUN_MAX_ITEMS", "Wakes", "int", "Most items per run", "", { def: "15", min: 1, max: 100, advanced: true }),
  stg("CLAUDE_FIRE_URL", "Wakes", "url", "Main task trigger address", "Changing it needs the token again.", { pair: "CLAUDE_FIRE_TOKEN" }),
  stg("CLAUDE_FIRE_TOKEN", "Wakes", "secret", "Main task trigger token", "", { pairOf: "CLAUDE_FIRE_URL" }),
  stg("URGENT_RUN", "Wakes", "enum", "Urgent run", "on: an urgent alert (structure fire, entrapment...) that comes in while a run is going starts a second short run at once for it.", { def: "on", options: ONOFF }),
  stg("URGENT_RUN_MINUTES", "Wakes", "int", "An urgent run counts as running for (minutes)", "", { def: "10", min: 3, max: 30, advanced: true }),
  stg("CLAUDE_FIRE_URL_BACKUP", "Wakes", "url", "Backup task trigger address", "Optional: the main task copied on a second Claude account, used when this account runs out. Changing it needs the token again.", { pair: "CLAUDE_FIRE_TOKEN_BACKUP" }),
  stg("CLAUDE_FIRE_TOKEN_BACKUP", "Wakes", "secret", "Backup task trigger token", "", { pairOf: "CLAUDE_FIRE_URL_BACKUP" }),
  stg("AI_ACCOUNT", "Wakes", "enum", "Which AI account", "auto: the main account, switching to the backup when a wake is refused or a run doesn't start · primary or backup: always that one.", { def: "auto", options: ["auto", "primary", "backup"] }),
  stg("BACKUP_HOLD_MINUTES", "Wakes", "int", "Stay on the backup for (minutes)", "After a switch, then the main account is tried again.", { def: "120", min: 15, max: 1440, advanced: true }),
  stg("RUN_START_MINUTES", "Wakes", "int", "A run that hasn't started after (minutes)", "counts as failed: the next wake goes to the other account (or is retried).", { def: "6", min: 3, max: 30, advanced: true }),
  stg("CLAUDE_FIRE_URL_LIGHT", "Wakes", "url", "Light task trigger address", "Optional. Changing it needs the token again.", { pair: "CLAUDE_FIRE_TOKEN_LIGHT" }),
  stg("CLAUDE_FIRE_TOKEN_LIGHT", "Wakes", "secret", "Light task trigger token", "", { pairOf: "CLAUDE_FIRE_URL_LIGHT" }),

  stg("CONTEXT", "Context", "enum", "Radio context", "on: keep radio traffic while an incident is active · always: keep all traffic (railroad).", { def: "off", options: ["on", "off", "always"] }),
  stg("CONTEXT_TALKGROUPS", "Context", "text", "Context talkgroups", "Same forms as the poller's. Empty = every channel.", { advanced: true }),
  stg("CONTEXT_WINDOW_MINUTES", "Context", "int", "Active after an alert for (minutes)", "", { def: "60", min: 5, max: 525600, advanced: true }),
  stg("CONTEXT_MIN_WORDS", "Context", "int", "Shortest line kept (words)", "", { def: "6", min: 1, max: 50, advanced: true }),
  stg("CONTEXT_MAX_LINES", "Context", "int", "Lines per batch", "", { def: "60", min: 5, max: 500, advanced: true }),
  stg("CONTEXT_EVERY_MINUTES", "Context", "int", "Batch every (minutes)", "", { def: "5", min: 1, max: 120, advanced: true }),
  stg("CONTEXT_CATCHUP_BATCHES", "Context", "int", "Batches saved at once when behind", "A busy feed with more new lines than one batch holds is saved as this many batches in the same minute.", { def: "4", min: 1, max: 10, advanced: true }),
  stg("NEARBY_ALERTS", "Context", "enum", "Batches list the alerts heard during them", "Default on with Radio context = always: an alert read before the traffic that names its train is read again with that traffic.", { options: ONOFF, advanced: true }),
  stg("SAME_NUMBER", "Context", "enum", "New items list earlier lines with the same house number", "Default on: a clear dispatch an earlier run skipped is read with the garbled page being drafted.", { options: ONOFF, advanced: true }),
  stg("SAME_NUMBER_MINUTES", "Context", "int", "Same house number: minutes to look back", "", { def: "90", min: 10, max: 240, advanced: true }),
  stg("OUTCOME_LINES", "Context", "enum", "Open incidents list likely outcome lines", "Default on: no injuries, refusals, reopened roads and clearings heard in the county are handed to each run until used or ruled out, and a post can't time out before that.", { options: ONOFF, advanced: true }),
  stg("NEARBY_ALERT_MINUTES", "Context", "int", "Nearby alerts: minutes before a batch's first line", "", { def: "15", min: 1, max: 60, advanced: true }),
  stg("CONTEXT_FIRE_EVERY_MINUTES", "Context", "int", "Wake for batches every (minutes)", "", { def: "30", min: 1, max: 240, advanced: true }),
  stg("CONTEXT_URGENT_FIRE_MINUTES", "Context", "int", "Urgent traffic wakes within (minutes)", "", { def: "2", min: 0, max: 60, advanced: true }),
  stg("CONTEXT_FOLLOW_MINUTES", "Context", "int", "Follow addresses after an alert (minutes)", "", { def: "20", min: 0, max: 120, advanced: true }),
  stg("CONTEXT_URGENT", "Context", "enum", "Urgent traffic wakes sooner", "", { def: "on", options: ONOFF, advanced: true }),
  stg("CONTEXT_URGENT_WORDS", "Context", "regex", "Urgent traffic words (regex)", "", { advanced: true }),
  stg("SYMBOL_PATTERN", "Context", "regex", "Extra train symbol pattern (regex)", "traffic_search lists these as symbol candidates besides letter + 3 digits + day.", { advanced: true }),
  stg("HOT_MINUTES", "Context", "int", "Faster timings after a change (minutes)", "", { def: "60", min: 0, max: 600, advanced: true }),
  stg("CONTEXT_EVERY_MINUTES_HOT", "Context", "int", "Batch every, while hot (minutes)", "", { def: "2", min: 1, max: 60, advanced: true }),
  stg("CONTEXT_FIRE_EVERY_MINUTES_HOT", "Context", "int", "Wake every, while hot (minutes)", "", { def: "3", min: 1, max: 60, advanced: true }),
  stg("ACTIVE_FIRE_EVERY_MINUTES", "Context", "int", "Ongoing incident wakes every (minutes)", "", { def: "2", min: 1, max: 60, advanced: true }),
  stg("ACTIVE_IDLE_MINUTES", "Context", "int", "Ongoing incident idle after (minutes)", "", { def: "90", min: 5, max: 600, advanced: true }),

  stg("RADIO_LEARN", "Radio IDs", "enum", "Learn radio IDs", "", { def: "on", options: ONOFF, advanced: true }),
  stg("RADIO_UNIT_LABELS", "Radio IDs", "enum", "Send learned unit labels to the bot", "", { def: "off", options: ONOFF, advanced: true }),
  stg("RADIO_EVERY_MINUTES", "Radio IDs", "int", "Count every (minutes)", "", { def: "5", min: 1, max: 60, advanced: true }),
  stg("RADIO_HALF_LIFE_DAYS", "Radio IDs", "int", "Old counts fade over (days)", "", { def: "7", min: 1, max: 90, advanced: true }),

  stg("INSIGHTS", "Stats and prayers", "enum", "Post stats", "Facebook views, reach and clicks per post.", { def: "on", options: ONOFF }),
  stg("INSIGHTS_EVERY_MINUTES", "Stats and prayers", "int", "Read stats every (minutes)", "", { def: "15", min: 5, max: 240, advanced: true }),
  stg("INSIGHTS_BATCH", "Stats and prayers", "int", "Posts per read", "", { def: "8", min: 1, max: 25, advanced: true }),
  stg("INSIGHTS_DAYS", "Stats and prayers", "int", "Read posts for (days)", "", { def: "7", min: 1, max: 30, advanced: true }),
  stg("PRAYERS", "Stats and prayers", "enum", "Prayer counter", "", { def: "off", options: ONOFF }),
  stg("PRAYER_EVERY_MINUTES", "Stats and prayers", "int", "Count every (minutes)", "", { def: "15", min: 5, max: 240, advanced: true }),
  stg("PRAYER_DAYS", "Stats and prayers", "int", "Recount posts for (days)", "", { def: "3", min: 1, max: 30, advanced: true }),

  stg("D1_KEEP_DAYS", "Storage", "int", "Keep alerts and batches (days)", "", { def: "3", min: 1, max: 90, advanced: true }),
  stg("CLEANUP_MINUTE", "Storage", "int", "Cleanup minute of the hour", "", { def: "30", min: 0, max: 59, advanced: true }),
];
const SETTING_BY_KEY = new Map(SETTINGS.map((x) => [x.key, x]));
// Facebook Pages (see "Several Facebook Pages"): the main Page's keys and each extra Page's, FB_PAGES itself.
const PAGE_KEY_RE = /^FB_PAGE_(ID|TOKEN|COUNTIES|TITLE|AREA)(?:_([A-Z0-9_]{1,20}))?$/;
function settingDef(key) {
  if (SETTING_BY_KEY.has(key)) return SETTING_BY_KEY.get(key);
  if (key === "FB_PAGES") return { key, group: "Pages", type: "text", label: "Extra Pages", pattern: "^[A-Z0-9_, ]*$" };
  const m = PAGE_KEY_RE.exec(key);
  if (!m || (m[2] && m[2] === "MAIN")) return null;
  const type = { ID: "pageid", TOKEN: "secret", COUNTIES: "counties", TITLE: "text", AREA: "text" }[m[1]];
  return { key, group: "Pages", type, label: `${m[1].toLowerCase()} (${m[2] || "main"})`, page: m[2] || "main" };
}

// --- County list (data/us-counties.csv, inlined by tools/build_worker.py) ---
let countyIdx = null;
function countyIndex() {
  if (countyIdx) return countyIdx;
  countyIdx = new Map();
  for (const [stc, packed] of Object.entries(US_COUNTIES)) {
    const [fips, ...rest] = String(packed).split("|");
    countyIdx.set(stc, rest.map((x) => {
      const code = x.slice(0, 3), name = x.slice(4);
      return { fips: fips + code, name, label: `${name}, ${stc}`, ugc: `${stc}C${code}` };
    }));
  }
  return countyIdx;
}
function countyByLabel(label) {
  const m = /^(.+),\s*([A-Za-z]{2})$/.exec(String(label || "").trim());
  if (!m) return null;
  const want = m[1].trim().toLowerCase();
  return (countyIndex().get(m[2].toUpperCase()) || []).find((c) => c.name.toLowerCase() === want) || null;
}
// Weather counties: WX_COUNTIES, else the coverage counties turned into NWS county codes.
function wxCountiesValue(env) {
  if (String(env.WX_COUNTIES || "").trim()) return String(env.WX_COUNTIES);
  return countyList(env.COVERAGE_COUNTIES).map((x) => countyByLabel(x)).filter(Boolean).map((c) => `${c.ugc}=${c.label}`).join(";");
}

// What get_work hands the bot as owner_settings: the auto-post settings the Worker enforces (their effective values), the
// county lists and Pages, and the bot rules and categories set on the Settings tab. No secrets.
function ownerSettings(env) {
  const val = (k) => { const v = env[k]; return v == null || String(v).trim() === "" ? null : String(v).trim(); };
  // AUTO_POST is always the Worker's real switch (off means nothing auto-posts, whatever the file says). The rest are
  // listed only when the owner set them, so an unset Worker value never replaces a stricter line in LOCALRULES.md.
  const out = {
    note: "Set on the review page's Settings tab. These win over the same SETTINGS, CATEGORIES and county lines in LOCALRULES.md (never over CORE.md or LOCKED rules). Anything not listed here follows LOCALRULES.md.",
    AUTO_POST: String(val("AUTO_POST") || "off").toLowerCase(),
  };
  if (val("AUTO_POST_DELAY_MINUTES")) out.AUTO_POST_DELAY_MINUTES = Number(val("AUTO_POST_DELAY_MINUTES"));
  if (val("AUTO_POST_COUNTIES")) out.AUTO_POST_COUNTIES = val("AUTO_POST_COUNTIES");
  if (val("AUTO_POST_DRAFT_ONLY_COUNTIES")) out.DRAFT_ONLY_COUNTIES = val("AUTO_POST_DRAFT_ONLY_COUNTIES");
  else if (val("AUTO_POST_COUNTIES")) out.DRAFT_ONLY_COUNTIES = "every county not in AUTO_POST_COUNTIES";
  if (val("COVERAGE_COUNTIES")) out.COVERAGE_COUNTIES = val("COVERAGE_COUNTIES");
  if (multiPage(env)) out.FACEBOOK_PAGES = fbPages(env).map((p) => ({ page: p.title, counties: p.counties.length ? p.counties.map((c) => countyByLabel(c)?.label || c).join("; ") : "every county no other Page lists" }));
  const cats = {};
  for (const d of SETTINGS) {
    if (!d.rules || val(d.key) == null) continue;
    if (d.category) cats[d.category] = val(d.key); else out[d.key] = val(d.key);
  }
  // gas_leak_hazmat was split into gas_leak and hazmat (2026-12-09): a value saved under the old name still applies to
  // whichever of the two has none of its own.
  const oldGas = val("CATEGORY_GAS_LEAK_HAZMAT");
  if (oldGas != null) for (const c of ["gas_leak", "hazmat"]) if (cats[c] == null) cats[c] = oldGas;
  if (Object.keys(cats).length) out.CATEGORIES = cats;
  return out;
}
// Contradictions between the county lists, each with a one-click fix where there is an obvious one (the panel applies
// it as an unsaved change, so the owner still reviews and saves it).
function settingsChecks(env) {
  const labels = (k) => countyList(env[k]).map((x) => countyByLabel(x)?.label).filter(Boolean);
  const cov = labels("COVERAGE_COUNTIES"), covSet = new Set(cov), out = [];
  const addTo = (missing) => ({ key: "COVERAGE_COUNTIES", value: [...cov, ...missing].join("; ") });
  if (cov.length) {
    const auto = labels("AUTO_POST_COUNTIES").filter((c) => !covSet.has(c));
    if (auto.length) out.push({ text: `Counties that may auto-post but aren't in Your counties: ${auto.join("; ")}.`, fix: addTo(auto), fix_label: "Add them to Your counties" });
    const paged = [...new Set(fbPages(env).flatMap((p) => p.counties.map((c) => countyByLabel(c)?.label).filter(Boolean)))].filter((c) => !covSet.has(c));
    if (paged.length) out.push({ text: `Counties a Page lists but aren't in Your counties: ${paged.join("; ")}.`, fix: addTo(paged), fix_label: "Add them to Your counties" });
    if (String(env.WX_COUNTIES || "").trim()) {
      const wx = new Set(String(env.WX_COUNTIES).split(";").map((x) => x.split("=")[0].trim()));
      const noWx = cov.filter((c) => !wx.has(countyByLabel(c).ugc));
      if (noWx.length) out.push({ text: `Your counties without weather checks: ${noWx.join("; ")}. With Weather counties empty, every one of Your counties is checked.`,
        fix: { key: "WX_COUNTIES", value: null }, fix_label: "Check weather for all of Your counties" });
    }
  } else out.push({ text: "Your counties (Coverage) is empty: weather checks and the county pickers use it." });
  const both = labels("AUTO_POST_COUNTIES").filter((c) => labels("AUTO_POST_DRAFT_ONLY_COUNTIES").includes(c));
  if (both.length) out.push({ text: `Listed both as auto-post and never auto-post (never wins): ${both.join("; ")}.` });
  return out;
}

// --- Encryption (AES-256-GCM, key from SETTINGS_KEY) ---
const b64 = (u8) => btoa(String.fromCharCode(...u8));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
function settingsKeyOk(env) { return String(env.SETTINGS_KEY || "").length >= 32; }
// KEY ROTATION: to change the key, keep the current one as the secret SETTINGS_KEY_OLD and put the new one in
// SETTINGS_KEY. Secrets still sealed with the old key are read with it and re-encrypted with the new one by the cron
// (rotateSettings); the setup page says when none are left, and SETTINGS_KEY_OLD can then be deleted.
const cryptoKeys = new Map(); // raw key -> CryptoKey
async function deriveSettingsKey(raw) {
  if (cryptoKeys.has(raw)) return cryptoKeys.get(raw);
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(raw), "HKDF", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("tlr-scribe settings v1"), info: new Uint8Array() },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  if (cryptoKeys.size > 4) cryptoKeys.clear();
  cryptoKeys.set(raw, key);
  return key;
}
async function settingsCryptoKey(env) { return settingsKeyOk(env) ? deriveSettingsKey(String(env.SETTINGS_KEY)) : null; }
function oldKeyOk(env) { return String(env.SETTINGS_KEY_OLD || "").length >= 32 && env.SETTINGS_KEY_OLD !== env.SETTINGS_KEY; }
async function sealSecret(env, name, value) {
  const key = await settingsCryptoKey(env);
  if (!key) throw new Error("secrets need the SETTINGS_KEY Worker secret (32+ characters) first");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(name) }, key, new TextEncoder().encode(value)));
  return `v1:${b64(iv)}:${b64(ct)}`;
}
async function openWith(key, name, sealed) {
  const [v, iv, ct] = String(sealed).split(":");
  if (v !== "v1" || !iv || !ct) throw new Error("not a sealed value");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv), additionalData: new TextEncoder().encode(name) }, key, unb64(ct));
  return new TextDecoder().decode(pt);
}
// Returns { v, old }: the value (null when no key can read it) and whether it needed SETTINGS_KEY_OLD.
async function openSecret(env, name, sealed) {
  const key = await settingsCryptoKey(env);
  if (key) { try { return { v: await openWith(key, name, sealed), old: false }; } catch {} }
  if (oldKeyOk(env)) { try { return { v: await openWith(await deriveSettingsKey(String(env.SETTINGS_KEY_OLD)), name, sealed), old: true }; } catch {} }
  return { v: null, old: false };
}
// Each stored value is opened once per isolate (and per pair of keys); results are kept in openedSecrets.
async function secretOf(env, r) {
  const memo = `${r.key}\n${r.value}\n${env.SETTINGS_KEY || ""}\n${env.SETTINGS_KEY_OLD || ""}`;
  if (!openedSecrets.has(memo)) {
    const res = await openSecret(env, r.key, r.value);
    if (res.v == null) console.warn("settings: cannot decrypt", r.key, "(SETTINGS_KEY changed? enter it again on the Settings tab)");
    if (openedSecrets.size > 200) openedSecrets.clear();
    openedSecrets.set(memo, res);
  }
  return openedSecrets.get(memo);
}
// Cron: re-encrypt secrets still sealed with SETTINGS_KEY_OLD (a few per minute).
async function rotateSettings(env) {
  const base = env.__base || env;
  if (panelOff(base) || !oldKeyOk(base) || !settingsKeyOk(base) || !dbOf(base)) return 0;
  const db = await settingsDb(base);
  let n = 0;
  for (const r of await panelRows(base, true)) {
    if (!r.secret || n >= 20) continue;
    const res = await secretOf(base, r);
    if (!res.old || res.v == null) continue;
    const sealed = await sealSecret(base, r.key, res.v);
    await db.batch([
      db.prepare("UPDATE settings SET value = ?1 WHERE key = ?2 AND value = ?3").bind(sealed, r.key, r.value),
      db.prepare("INSERT INTO settings_history (key, at, by, action, old, new) VALUES (?1, ?2, 'worker', 're-encrypted with the new SETTINGS_KEY', NULL, NULL)").bind(r.key, Date.now()),
    ]);
    n++;
  }
  if (n) { settingsCache.delete(db); console.log("settings: re-encrypted", n, "secret(s) with the new SETTINGS_KEY"); }
  return n;
}
// For the setup page and the Settings tab: secrets nothing can read, and secrets still on the old key.
async function secretHealth(env) {
  const base = env.__base || env;
  const out = { unreadable: [], old: [] };
  if (panelOff(base) || !dbOf(base)) return out;
  for (const r of await panelRows(base)) {
    if (!r.secret) continue;
    const res = await secretOf(base, r);
    if (res.v == null) out.unreadable.push(r.key); else if (res.old) out.old.push(r.key);
  }
  return out;
}

// --- Storage and merge ---
const settingsSchema = new WeakMap();
async function settingsDb(env) {
  const db = dbOf(env);
  if (!db) return null;
  if (!settingsSchema.has(db)) {
    settingsSchema.set(db, db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, secret INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL, updated_by TEXT)`),
      db.prepare(`CREATE TABLE IF NOT EXISTS settings_history (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, at INTEGER NOT NULL,
        by TEXT, action TEXT NOT NULL, old TEXT, new TEXT)`),
    ]).catch((e) => { settingsSchema.delete(db); throw e; }));
  }
  await settingsSchema.get(db);
  return db;
}
const settingsCache = new WeakMap(); // db -> { at, rows }
const openedSecrets = new Map();
function panelOff(env) { return String(env.SETTINGS_PANEL || "").trim().toLowerCase() === "off"; }
function settingsLocked(env) { return new Set(String(env.SETTINGS_LOCK || "").split(",").map((x) => x.trim().toUpperCase()).filter(Boolean)); }
function panelAllowed(env, key) { return !CLOUDFLARE_ONLY.includes(key) && !!settingDef(key) && !settingsLocked(env).has(key); }
async function panelRows(env, fresh = false) {
  const db = await settingsDb(env);
  if (!db) return [];
  const c = settingsCache.get(db);
  if (!fresh && c && Date.now() - c.at < 30000) return c.rows;
  const rows = (await db.prepare("SELECT key, value, secret, updated_at, updated_by FROM settings").all()).results || [];
  settingsCache.set(db, { at: Date.now(), rows });
  return rows;
}
// The env every part of the Worker uses: Cloudflare's variables with the panel's values laid over them.
async function withSettings(env) {
  if (!env || panelOff(env) || !dbOf(env)) return env;
  try {
    const rows = await panelRows(env);
    if (!rows.length) return env;
    const out = { ...env };
    Object.defineProperty(out, "__base", { value: env, enumerable: false });
    const fromPanel = new Set();
    for (const r of rows) {
      if (r.key === "CATEGORY_GAS_LEAK_HAZMAT" && !r.secret) { out[r.key] = r.value; continue; } // split category, read by ownerSettings
      if (!panelAllowed(env, r.key)) continue;
      if (r.secret) {
        const { v } = await secretOf(env, r);
        if (v != null) { out[r.key] = v; fromPanel.add(r.key); }
      } else { out[r.key] = r.value; fromPanel.add(r.key); }
    }
    // PAIRS: a secret goes only to an address from the same place. A panel address that differs from Cloudflare's
    // never receives Cloudflare's secret: with no panel secret beside it, the secret is left unset (the call fails safe).
    for (const def of SETTINGS) {
      if (!def.pair || !fromPanel.has(def.key) || fromPanel.has(def.pair)) continue;
      if (String(out[def.key] || "") !== String(env[def.key] || "")) delete out[def.pair];
    }
    return out;
  } catch (e) {
    console.warn("settings: panel values not loaded, using Cloudflare's", String(e));
    return env;
  }
}

// --- Validation ---
function cleanSetting(env, def, raw) {
  let v = String(raw).replace(/\r/g, "").trim();
  if (v.length > 8000) throw new Error(`${def.key}: too long`);
  const bad = (why) => { throw new Error(`${def.label || def.key}: ${why}`); };
  switch (def.type) {
    case "int": {
      if (!/^-?\d+$/.test(v)) bad("a whole number");
      const n = Number(v);
      if ((def.min != null && n < def.min) || (def.max != null && n > def.max)) bad(`between ${def.min} and ${def.max}`);
      return String(n);
    }
    case "enum": if (!def.options.includes(v)) bad(`one of ${def.options.join(", ")}`); return v;
    case "url": {
      let u; try { u = new URL(v); } catch { bad("a full address starting with https://"); }
      if (u.protocol !== "https:" || u.username || u.password) bad("an https:// address without a user name or password");
      return v;
    }
    case "email": if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(v)) bad("an email address"); return v;
    case "regex": try { new RegExp(v, "i"); } catch (e) { bad(`not a valid pattern (${e.message})`); } if (v.length > 2000) bad("too long"); return v;
    case "pageid": if (!/^\d{5,25}$/.test(v)) bad("the Page's numeric ID"); return v;
    case "counties": {
      const items = v.split(";").map((x) => x.trim()).filter(Boolean);
      const unknown = items.filter((x) => !countyByLabel(x));
      if (unknown.length) bad(`not in the county list: ${unknown.slice(0, 3).join("; ")}`);
      return items.map((x) => countyByLabel(x).label).join("; ");
    }
    case "wxevents": {
      const out = [];
      for (const raw of v.split(/[;,\n]/).map((x) => x.trim()).filter(Boolean)) {
        const [name, m] = raw.split("=").map((x) => x.trim());
        if (!/^[A-Za-z0-9][A-Za-z0-9 ./'-]{2,60}$/.test(name)) bad(`"${name.slice(0, 40)}" is not an NWS alert name`);
        if (WX_NEVER.test(name)) bad(`${name}: never posted`);
        const mode = (m || "").toLowerCase();
        if (m && !WX_MODES.includes(mode)) bad(`${name}: off, draft or auto`);
        if (mode !== "off" && !out.some((x) => x.split("=")[0].toLowerCase() === name.toLowerCase())) out.push(mode ? `${name}=${mode}` : name);
      }
      return out.length ? out.join("; ") : "none"; // "none", not empty: empty would mean the default list
    }
    case "wxcounties": {
      const items = v.split(";").map((x) => x.trim()).filter(Boolean);
      for (const x of items) if (!/^[A-Z]{2}[CZ]\d{3}=[^=;]+$/.test(x)) bad(`"${x.slice(0, 40)}" is not CODE=Name`);
      return items.join(";");
    }
    case "secret": {
      if (/\s/.test(v)) bad("no spaces or line breaks");
      if (def.host) { let u; try { u = new URL(v); } catch { bad("a webhook address"); } if (u.protocol !== "https:" || !def.host.includes(u.hostname)) bad(`an https:// address on ${def.host.join(" or ")}`); }
      return v;
    }
    default:
      if (def.pattern && !new RegExp(def.pattern).test(v)) bad("not in the expected form");
      if (/[\u0000-\u0008\u000b-\u001f]/.test(v)) bad("control characters are not allowed");
      return v;
  }
}
// Saves a set of changes at once: { KEY: "value" } sets, { KEY: null } or "" clears the panel value.
async function saveSettings(env, merged, who, changes, maxKeys = 60) {
  const db = await settingsDb(env);
  if (!db) throw new Error("no D1 database bound");
  const keys = Object.keys(changes || {});
  if (!keys.length) throw new Error("nothing to save");
  if (keys.length > maxKeys) throw new Error("too many changes at once");
  const cur = new Map((await panelRows(env, true)).map((r) => [r.key, r]));
  const plan = [];
  for (const key of keys) {
    const def = settingDef(key);
    if (!def || CLOUDFLARE_ONLY.includes(key)) throw new Error(`${key} can't be set here${CLOUDFLARE_ONLY.includes(key) ? " (Cloudflare only)" : ""}`);
    if (settingsLocked(env).has(key)) throw new Error(`${key} is locked by SETTINGS_LOCK in Cloudflare`);
    const raw = changes[key];
    const clear = raw == null || String(raw).trim() === "";
    const value = clear ? null : cleanSetting(env, def, raw);
    plan.push({ key, def, value, old: cur.get(key) || null });
  }
  // An address that receives a secret changes only together with that secret.
  for (const p of plan) {
    if (!p.def.pair || p.value == null) continue;
    const effective = String(merged[p.key] || "");
    if (p.value === effective) continue;
    const s = plan.find((x) => x.key === p.def.pair);
    if (!s || s.value == null) throw new Error(`${p.def.label}: enter ${SETTING_BY_KEY.get(p.def.pair).label} again with the new address (it is sent to that address)`);
  }
  // Clearing a panel secret would hand Cloudflare's secret to the panel's address: refuse while the panel holds an
  // address that differs from Cloudflare's (clear the address too, or in the same save). withSettings enforces it again.
  const cfEnv = env.__base || env;
  for (const p of plan) {
    if (!p.def.pairOf || p.value != null || !p.old) continue;
    const a = plan.find((x) => x.key === p.def.pairOf);
    const addr = a ? a.value : (cur.get(p.def.pairOf) || {}).value;
    if (addr != null && String(addr) !== String(cfEnv[p.def.pairOf] || "")) {
      throw new Error(`${p.def.label}: clear ${SETTING_BY_KEY.get(p.def.pairOf).label} too (the Cloudflare secret is never sent to a panel address)`);
    }
  }
  for (const p of plan) {
    if (p.def.pairOf && p.value != null && !plan.some((x) => x.key === p.def.pairOf) && !(cur.get(p.def.pairOf) || merged[p.def.pairOf])) {
      throw new Error(`${p.def.label}: set ${SETTING_BY_KEY.get(p.def.pairOf).label} first, or in the same save`);
    }
  }
  const now = Date.now(), stmts = [];
  for (const p of plan) {
    const secret = p.def.type === "secret";
    if (p.value == null) {
      if (!p.old) continue;
      stmts.push(db.prepare("DELETE FROM settings WHERE key = ?1").bind(p.key));
      stmts.push(db.prepare("INSERT INTO settings_history (key, at, by, action, old, new) VALUES (?1, ?2, ?3, 'cleared', ?4, NULL)").bind(p.key, now, who, secret ? null : p.old.value));
      continue;
    }
    const stored = secret ? await sealSecret(env, p.key, p.value) : p.value;
    if (!secret && p.old && p.old.value === stored) continue;
    stmts.push(db.prepare(`INSERT INTO settings (key, value, secret, updated_at, updated_by) VALUES (?1, ?2, ?3, ?4, ?5)
      ON CONFLICT(key) DO UPDATE SET value = ?2, secret = ?3, updated_at = ?4, updated_by = ?5`).bind(p.key, stored, secret ? 1 : 0, now, who));
    stmts.push(db.prepare("INSERT INTO settings_history (key, at, by, action, old, new) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")
      .bind(p.key, now, who, secret ? "secret set" : "set", secret || !p.old ? null : p.old.value, secret ? null : stored));
  }
  if (stmts.length) await db.batch(stmts);
  settingsCache.delete(db);
  return { saved: plan.filter((p) => p.value != null).map((p) => p.key), cleared: plan.filter((p) => p.value == null).map((p) => p.key) };
}

// Copy Cloudflare's values into the panel: every setting the panel can hold that has a Cloudflare value and no panel
// value yet (or just `keys`). Runs inside the Worker, so secrets are encrypted here and never reach the browser.
// A value that fails its check is skipped and reported; the others are saved in one go.
function importable(base, panelKeys) {
  return Object.keys(base).filter((k) => typeof base[k] === "string" && base[k].trim() !== "" && panelAllowed(base, k) && !panelKeys.has(k)
    && (settingDef(k).type !== "secret" || settingsKeyOk(base)));
}
async function importSettings(base, merged, who, keys) {
  const have = new Set((await panelRows(base, true)).map((r) => r.key));
  let want = importable(base, have);
  if (Array.isArray(keys) && keys.length) want = want.filter((k) => keys.includes(k));
  const changes = {}, skipped = [];
  for (const k of want) {
    try { cleanSetting(base, settingDef(k), base[k]); changes[k] = base[k]; }
    catch (e) { skipped.push({ key: k, why: String(e.message || e) }); }
  }
  if (!Object.keys(changes).length) return { copied: [], skipped };
  const r = await saveSettings(base, merged, who, changes, 300);
  return { copied: r.saved, skipped };
}

// What the panel shows. base = Cloudflare's own env (no panel values), env = merged.
async function settingsView(base, env, canWrite) {
  const rows = panelOff(base) ? [] : await panelRows(base, true);
  const panel = new Map(rows.map((r) => [r.key, r]));
  const locked = settingsLocked(base);
  const health = await secretHealth(base);
  const pageKeys = rows.map((r) => r.key).filter((k) => !SETTING_BY_KEY.has(k) && settingDef(k));
  for (const k of Object.keys(base)) if ((k === "FB_PAGES" || PAGE_KEY_RE.test(k)) && settingDef(k) && !pageKeys.includes(k)) pageKeys.push(k);
  const item = (def) => {
    const p = panel.get(def.key);
    const secret = def.type === "secret";
    const cf = base[def.key] != null && String(base[def.key]) !== "" ? String(base[def.key]) : null;
    const source = p && !locked.has(def.key) ? "panel" : cf != null ? "cloudflare" : "default";
    const out = { key: def.key, group: def.group, type: def.type, label: def.label, help: def.help || "", def: def.def ?? null, options: def.options || null,
      min: def.min ?? null, max: def.max ?? null, advanced: !!def.advanced, pair: def.pair || null, source, locked: locked.has(def.key),
      updated: p ? localTime(p.updated_at) : null, updated_by: p ? p.updated_by : null, page: def.page || null, rules: !!def.rules, category: def.category || null, catalog: def.catalog || null };
    if (secret) { out.set = source !== "default"; out.cloudflare_set = cf != null; if (health.unreadable.includes(def.key)) out.unreadable = true; }
    else { out.value = source === "panel" ? p.value : cf; out.cloudflare = cf; }
    return out;
  };
  return {
    can_write: canWrite, panel_off: panelOff(base), encryption: settingsKeyOk(base), unreadable: health.unreadable, rotating: health.old.length,
    // Cloudflare values the panel could hold (copy them with settings/import), and Cloudflare values the panel already
    // replaces (safe to delete in Cloudflare; the panel value is used either way).
    importable: importable(base, new Set(rows.map((r) => r.key))),
    redundant: rows.map((r) => r.key).filter((k) => panelAllowed(base, k) && base[k] != null && String(base[k]) !== "").sort(),
    groups: SETTING_GROUPS, items: SETTINGS.map(item), pages: pageKeys.map((k) => item(settingDef(k))),
    page_list: fbPages(env).map((p) => ({ key: p.key, title: p.title, ready: pageReady(p), counties: p.counties.length })),
    cloudflare_only: CLOUDFLARE_ONLY.map((k) => ({ key: k, set: base[k] != null && String(base[k]) !== "" })),
    states: [...countyIndex().keys()], checks: settingsChecks(env),
  };
}
// Where a post for this county would go, and whether it may auto-post (the panel's check).
function settingsPreview(env, county) {
  const header = `🔥 Structure Fire · ${county} · Jan 1, 2026, 12:00 PM`;
  const hold = autoPostHold(env, header);
  return { county, pages: pagesFor(env, header).map((p) => p.title), auto_post: String(env.AUTO_POST || "off").toLowerCase() !== "on" ? "no (auto-posts are off)" : hold ? `no (${hold})` : "yes" };
}
async function settingsApi(route, request, url, body, base, env, auth) {
  const canWrite = auth.via === "access" || (auth.via === "token" && !(base.ACCESS_TEAM && base.ACCESS_AUD));
  if (route === "settings") return json(await settingsView(base, env, canWrite));
  if (route === "settings/counties") {
    const stc = String(url.searchParams.get("state") || "").toUpperCase();
    return json({ state: stc, counties: countyIndex().get(stc) || [] });
  }
  if (route === "settings/history") {
    const db = await settingsDb(base);
    const r = (await db.prepare("SELECT key, at, by, action, old, new FROM settings_history ORDER BY id DESC LIMIT 100").all()).results || [];
    return json({ history: r.map((x) => ({ ...x, at: localTime(x.at) })) });
  }
  if (route === "settings/preview") {
    const list = String(url.searchParams.get("counties") || "").split(";").map((x) => x.trim()).filter(Boolean).slice(0, 80);
    return json({ preview: list.map((c) => settingsPreview(env, c)) });
  }
  if (request.method !== "POST") return null;
  if (!canWrite) return json({ error: "Settings can only be changed when you are signed in through Cloudflare Access." }, 403);
  if (route === "settings/save") {
    try { return json({ ok: true, ...(await saveSettings(base, env, auth.who || "owner", body.changes)) }); }
    catch (e) { return json({ error: String(e.message || e) }, 400); }
  }
  if (route === "settings/import") {
    try { return json({ ok: true, ...(await importSettings(base, env, auth.who || "owner", body.keys)) }); }
    catch (e) { return json({ error: String(e.message || e) }, 400); }
  }
  if (route === "settings/test-tag" && request.method === "POST") {
    try { return json(await tagTest(env, String(body.page || ""))); }
    catch (e) { return json({ ok: false, error: String(e.message || e).slice(0, 200) }); }
  }
  if (route === "settings/test-page") {
    const pg = fbPage(env, String(body.page || "main"));
    if (!pageReady(pg)) return json({ ok: false, error: "This Page needs its ID and token first." });
    try { const me = await fbCall(env, pg.id, { fields: "name" }, "GET", pg); return json({ ok: true, name: me.name || pg.id }); }
    catch (e) { return json({ ok: false, error: String(e.message || e).slice(0, 200) }); }
  }
  return null;
}

// ---------------------------------------------------------------------------
// REVIEW PAGE (/review) and its API (/review/api/*). Protected by Cloudflare Access: set
// ACCESS_TEAM (the team name in <team>.cloudflareaccess.com) and ACCESS_AUD (the Access
// application's audience tag); optionally REVIEW_EMAILS (comma-separated) to allow only those.
// REVIEW_TOKEN is a fallback for testing: open /review?token=<REVIEW_TOKEN> once (sets a cookie).
// ---------------------------------------------------------------------------
let accessKeys = null, accessKeysAt = 0, accessKeysTeam = "";
function b64urlBytes(s) {
  const b = atob(String(s).replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}
// Returns the token's payload, or { _fail: "<reason>" } (reasons are safe to show: no secrets).
async function verifyAccessJwt(token, env) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return { _fail: "the sign-in token is malformed" };
  const header = safeParse(new TextDecoder().decode(b64urlBytes(parts[0])));
  const payload = safeParse(new TextDecoder().decode(b64urlBytes(parts[1])));
  if (!header || !payload || header.alg !== "RS256") return { _fail: "the sign-in token is not an Access token" };
  const team = String(env.ACCESS_TEAM).trim().replace(/^https?:\/\//, "").replace(/\.cloudflareaccess\.com.*$/, "");
  if (payload.iss !== `https://${team}.cloudflareaccess.com`) return { _fail: `ACCESS_TEAM does not match: the token comes from ${payload.iss}, so ACCESS_TEAM should be "${String(payload.iss).replace(/^https:\/\//, "").replace(/\.cloudflareaccess\.com$/, "")}"` };
  // Refetch the keys hourly, or for an unknown key id at most every 5 minutes (forged tokens can't force a fetch per request).
  if (!accessKeys || accessKeysTeam !== team || Date.now() - accessKeysAt > 3600000 || (!accessKeys.some((k) => k.kid === header.kid) && Date.now() - accessKeysAt > 300000)) {
    const r = await fetch(`https://${team}.cloudflareaccess.com/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) return { _fail: `could not load the Access keys for team "${team}" (HTTP ${r.status}); check ACCESS_TEAM` };
    accessKeys = ((await r.json()) || {}).keys || [];
    accessKeysAt = Date.now(); accessKeysTeam = team;
  }
  const jwk = accessKeys.find((k) => k.kid === header.kid);
  if (!jwk) return { _fail: `the token's signing key is not one of team "${team}"'s keys; check ACCESS_TEAM` };
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlBytes(parts[2]), new TextEncoder().encode(parts[0] + "." + parts[1]));
  if (!ok) return { _fail: "the token's signature did not verify" };
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  const want = String(env.ACCESS_AUD).trim();
  if (!aud.includes(want)) return { _fail: `ACCESS_AUD does not match this application (yours starts "${want.slice(0, 6)}", the token's starts "${String(aud[0] || "").slice(0, 6)}"; ${want.length} vs ${String(aud[0] || "").length} characters)` };
  if (!payload.exp || payload.exp * 1000 < Date.now()) return { _fail: "the sign-in has expired; reload to sign in again" };
  if (payload.nbf && payload.nbf * 1000 > Date.now() + 60000) return { _fail: "the sign-in token is not valid yet" };
  return payload;
}
function cookieOf(request, name) {
  const m = String(request.headers.get("Cookie") || "").match(new RegExp("(?:^|;\\s*)" + name + "=([^;]+)"));
  if (!m) return "";
  try { return decodeURIComponent(m[1]); } catch { return ""; }
}
async function reviewAuth(request, url, env) {
  let why = "";
  if (env.ACCESS_TEAM && env.ACCESS_AUD) {
    const jwt = request.headers.get("Cf-Access-Jwt-Assertion") || cookieOf(request, "CF_Authorization");
    const p = jwt ? await verifyAccessJwt(jwt, env).catch((e) => ({ _fail: `check failed: ${e && e.message ? e.message : e}` })) : { _fail: "no Access sign-in reached the Worker (open the page at the review address, not workers.dev, and make sure the Access application covers that hostname)" };
    if (p && !p._fail) {
      const allow = list(env.REVIEW_EMAILS || "");
      if (!allow.length || allow.includes(String(p.email || "").toLowerCase())) return { ok: true, who: p.email || "owner", via: "access" };
      why = `${p.email || "this email"} is not in REVIEW_EMAILS`;
    } else why = p._fail;
  } else why = "ACCESS_TEAM and ACCESS_AUD are not both set";
  const accessOn = !!(env.ACCESS_TEAM && env.ACCESS_AUD);
  if (env.REVIEW_TOKEN && (!accessOn || String(env.REVIEW_TOKEN_FALLBACK || "").toLowerCase() === "on")) {
    const onPage = !url.pathname.includes("/api/");
    const given = (onPage && url.searchParams.get("token")) || cookieOf(request, "scribe_review");
    if (given && (await secretMatches(given, env.REVIEW_TOKEN))) return { ok: true, who: "owner", via: "token", setCookie: onPage && !!url.searchParams.get("token") };
  }
  return { ok: false, why };
}

async function handleReview(request, url, env, ctx) {
  if (!reviewOn(env)) return text("The review page needs the D1 database binding (DB or WAKELOCK).", 404);
  const auth = await reviewAuth(request, url, env);
  if (!auth.ok) return text(`Not signed in. Open this page through Cloudflare Access.\nReason: ${auth.why || "unknown"}`, 403);
  const path = url.pathname.replace(/^\/review\/?/, "");
  if (!path.startsWith("api/")) {
    const headers = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer" };
    if (auth.setCookie) headers["Set-Cookie"] = `scribe_review=${encodeURIComponent(url.searchParams.get("token"))}; Path=/review; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict`;
    if (path === "setup") return await setupPage(request, url, env, headers);
    const pageName = String(env.PAGE_NAME || "TLR Scribe").replace(/[<>&"]/g, "");
    return new Response(REVIEW_HTML.replaceAll("__PAGE_NAME__", pageName), { headers });
  }
  // CSRF: the page's own requests send X-Scribe: 1, which another site can't add without a CORS preflight
  // (and we allow no CORS). Writes must also be JSON and come from this origin. Images load through <img>,
  // so the read-only image routes are the exception (the map image, a grabbed camera frame, a saved photo copy).
  const route = path.slice(4);
  const imgRoute = route.startsWith("image") || (request.method === "GET" && (route === "camgrab" || route === "fbphoto"));
  if (!imgRoute) {
    const site = request.headers.get("Sec-Fetch-Site"), origin = request.headers.get("Origin");
    const crossSite = (site && !["same-origin", "none"].includes(site)) || (origin && origin !== url.origin);
    const isJson = String(request.headers.get("Content-Type") || "").toLowerCase().startsWith("application/json");
    if (request.headers.get("X-Scribe") !== "1" || crossSite || (request.method === "POST" && !isJson)) return json({ error: "refused (cross-site request)" }, 403);
  }
  // READ-ONLY TOKEN: with Cloudflare Access set up, the REVIEW_TOKEN fallback can look but not change anything
  // (publish, save, discard, pull back, corrections, radios, settings): those need an Access sign-in.
  { const b = env.__base || env;
    const readOnly = auth.via === "token" && b.ACCESS_TEAM && b.ACCESS_AUD;
    // GET routes that change or fetch something (prayer scan start/stop, refreshes) count as writes too.
    const acts = url.searchParams.has("scan") || url.searchParams.has("refresh");
    if (readOnly && (request.method === "POST" || acts)) return json({ error: "Read only: sign in through Cloudflare Access to publish, edit or change anything." }, 403); }
  const db = await postsDb(env);
  const body = request.method === "POST" ? safeParse(await request.text()) || {} : {};
  const ok = (o) => json(o);
  try {
    if (route === "radios" || route.startsWith("radios/")) { const r = await radioReviewApi(route, request, url, body, env); if (r) return r; }
    if (route === "settings" || route.startsWith("settings/")) { const r = await settingsApi(route, request, url, body, env.__base || env, env, auth); if (r) return r; }
    if (route === "talkgroups-check" && request.method === "POST") return ok((await talkgroupCheck(env, true)) || { error: "Needs TLR_HOST, TLR_API_KEY and the SEEN binding." });
    if (route === "list") {
      const rows = await db.prepare(`SELECT * FROM posts WHERE state IN ('draft', 'scheduled', 'failed', 'publishing') OR (state = 'published' AND published_at > ?1) ORDER BY id DESC`).bind(Date.now() - 48 * 3600000).all();
      const all = (rows.results || []).map(postOut);
      const dest = await pagesOut(env, db, rows.results || []).catch(() => new Map());
      for (const p of all) if (dest.has(p.id)) p.pages = dest.get(p.id);
      if (prayersOn(env)) try {
        const pdb = await prayerDb(env);
        const pr = await pdb.prepare("SELECT fb_id, prayers, comments FROM prayers WHERE created_at > ?1").bind(Date.now() - 4 * 86400000).all();
        const byId = new Map((pr.results || []).map((x) => [x.fb_id, x]));
        const fbIds = new Map((rows.results || []).map((x) => [x.id, x.fb_id]));
        for (const p of all) { const x = byId.get(fbIds.get(p.id)); if (x) { p.prayers = x.prayers; p.comments = x.comments; } }
      } catch {}
      if (insightsOn(env)) try {
        const sdb = await statsDb(env);
        const sr = await sdb.prepare("SELECT post_id, reach, views, reactions FROM post_stats WHERE published_at > ?1 AND checked_at IS NOT NULL").bind(Date.now() - 4 * 86400000).all();
        const byPost = new Map((sr.results || []).map((x) => [x.post_id, x]));
        for (const p of all) { const x = byPost.get(p.id); if (x) { p.reach = x.reach; p.views = x.views; p.reactions = x.reactions; } }
      } catch {}
      return ok({
        draft: all.filter((p) => p.state === "draft" || p.state === "failed" || p.state === "publishing"),
        scheduled: all.filter((p) => p.state === "scheduled"),
        published: all.filter((p) => p.state === "published"),
        facebook: publisherReady(env) ? "connected" : "not connected",
        images: imagesAttached(env) ? "on" : "none",
        publisher: publisherName(env),
        prayers: prayersOn(env),
        stats: insightsOn(env),
        ...(await weatherOut(env)),
      });
    }
    if (route.startsWith("post")) {
      const id = Number(url.searchParams.get("id"));
      const r = await db.prepare("SELECT * FROM posts WHERE id = ?1").bind(id).first();
      if (!r) return json({ error: "not found" }, 404);
      const v = await db.prepare("SELECT version, at, by, note FROM post_versions WHERE post_id = ?1 ORDER BY version DESC LIMIT 25").bind(id).all();
      const inc = r.incident_id ? await db.prepare("SELECT title, track FROM incidents WHERE id = ?1").bind(r.incident_id).first() : null;
      const dest = await pagesOut(env, db, [r]).catch(() => new Map());
      return ok({ ...postOut(r), pages: dest.get(r.id) || null, other_pages: (await otherPages(env, db, r).catch(() => [])).map((x) => ({ key: x.key, title: x.title })),
        share_from: ((await shareSource(env, db, r).catch(() => null)) || { pg: {} }).pg.title || null, share_to: fbPages(env)[0].title, share: await shareOf(db, r.id).then((x) => x && { url: x.fb_url, error: x.error, posted: !!x.fb_id }).catch(() => null), versions: (v.results || []).map((x) => ({ ...x, at: localTime(x.at) })), track: inc ? inc.track : null, images: imagesAttached(env) ? "on" : "none", cameras: camerasOn(env),
        grabs: (await camGrabs(env, r.id)).map((g) => ({ k: g.k, at: localTime(g.at), auto: !!g.auto })),
        photo_copy: !!(r.fb_id && env.SEEN && (await env.SEEN.get(`fbphotocopy:${r.fb_id}`))) });
    }
    if (route === "save" && request.method === "POST") {
      const cur = await db.prepare("SELECT * FROM posts WHERE id = ?1").bind(Number(body.id)).first();
      if (!cur) return json({ error: "not found" }, 404);
      if (Number(body.version) !== cur.version) return json({ error: "This post changed since you opened it (the bot added something). Go back and open it again." }, 409);
      const textNew = String(body.text || "").trim();
      if (!textNew) return json({ error: "The post text is empty." }, 400);
      if (!["draft", "scheduled", "failed", "published"].includes(cur.state)) return json({ error: `This post is ${cur.state}; it can't be edited here.` }, 409);
      let row, swapNote = null;
      if (cur.state === "published") {
        // Text goes to Facebook. A redrawn image is swapped on Facebook where the post allows it (made with an
        // attached photo); otherwise it is saved here and the review page offers it as a download.
        row = cur;
        if (textNew !== cur.text) row = await updateLivePost(env, cur, "owner", textNew, "edited on the review page");
        if (body.image_set) {
          const { img } = await locateImage(env, cleanImage(body.image), textNew);
          const val = img ? JSON.stringify(img) : null;
          if (val !== row.image) {
            row = await changePost(env, cur.id, "owner", row.version, { image: val }, "image redrawn");
            swapNote = await swapLivePhoto(env, row);
          }
        }
      } else {
        const fields = { text: textNew };
        if (body.image_set) { const { img } = await locateImage(env, cleanImage(body.image), textNew); fields.image = img ? JSON.stringify(img) : null; }
        row = await changePost(env, cur.id, "owner", body.version, fields, "edited on the review page");
      }
      return ok({ id: row.id, version: row.version, ...(swapNote ? { image: swapNote } : {}) });
    }
    if (route === "publish" && request.method === "POST") {
      let cur = await db.prepare("SELECT * FROM posts WHERE id = ?1").bind(Number(body.id)).first();
      if (!cur) return json({ error: "not found" }, 404);
      if (Number(body.version) !== cur.version) return json({ error: "This post changed since you opened it (the bot added something). Go back and open it again before publishing." }, 409);
      const textNew = String(body.text || "").trim();
      if (textNew && textNew !== cur.text) cur = await changePost(env, cur.id, "owner", cur.version, { text: textNew }, "edited before publishing");
      const row = await publishPost(env, cur.id, "owner", cur.version);
      return ok({ id: row.id, state: row.state, fb_url: row.fb_url });
    }
    if (route === "topage" && request.method === "POST") {
      const cur = await db.prepare("SELECT * FROM posts WHERE id = ?1").bind(Number(body.id)).first();
      if (!cur) return json({ error: "not found" }, 404);
      if (cur.state !== "published") return json({ error: "Only a live post can be put on another Page." }, 400);
      if (Number(body.version) !== cur.version) return json({ error: "This post changed since you opened it (the bot added something). Go back and open it again." }, 409);
      try { return ok({ id: cur.id, page: await postToPage(env, db, cur, String(body.page || "")) }); }
      catch (e) { return json({ error: String(e.message || e) }, 409); }
    }
    if (route === "shareremove" && request.method === "POST") {
      try { return ok({ id: Number(body.id), page: await shareRemove(env, db, Number(body.id)) }); }
      catch (e) { return json({ error: String(e.message || e) }, 409); }
    }
    if (route === "sharemain" && request.method === "POST") {
      const cur = await db.prepare("SELECT * FROM posts WHERE id = ?1").bind(Number(body.id)).first();
      if (!cur) return json({ error: "not found" }, 404);
      if (Number(body.version) !== cur.version) return json({ error: "This post changed since you opened it (the bot added something). Go back and open it again." }, 409);
      try { return ok({ id: cur.id, page: await shareToMain(env, db, cur) }); }
      catch (e) { return json({ error: String(e.message || e) }, 409); }
    }
    if (route === "discard" && request.method === "POST") {
      const r = await db.prepare("UPDATE posts SET state = 'discarded', updated_at = ?1, version = version + 1, last_by = 'owner' WHERE id = ?2 AND state IN ('draft', 'scheduled', 'failed') RETURNING id, version, text").bind(Date.now(), Number(body.id)).first();
      if (!r) return json({ error: "Only drafts and auto-posts can be discarded." }, 400);
      await savePostVersion(db, r.id, r.version, "owner", r.text, "discarded");
      return ok({ id: r.id });
    }
    if (route === "pullback" && request.method === "POST") {
      const r = await db.prepare("UPDATE posts SET state = 'draft', auto_post_at = NULL, updated_at = ?1, version = version + 1, last_by = 'owner' WHERE id = ?2 AND state = 'scheduled' RETURNING id, version, text").bind(Date.now(), Number(body.id)).first();
      if (!r) return json({ error: "It is no longer scheduled (it may have just published)." }, 400);
      await savePostVersion(db, r.id, r.version, "owner", r.text, "held as draft by owner");
      return ok({ id: r.id });
    }
    if (route === "geocode") {
      // Address lookup for the fix screen: every source's coordinates, marked in or out of the county.
      if (!env.IMAGE_BASE || !env.IMAGE_KEY) return json({ error: "map images are not set up (IMAGE_BASE, IMAGE_KEY)" }, 400);
      const q = String(url.searchParams.get("q") || "").slice(0, 200), l3 = String(url.searchParams.get("l3") || "").slice(0, 120);
      if (!q.trim()) return json({ error: "type an address first" }, 400);
      const u = new URL(String(env.IMAGE_BASE));
      u.pathname = u.pathname.replace(/[^/]*$/, "lookup");
      u.search = "";
      u.searchParams.set("q", q);
      if (l3) u.searchParams.set("l3", l3);
      u.searchParams.set("sig", await imageSig(env.IMAGE_KEY, u.searchParams));
      const r = await imageFetch(env, u, 20000);
      const data = safeParse(await r.text());
      if (!r.ok || !data) return json({ error: "lookup failed (is the image Worker updated?)" }, 502);
      return ok(data);
    }
    if (route.startsWith("image")) {
      const img = cleanImage(Object.fromEntries(url.searchParams));
      const r = await renderImage(env, img);
      if (!r) return json({ error: "no image (IMAGE_KEY not set or no parameters)" }, 400);
      // A camera picture is live: the browser keeps it 5 minutes, not an hour (a map is the same every time).
      return new Response(r.body, { status: r.status, headers: { "Content-Type": r.headers.get("Content-Type") || "image/png", "Cache-Control": `private, max-age=${img && img.cam && img.cam !== "off" && !img.camf ? 300 : 3600}` } });
    }
    // CAMERA FRAME PICKER: a grabbed frame as the camera sent it, and the saved copy of a live post's first photo.
    if (route === "camgrab") {
      const frame = await grabFrame(env, url.searchParams.get("k"));
      if (!frame) return json({ error: "that frame is gone" }, 404);
      return new Response(frame, { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=86400" } });
    }
    // What Facebook shows on a live post now: its photos, as Facebook serves them (first Page the post is on).
    if (route === "fbphotos") {
      const r = await db.prepare("SELECT * FROM posts WHERE id = ?1").bind(Number(url.searchParams.get("id"))).first();
      if (!r || r.state !== "published" || !r.fb_id || usePubler(env)) return ok({ photos: [] });
      const rec = await db.prepare("SELECT media_id FROM fb_photo_posts WHERE fb_id = ?1").bind(r.fb_id).first();
      const pg = await primaryPage(env, r);
      let ids = rec && rec.media_id ? String(rec.media_id).split(",").filter(Boolean) : [];
      if (!ids.length) ids = (await fbShownPhotos(env, r.fb_id, pg)) || [];
      const photos = [];
      for (const id of ids.slice(0, 4)) {
        try {
          const info = await fbCall(env, id, { fields: "images" }, "GET", pg);
          const imgs = (info.images || []).slice().sort((a, b) => (a.width || 0) - (b.width || 0));
          const pick = imgs.find((x) => (x.width || 0) >= 720) || imgs[imgs.length - 1];
          if (pick && /^https:\/\//.test(String(pick.source || ""))) photos.push(pick.source);
        } catch (e) { return ok({ photos, error: String(e.message || e).slice(0, 120) }); }
      }
      return ok({ photos });
    }
    if (route === "fbphoto") {
      const r = await db.prepare("SELECT fb_id FROM posts WHERE id = ?1").bind(Number(url.searchParams.get("id"))).first();
      const key = r && r.fb_id && env.SEEN ? await env.SEEN.get(`fbphotocopy:${r.fb_id}`) : null;
      const pic = key ? await env.SEEN.get(key, "arrayBuffer") : null;
      if (!pic) return json({ error: "no saved copy of this post's photo" }, 404);
      return new Response(pic, { headers: { "Content-Type": "image/jpeg", "Content-Disposition": `attachment; filename="post-${Number(url.searchParams.get("id"))}-photo.jpg"`, "Cache-Control": "private, max-age=3600" } });
    }
    // grab: save the camera's picture now (a draft then uses it; a live post only lists it).
    // pick: use a grabbed frame (a live post's photo is swapped on Facebook). live: the camera's picture at draw
    // time again (drafts only; it also takes up an OFFERED landmark camera, from now). map: the map, no camera. add: a live post keeps its photo and gets a grabbed frame
    // (k) or the map (no k) as another photo.
    if (route === "camera" && request.method === "POST") {
      const cur = await db.prepare("SELECT * FROM posts WHERE id = ?1").bind(Number(body.id)).first();
      if (!cur) return json({ error: "not found" }, 404);
      if (Number(body.version) !== cur.version) return json({ error: "This post changed since you opened it. Go back and open it again." }, 409);
      const img = safeParse(cur.image || "null");
      if (!img || !/^https:\/\//.test(String(img.cam || ""))) return json({ error: "This post has no traffic camera picture." }, 400);
      if (!camerasOn(env)) return json({ error: "Traffic camera pictures are off (CAMERA_IMAGES)." }, 400);
      const live = cur.state === "published", act = String(body.action || "");
      if (!live && !["draft", "scheduled", "failed"].includes(cur.state)) return json({ error: `This post is ${cur.state}.` }, 409);
      const grabs = await camGrabs(env, cur.id);
      const known = (k) => grabs.some((g) => g.k === k);
      let next = null, note = null, grabbed = null;
      try {
        if (act === "grab") {
          grabbed = await grabCamera(env, cur.id, img);
          if (!live) { next = { ...img, camf: grabbed }; delete next.camo; }
        } else if (act === "pick") {
          if (!known(body.k) || !(await grabFrame(env, body.k))) return json({ error: "That frame is gone. Grab a new one." }, 404);
          next = { ...img, camf: String(body.k) }; delete next.camo;
        } else if (act === "live") {
          if (live) return json({ error: "A live post keeps a fixed photo: pick a frame instead." }, 400);
          next = { ...img, ...(img.camo ? { camt: String(Math.floor(Date.now() / 60000)) } : {}) }; delete next.camf; delete next.camo;
        } else if (act === "map") {
          next = { ...img, cam: "off" }; delete next.camf;
        } else if (act === "add") {
          if (!live) return json({ error: "Only a live post can get a second photo." }, 400);
          let add;
          if (body.k) {
            if (!known(body.k) || !(await grabFrame(env, body.k))) return json({ error: "That frame is gone. Grab a new one." }, 404);
            add = { ...img, camf: String(body.k) };
          } else { add = { ...img, cam: "off" }; delete add.camf; }
          note = await addLivePhoto(env, cur, add);
          return ok({ id: cur.id, version: cur.version, image: note });
        } else return json({ error: "unknown action" }, 400);
      } catch (e) { return json({ error: String(e.message || e).slice(0, 200) }, 502); }
      let row = cur;
      if (next) {
        row = await changePost(env, cur.id, "owner", cur.version, { image: JSON.stringify(next) }, act === "map" ? "camera off: the map" : act === "live" ? "live camera picture" : "camera frame picked");
        if (live) note = await swapLivePhoto(env, row);
      }
      return ok({ id: row.id, version: row.version, ...(grabbed ? { grabbed } : {}), ...(note ? { image: note } : {}) });
    }
    if (route === "corrections" && request.method === "GET") {
      const r = await db.prepare("SELECT id, created_at, heard, means, scope, note FROM corrections WHERE active = 1 ORDER BY id DESC").all();
      return ok({ corrections: (r.results || []).map((c) => ({ ...c, created: new Date(c.created_at).toLocaleDateString("en-US", { timeZone: ZONE, month: "short", day: "numeric" }) })) });
    }
    if (route === "corrections" && request.method === "POST") {
      const heard = String(body.heard || "").trim().slice(0, 120), means = String(body.means || "").trim().slice(0, 200);
      if (!heard || !means) return json({ error: "Fill in both 'heard as' and 'means'." }, 400);
      const r = await db.prepare("INSERT INTO corrections (created_at, heard, means, scope, note) VALUES (?1, ?2, ?3, ?4, ?5) RETURNING id").bind(Date.now(), heard, means, String(body.scope || "").slice(0, 120) || null, String(body.note || "").slice(0, 300) || null).first();
      return ok({ id: r.id });
    }
    if (route === "corrections/delete" && request.method === "POST") {
      await db.prepare("UPDATE corrections SET active = 0 WHERE id = ?1").bind(Number(body.id)).run();
      return ok({ ok: true });
    }
    if (route === "prayers") {
      if (!prayersOn(env)) return json({ error: "the prayer tracker is off (PRAYERS=on turns it on)" }, 404);
      if (url.searchParams.get("scan") === "start") await env.SEEN.put("prayer:bf", JSON.stringify({ started: Date.now(), posts: 0 }));
      if (url.searchParams.get("scan") === "stop") { const b = safeParse((await env.SEEN.get("prayer:bf")) || "null"); if (b) { b.done = true; await env.SEEN.put("prayer:bf", JSON.stringify(b)); } }
      if (url.searchParams.get("refresh")) await prayerCheck(env, true).catch((e) => console.warn("prayer refresh", String(e)));
      const st = await prayerStats(env);
      const last = Number((await env.SEEN.get("prayer:last")) || 0);
      const bf = safeParse((await env.SEEN.get("prayer:bf")) || "null");
      const scan = bf ? { running: !bf.done, posts: bf.posts || 0, oldest: bf.oldest ? new Date(bf.oldest).toLocaleDateString("en-US", { timeZone: ZONE, month: "short", day: "numeric", year: "numeric" }) : null } : null;
      return ok({ scan, today: st.today, week: st.week, all: st.all, last: last ? localTime(last) : null,
        top: st.top.map((x) => ({ ...x, when: localTime(x.created_at) })), types: st.types });
    }
    if (route === "stats") {
      if (url.searchParams.get("refresh")) await insightsCheck(env, true);
      return ok(await postStats(env, { days: url.searchParams.get("days"), group_by: url.searchParams.get("by") || "variant", limit: 100 }));
    }
    if (route === "runlogs") {
      const r = await db.prepare("SELECT created_at, run, text FROM runlogs ORDER BY id DESC LIMIT 20").all();
      return ok({ runlogs: r.results || [] });
    }
    return json({ error: "unknown route" }, 404);
  } catch (e) {
    return json({ error: String(e && e.message ? e.message : e) }, 500);
  }
}

const REVIEW_HTML = "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\">\n<meta name=\"theme-color\" content=\"#0f1115\">\n<meta name=\"apple-mobile-web-app-capable\" content=\"yes\">\n<title>__PAGE_NAME__ · Review</title>\n<style>\n:root{--bg:#0f1115;--card:#181b22;--card2:#14171d;--line:#2a2f38;--line2:#22262e;--text:#e8eaed;--muted:#9aa1ab;--blue:#2f6fed;--red:#ff8a85;--fire:#ff6b66;--crash:#f5a623;--green:#8fd19e}\n*{box-sizing:border-box}\nbody{margin:0;background:var(--bg);color:var(--text);font:15px/1.45 system-ui,-apple-system,\"Segoe UI\",Inter,sans-serif;-webkit-text-size-adjust:100%}\nbutton,input,select,textarea{font:inherit;color:inherit}\na{color:inherit}\n.wrap{max-width:var(--w,640px);margin:0 auto;min-height:100vh;display:flex;flex-direction:column}\n.wrap.wide{max-width:max(1280px,var(--w,640px))}\n/* PAGE WIDTH (desktop): the header button cycles Narrow (phone layout) / Wide / Full, saved in this browser.\n   Phones never see it: on a narrow screen the page is full width anyway. Wide and Full lay list cards out in columns. */\n#wbtn{display:none}\n@media (min-width:760px){#wbtn{display:flex}}\n@media (min-width:900px){.wrap.cols main.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(440px,1fr));align-content:start}main.cards>:not(.card){grid-column:1/-1}}\nheader{position:sticky;top:0;z-index:5;background:var(--bg);padding:14px 16px 10px;border-bottom:1px solid var(--line2);display:flex;align-items:center;gap:10px}\nheader h1{margin:0;font-size:22px;font-weight:700;flex:1}\nheader .sub{font-size:12px;color:var(--muted);letter-spacing:.06em;text-transform:uppercase}\n.iconbtn{width:44px;height:44px;border-radius:22px;border:1px solid var(--line);background:var(--card);display:flex;align-items:center;justify-content:center;cursor:pointer;flex-shrink:0}\n.tabs{display:flex;gap:8px;padding:10px 16px;overflow-x:auto}\n.tab{height:36px;padding:0 14px;border-radius:18px;border:1px solid var(--line);background:transparent;color:#c9ced6;white-space:nowrap;cursor:pointer}\n.tab.on{background:var(--text);color:var(--bg);border-color:var(--text);font-weight:600}\nmain{flex:1;padding:6px 16px 24px;display:flex;flex-direction:column;gap:12px}\n.card{display:flex;gap:12px;padding:12px;border-radius:14px;background:var(--card);border:1px solid var(--line);text-decoration:none;cursor:pointer}\n.card.new{border-color:var(--crash)}\n.thumb{width:72px;height:72px;border-radius:10px;object-fit:cover;flex-shrink:0;background:var(--card2)}\n.meta{display:flex;flex-direction:column;gap:3px;min-width:0}\n.kicker{font-size:12px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}\n.title{font-size:16px;font-weight:600;line-height:1.25}\n.small{font-size:13px;color:var(--muted)}\n.empty{padding:40px 10px;text-align:center;color:var(--muted)}\n.btn{height:48px;border-radius:12px;border:1px solid var(--line);background:var(--card);font-weight:600;cursor:pointer;padding:0 14px}\n.btn.primary{background:var(--blue);border-color:var(--blue);color:#fff;height:52px;font-size:17px}\n.btn.danger{color:var(--red);border-color:#3a2424}\n.btn:disabled{opacity:.5}\n.row{display:flex;gap:10px}\n.row>*{flex:1}\ntextarea{width:100%;min-height:300px;padding:12px;border-radius:12px;border:1px solid var(--line);background:var(--card);line-height:1.45;resize:vertical}\ninput,select{width:100%;height:48px;padding:0 12px;border-radius:12px;border:1px solid var(--line);background:var(--card)}\ntextarea:focus,input:focus,select:focus{outline:2px solid #4c8dff;outline-offset:-2px}\nlabel{font-size:14px;font-weight:500;display:flex;flex-direction:column;gap:6px}\nh2{margin:6px 0 0;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}\n.grabs{display:flex;gap:8px;overflow-x:auto;padding-bottom:4px}\n.grab{flex-shrink:0;display:flex;flex-direction:column;gap:2px;padding:3px;border-radius:10px;border:2px solid var(--line);background:var(--card);cursor:pointer;font-size:12px;color:var(--muted)}\n.grab img{width:128px;height:72px;object-fit:cover;border-radius:7px;display:block}\n.grab.on{border-color:var(--blue);color:var(--text)}\n.chip{display:inline-flex;align-items:center;height:26px;padding:0 10px;border-radius:13px;background:var(--card);border:1px solid var(--line);font-size:12px;color:#c9ced6;margin:0 6px 6px 0}\n.media{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:8px;justify-items:center;align-items:start}\n.media>a{display:block;width:100%;max-width:720px}\n.media .mapimg{max-height:80vh;object-fit:contain}\n.mapimg{width:100%;max-width:720px;margin:0 auto;border-radius:12px;display:block;background:var(--card2);min-height:120px}\n.seg{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:4px;padding:4px;border-radius:12px;background:var(--card);border:1px solid var(--line)}\n.seg button{height:40px;border-radius:9px;border:none;background:transparent;color:#c9ced6;font-weight:600;cursor:pointer}\n.seg button.on{background:var(--blue);color:#fff}\n.box{padding:14px;border-radius:12px;background:var(--card2);border:1px solid var(--line2);display:flex;flex-direction:column;gap:10px}\n.rtable{overflow-x:auto;border:1px solid var(--line);border-radius:12px;background:var(--card)}\n.rtable table{border-collapse:collapse;width:100%;font-size:14px}\n.rtable th,.rtable td{padding:8px 10px;border-bottom:1px solid var(--line2);text-align:left;vertical-align:top;white-space:nowrap}\n.rtable th{position:sticky;top:0;background:var(--card2);cursor:pointer;user-select:none;font-weight:600}\n.rtable tr:last-child td{border-bottom:0}\n.rbtn{height:32px;padding:0 10px;margin-right:4px;border-radius:8px;border:1px solid var(--line);background:var(--card);font-weight:600;cursor:pointer}\n.rbtn.danger{color:var(--red);border-color:#3a2424}\n.rbtn.rid{font-weight:700;margin:0}\n.toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#232833;border:1px solid var(--line);padding:12px 16px;border-radius:12px;max-width:90vw;z-index:20;display:none}\ndetails.sxg{border-top:1px solid var(--line2);padding-top:10px}\ndetails.sxg>summary{cursor:pointer;list-style:none;padding:4px 0}\ndetails.sxg>summary::before{content:\"▸ \";color:var(--muted)}\ndetails.sxg[open]>summary::before{content:\"▾ \"}\n.sxov{position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:30;display:flex;align-items:flex-end;justify-content:center}\n.sxdlg{background:var(--bg);border:1px solid var(--line);border-radius:16px 16px 0 0;padding:16px;width:100%;max-width:640px;max-height:88vh;display:flex;flex-direction:column;gap:10px}\n.sxlist{overflow-y:auto;flex:1;min-height:200px;border:1px solid var(--line2);border-radius:12px;padding:6px}\n.sxck{flex-direction:row;align-items:center;gap:10px;padding:8px;font-weight:400}\n.sxck input{width:20px;height:20px}\n.log{white-space:pre-wrap;font-size:13px;padding:12px;border-radius:12px;background:var(--card);border:1px solid var(--line)}\n.ver{font-size:13px;color:var(--muted);border-top:1px solid var(--line2);padding-top:8px}\n</style>\n</head>\n<body>\n<div class=\"wrap\">\n  <header>\n    <button class=\"iconbtn\" id=\"back\" aria-label=\"Back\" style=\"display:none\" onclick=\"goBack()\"><svg width=\"22\" height=\"22\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" aria-hidden=\"true\"><path d=\"M15 18l-6-6 6-6\"/></svg></button>\n    <div style=\"flex:1\"><div class=\"sub\">__PAGE_NAME__</div><h1 id=\"htitle\">Drafts</h1></div>\n    <button class=\"iconbtn\" id=\"wbtn\" aria-label=\"Page width\" title=\"Page width\" onclick=\"cycleWidth()\"><svg width=\"20\" height=\"20\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" aria-hidden=\"true\"><path d=\"M3 12h18\"/><path d=\"M7 8l-4 4 4 4\"/><path d=\"M17 8l4 4-4 4\"/></svg></button>\n    <button class=\"iconbtn\" aria-label=\"Refresh\" onclick=\"route()\"><svg width=\"20\" height=\"20\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" aria-hidden=\"true\"><path d=\"M21 12a9 9 0 1 1-3-6.7\"/><path d=\"M21 3v6h-6\"/></svg></button>\n  </header>\n  <div class=\"tabs\" id=\"tabs\"></div>\n  <main id=\"main\"><div class=\"empty\">Loading…</div></main>\n</div>\n<div class=\"toast\" id=\"toast\" role=\"status\"></div>\n<script>\n// The sign-in token (?token=) is saved as a cookie by now: drop it from the address bar and history.\nif (new URLSearchParams(location.search).has(\"token\")) { const u = new URL(location.href); u.searchParams.delete(\"token\"); history.replaceState(null, \"\", u.pathname + u.search + u.hash); }\nconst API = location.pathname.replace(/\\/+$/, \"\") + \"/api/\";\nconst $ = (s) => document.querySelector(s);\nconst esc = (x) => String(x == null ? \"\" : x).replace(/[&<>\"']/g, (c) => ({ \"&\": \"&amp;\", \"<\": \"&lt;\", \">\": \"&gt;\", '\"': \"&quot;\", \"'\": \"&#39;\" }[c]));\nlet state = { tab: \"draft\", list: null, post: null };\nconst WIDTHS = { narrow: [\"640px\", \"Narrow\"], wide: [\"1100px\", \"Wide\"], full: [\"100%\", \"Full width\"] };\nfunction setWidth(w, say) {\n  if (!WIDTHS[w]) w = \"narrow\";\n  document.documentElement.style.setProperty(\"--w\", WIDTHS[w][0]);\n  document.querySelector(\".wrap\").classList.toggle(\"cols\", w !== \"narrow\");\n  try { localStorage.setItem(\"scribeWidth\", w); } catch (e) {}\n  if (say) toast(\"Page width: \" + WIDTHS[w][1], 1500);\n}\nfunction cycleWidth() { const k = Object.keys(WIDTHS); let cur = \"narrow\"; try { cur = localStorage.getItem(\"scribeWidth\") || \"narrow\"; } catch (e) {} setWidth(k[(k.indexOf(cur) + 1) % k.length], true); }\nfunction toast(msg, ms) { const t = $(\"#toast\"); t.textContent = msg; t.style.display = \"block\"; clearTimeout(t._h); t._h = setTimeout(() => (t.style.display = \"none\"), ms || 3500); }\nasync function api(path, body) {\n  const r = await fetch(API + path, body ? { method: \"POST\", headers: { \"Content-Type\": \"application/json\", \"X-Scribe\": \"1\" }, body: JSON.stringify(body) } : { headers: { \"X-Scribe\": \"1\" } });\n  const j = await r.json().catch(() => ({ error: \"bad response\" }));\n  if (!r.ok || j.error) throw new Error(j.error || (\"HTTP \" + r.status));\n  return j;\n}\nconst HEAD_DATE = /^[A-Z][a-z]{2} \\d{1,2}, \\d{4}, \\d{1,2}:\\d{2} [AP]M$/;\n// Header: one line \"type · location · place · date\" (current) or two lines \"type · place\" + \"location · date\" (older posts).\nfunction parseHead(text) {\n  const lines = String(text).split(\"\\n\");\n  const p0 = (lines[0] || \"\").split(\" · \");\n  if (p0.length >= 3 && HEAD_DATE.test(p0[p0.length - 1].trim())) {\n    return { one: true, n: 1, label: p0[0], loc: p0.slice(1, -2).join(\" · \"), place: p0[p0.length - 2], date: p0[p0.length - 1] };\n  }\n  const [loc, ...rest] = (lines[1] || \"\").split(\" · \");\n  return { one: false, n: 2, label: p0[0], place: p0.slice(1).join(\" · \"), loc: loc || \"\", date: rest.join(\" · \") };\n}\nfunction buildHead(h) {\n  if (h.one) return [[h.label, h.loc, h.place, h.date].map((x) => (x || \"\").trim()).filter(Boolean).join(\" · \")];\n  return [[h.label, h.place].map((x) => (x || \"\").trim()).filter(Boolean).join(\" · \"), [h.loc, h.date].map((x) => (x || \"\").trim()).filter(Boolean).join(\" · \")];\n}\nconst pubName = () => (state.list && state.list.publisher) || \"Facebook\";\nconst noImages = () => !!((state.list && state.list.images === \"none\") || (state.post && state.post.images === \"none\")); // IMAGE_MAP=none: posts go out text only\nfunction imgSrc(image) { if (!image) return \"\"; const q = new URLSearchParams(image); return API + \"image?\" + q.toString(); }\nconst TABS = [[\"draft\", \"Drafts\"], [\"scheduled\", \"Auto-posts\"], [\"published\", \"Live\"], [\"prayers\", \"🙏\"], [\"stats\", \"📊\"], [\"fixes\", \"Fixes\"], [\"radios\", \"Radios\"], [\"logs\", \"Run logs\"], [\"settings\", \"⚙️ Settings\"]];\nfunction setHeader(title, showBack, showTabs) {\n  document.querySelector(\".wrap\").classList.toggle(\"wide\", title === \"Radios\");\n  $(\"#main\").classList.remove(\"cards\");\n  $(\"#htitle\").textContent = title; $(\"#back\").style.display = showBack ? \"flex\" : \"none\";\n  $(\"#tabs\").style.display = showTabs ? \"flex\" : \"none\";\n  $(\"#tabs\").innerHTML = TABS.filter(([k]) => (k !== \"prayers\" || (state.list && state.list.prayers)) && (k !== \"stats\" || (state.list && state.list.stats))).map(([k, v]) => {\n    const n = state.list && state.list[k] ? \" · \" + state.list[k].length : \"\";\n    return `<button class=\"tab ${state.tab === k ? \"on\" : \"\"}\" onclick=\"state.tab='${k}';location.hash='';route()\">${v}${[\"fixes\", \"logs\", \"prayers\", \"radios\", \"stats\", \"settings\"].includes(k) ? \"\" : n}</button>`;\n  }).join(\"\");\n}\nasync function route() {\n  const m = location.hash.match(/^#post-(\\d+)(\\/fix)?$/);\n  try {\n    if (m) return m[2] ? await showFix(Number(m[1])) : await showPost(Number(m[1]));\n    if (state.tab === \"logs\") return await showLogs();\n    if (state.tab === \"prayers\") return await showPrayers();\n    if (state.tab === \"stats\") return await showStats();\n    if (state.tab === \"fixes\") return await showFixes();\n    if (state.tab === \"radios\") return await showRadios();\n    if (state.tab === \"settings\") return await showSettings();\n    await showList();\n  } catch (e) { $(\"#main\").innerHTML = `<div class=\"empty\">${esc(e.message)}</div>`; }\n}\nwindow.addEventListener(\"hashchange\", () => { state.busy = false; route(); });\n// AUTO-REFRESH: every 20 s while the page is visible, and right away when you come back to it.\n// Lists redraw only when something changed. An open post redraws when the bot or Facebook changed it,\n// unless you are editing it: then a banner offers the newer version instead of wiping your edits.\n// The fix screen is never refreshed underneath you.\nasync function autoRefresh() {\n  if (document.hidden || state.busy) return;\n  const m = location.hash.match(/^#post-(\\d+)(\\/fix)?$/);\n  try {\n    if (m) { if (!m[2]) await showPost(Number(m[1]), true); }\n    else if (state.tab === \"logs\") await showLogs(true);\n    else if (state.tab === \"prayers\") await showPrayers(true);\n    else if (state.tab === \"stats\") await showStats(true);\n    else if (![\"fixes\", \"radios\", \"settings\"].includes(state.tab)) await showList(true);\n  } catch (e) {}\n}\ntry { setWidth(localStorage.getItem(\"scribeWidth\")); } catch (e) { setWidth(\"narrow\"); }\nsetInterval(autoRefresh, 20000);\ndocument.addEventListener(\"visibilitychange\", () => { if (!document.hidden) autoRefresh(); });\n// Back goes UP one level (fix -> post -> list), never through browser history:\n// after a save or publish the history can hold the same post twice.\nfunction goBack() {\n  const m = location.hash.match(/^#post-(\\d+)(\\/fix)?$/);\n  location.hash = m && m[2] ? \"#post-\" + m[1] : \"\";\n}\n\nasync function showList(quiet) {\n  const list = await api(\"list\");\n  const sig = JSON.stringify([state.tab, list]);\n  if (quiet && sig === state.listSig) return;\n  state.list = list; state.listSig = sig;\n  setHeader({ draft: \"Drafts\", scheduled: \"Auto-posts\", published: \"Live posts\" }[state.tab], false, true);\n  $(\"#main\").classList.add(\"cards\");\n  const items = state.list[state.tab] || [];\n  const fb = wxBanner(state.list) + (state.list.facebook === \"connected\" ? \"\" : `<div class=\"box small\">${pubName()} is not connected yet, so Publish is off.</div>`);\n  if (!items.length) { $(\"#main\").innerHTML = fb + `<div class=\"empty\">Nothing here right now.</div>`; return; }\n  $(\"#main\").innerHTML = fb + items.map((p) => {\n    const lines = String(p.text).split(\"\\n\");\n    const kick = p.state === \"scheduled\" ? `<span style=\"color:var(--fire)\">Auto-post at ${esc(p.auto_post_at)}</span>`\n      : p.state === \"failed\" ? `<span style=\"color:var(--red)\">Publish failed</span>`\n      : p.state === \"published\" ? `Published ${esc(p.published)}${p.reach != null ? ` · 👁 ${p.reach}` : \"\"}${p.prayers != null ? ` · 🙏 ${p.prayers}/${p.comments}` : \"\"}` : `${p.owner_edited ? \"Edited by you · \" : \"\"}Updated ${esc(p.updated)}`;\n    const thumb = p.image && !noImages() ? `<img class=\"thumb\" loading=\"lazy\" alt=\"\" src=\"${imgSrc(p.image)}\">` : `<div class=\"thumb\"></div>`;\n    const h = parseHead(p.text);\n    const pg = pagesLine(p);\n    return `<a class=\"card\" href=\"#post-${p.id}\">${thumb}<div class=\"meta\"><span class=\"kicker\">${kick}</span><span class=\"title\">${esc([h.label, h.place].filter(Boolean).join(\" · \"))}</span><span class=\"small\">${esc(h.loc)}</span>${pg ? `<span class=\"small\">${pg}</span>` : \"\"}</div></a>`;\n  }).join(\"\");\n}\n\n// WEATHER BANNER: active NWS watches and warnings in covered counties, and the storm tracker.\nfunction wxBanner(l) {\n  if (!l.weather && !l.storm) return \"\";\n  const wx = l.weather ? `<div><b>🌩️ NWS watches and warnings</b><br>${String(l.weather).split(\"\\n\").map(esc).join(\"<br>\")}</div>` : \"\";\n  const st = l.storm ? `<details><summary>Storm tracker: ${esc(l.storm.status.replace(/^🌩️\\s*STORM\\s*·\\s*/, \"\"))} · ${l.storm.calls} call${l.storm.calls === 1 ? \"\" : \"s\"} logged · updated ${esc(l.storm.updated)}</summary><pre style=\"white-space:pre-wrap;margin:6px 0 0\">${esc(l.storm.text)}</pre></details>` : \"\";\n  return `<div class=\"box small\">${wx}${st}</div>`;\n}\n\n// PAGES (only with several Facebook Pages, FB_PAGES): where a draft will go, or where a live post went.\nfunction pagesLine(p) {\n  if (!p.pages || !p.pages.length) return \"\";\n  const verb = p.state === \"published\" ? \"On\" : \"Posts to\";\n  return verb + \" \" + p.pages.map((x) => x.error ? `<span style=\"color:var(--red)\">${esc(x.page)} ⚠</span>` : esc(x.page)).join(\" + \");\n}\nfunction pagesChips(p) {\n  if (!p.pages || !p.pages.length) return p.fb_url ? `<a class=\"chip\" href=\"${esc(p.fb_url)}\" target=\"_blank\" rel=\"noopener\">Open on Facebook</a>` : \"\";\n  if (p.state !== \"published\") return `<span class=\"chip\">Posts to ${p.pages.map((x) => esc(x.page) + (x.error ? \" (\" + esc(x.error) + \")\" : \"\")).join(\" + \")}</span>`;\n  return p.pages.map((x) => x.url ? `<a class=\"chip\" href=\"${esc(x.url)}\" target=\"_blank\" rel=\"noopener\">Open on ${esc(x.page)}</a>`\n    : `<span class=\"chip\" style=\"color:var(--red)\">${esc(x.page)}: ${esc(x.error || \"not posted yet\")}</span>`).join(\"\")\n    + p.pages.filter((x) => x.url && x.error).map((x) => `<span class=\"chip\" style=\"color:var(--red)\">${esc(x.page)}: ${esc(x.error)}</span>`).join(\"\");\n}\n\n// Sharing another Page's post on the main Page: the button, or the share once made.\nfunction shareBox(p) {\n  const s = p.share;\n  return s && s.posted ? `<div class=\"meta\">${s.url ? `<a class=\"chip\" href=\"${esc(s.url)}\" target=\"_blank\" rel=\"noopener\">Shared on ${esc(p.share_to)}</a>` : `<span class=\"chip\">Shared on ${esc(p.share_to)}</span>`}${s.error ? `<span class=\"chip\" style=\"color:var(--red)\">${esc(s.error)}</span>` : \"\"}</div><button class=\"btn danger\" id=\"shareremove\">Remove the share</button>`\n    : p.share_from ? `<button class=\"btn\" id=\"sharemain\">Share to ${esc(p.share_to)}</button>` : \"\";\n}\n\n// SETTINGS TAB (⚙️): the Worker's settings, saved in its database (secrets encrypted, never shown again).\n// Edits collect in state.sx.changes and are saved together with \"Save changes\".\nconst SRC = { panel: \"Set here\", cloudflare: \"From Cloudflare\", default: \"Default\" };\nasync function showSettings() {\n  setHeader(\"Settings\", false, true);\n  const d = await api(\"settings\");\n  state.sx = { d, changes: {}, adv: state.sx ? state.sx.adv : {} };\n  drawSettings();\n}\nfunction sxItem(key) {\n  const d = state.sx.d;\n  return d.items.find((x) => x.key === key) || d.pages.find((x) => x.key === key)\n    || { key, type: /_TOKEN/.test(key) ? \"secret\" : /_COUNTIES/.test(key) ? \"counties\" : /_ID/.test(key) ? \"pageid\" : \"text\", source: \"default\", value: null, label: key };\n}\nfunction sxVal(key) { const c = state.sx.changes; return key in c ? c[key] : sxItem(key).value; }\nfunction sxSet(key, v) { state.sx.changes[key] = v; sxDirty(); }\nfunction sxDirty() {\n  const n = Object.keys(state.sx.changes).length;\n  const b = $(\"#sxsave\"); if (b) { b.disabled = !n || !state.sx.d.can_write; b.textContent = n ? `Save ${n} change${n > 1 ? \"s\" : \"\"}` : \"No changes\"; }\n}\nfunction sxField(it) {\n  const key = it.key, d = state.sx.d, ro = !d.can_write || it.locked;\n  const v = sxVal(key);\n  const id = \"sx_\" + key;\n  const badge = `<span class=\"chip\">${it.locked ? \"Locked in Cloudflare\" : it.rules && it.source === \"default\" ? \"From LOCALRULES.md\" : SRC[it.source] || it.source}${it.updated ? \" · \" + esc(it.updated) : \"\"}</span>`;\n  let input;\n  if (it.type === \"secret\") {\n    const changed = key in state.sx.changes;\n    input = `<input id=\"${id}\" type=\"password\" autocomplete=\"new-password\" ${ro || !d.encryption ? \"disabled\" : \"\"} placeholder=\"${changed && state.sx.changes[key] ? \"New value entered · not saved yet\" : it.set ? \"Saved · type a new value to replace it\" : \"Not set\"}\" value=\"\" data-secret=\"1\">`;\n  } else if (it.type === \"enum\") {\n    const opts = (it.options || []).slice(); const cur = v ?? it.def ?? \"\";\n    if (it.rules) opts.unshift(\"\");\n    input = `<select id=\"${id}\" ${ro ? \"disabled\" : \"\"}>${opts.map((o) => `<option value=\"${esc(o)}\" ${o === cur ? \"selected\" : \"\"}>${o === \"\" ? \"(as in LOCALRULES.md)\" : esc(o)}</option>`).join(\"\")}</select>`;\n  } else if (it.type === \"wxevents\") {\n    const list = wxEvParse(v ?? it.def);\n    input = `<div class=\"box\" style=\"gap:6px\">${list.length ? `<div>${list.map((x) => `<span class=\"chip\">${esc(x.name)} · ${x.mode ? esc(x.mode) : \"follows Post NWS alerts\"}</span>`).join(\"\")}</div>` : `<div class=\"small\">None</div>`}\n      ${ro ? \"\" : `<button class=\"btn\" type=\"button\" onclick=\"pickWxEvents('${key}')\">Choose alerts (${list.length})</button>`}</div>`;\n  } else if (it.type === \"counties\" || it.type === \"wxcounties\") {\n    const items = String(v || \"\").split(\";\").map((x) => x.trim()).filter(Boolean);\n    const shown = it.type === \"wxcounties\" ? items.map((x) => x.split(\"=\")[1] || x) : items;\n    input = `<div class=\"box\" style=\"gap:6px\">${shown.length ? `<div>${shown.map((x) => `<span class=\"chip\">${esc(x)}</span>`).join(\"\")}</div>` : `<div class=\"small\">${it.type === \"wxcounties\" ? \"None · your Coverage counties are used\" : \"None\"}</div>`}\n      ${ro ? \"\" : `<button class=\"btn\" type=\"button\" onclick=\"pickCounties('${key}')\">Choose counties (${shown.length})</button>`}</div>`;\n  } else {\n    const t = it.type === \"int\" ? \"number\" : it.type === \"email\" ? \"email\" : it.type === \"url\" ? \"url\" : \"text\";\n    input = `<input id=\"${id}\" type=\"${t}\" ${ro ? \"disabled\" : \"\"} value=\"${esc(v ?? \"\")}\" placeholder=\"${esc(it.def != null ? \"Default: \" + it.def : it.rules ? \"As in LOCALRULES.md\" : \"\")}\"${it.min != null ? ` min=\"${it.min}\"` : \"\"}${it.max != null ? ` max=\"${it.max}\"` : \"\"}>`;\n  }\n  const clear = !ro && it.source === \"panel\" ? `<button class=\"rbtn\" type=\"button\" onclick=\"sxSet('${key}', null);sxRedraw()\">${(it.type === \"secret\" ? it.cloudflare_set : it.cloudflare != null) ? \"Use Cloudflare's value\" : it.type === \"secret\" ? \"Remove\" : it.rules ? \"Use LOCALRULES.md\" : \"Use the default\"}</button>` : \"\";\n  return `<div class=\"box sxrow\" style=\"gap:6px\"><div style=\"display:flex;justify-content:space-between;gap:8px;align-items:center\"><b>${esc(it.label || key)}</b><span>${badge}</span></div>\n    ${it.help ? `<div class=\"small\">${esc(it.help)}</div>` : \"\"}${it.unreadable ? `<div class=\"small\" style=\"color:var(--red)\">⚠️ Saved, but it can't be decrypted (SETTINGS_KEY changed). Enter it again.${it.cloudflare_set ? \" Until then Cloudflare's value is used.\" : \"\"}</div>` : \"\"}${input}${clear}${key in state.sx.changes ? `<div class=\"small\" style=\"color:var(--crash)\">Not saved yet${state.sx.changes[key] == null ? \" · will be cleared\" : \"\"}</div>` : \"\"}</div>`;\n}\nfunction sxRedraw() { const y = window.scrollY; drawSettings(); window.scrollTo(0, y); }\nfunction drawSettings() {\n  const { d } = state.sx;\n  const top = [`<div class=\"box small\"><a href=\"/review/setup\">⚙️ Status and setup check</a>: what's connected, recent wakes, the last hour of transcripts, talkgroup changes.</div>`];\n  if (!d.can_write) top.push(`<div class=\"box small\">Read only: settings can be changed when you are signed in through Cloudflare Access.</div>`);\n  if (d.panel_off) top.push(`<div class=\"box small\" style=\"color:var(--red)\">SETTINGS_PANEL=off in Cloudflare: values saved here are ignored.</div>`);\n  if (d.unreadable && d.unreadable.length) top.push(`<div class=\"box small\" style=\"color:var(--red)\">⚠️ ${d.unreadable.length} saved secret(s) can't be decrypted: ${esc(d.unreadable.join(\", \"))}. SETTINGS_KEY was changed or replaced. Enter them again below, or put the previous key back in Cloudflare as SETTINGS_KEY_OLD and they are moved to the new key automatically.</div>`);\n  if (d.rotating) top.push(`<div class=\"box small\">Key change in progress: ${d.rotating} secret(s) are being re-encrypted with the new SETTINGS_KEY (a few each minute). The setup page tells you when to delete SETTINGS_KEY_OLD.</div>`);\n  if (d.can_write && d.importable && d.importable.length) top.push(`<div class=\"box small\">${d.importable.length} setting(s) still come from Cloudflare. Copy them here to manage everything on this page; secrets are encrypted inside the Worker and never shown.\n    <button class=\"btn\" type=\"button\" onclick=\"importSx()\">Copy Cloudflare's values here (${d.importable.length})</button></div>`);\n  for (const [i, c] of (d.checks || []).entries()) top.push(`<div class=\"box small\" style=\"color:var(--crash)\">⚠️ ${esc(c.text)}${c.fix && d.can_write ? ` <button class=\"btn\" type=\"button\" onclick=\"sxFix(${i})\">${esc(c.fix_label || \"Fix\")}</button>` : \"\"}</div>`);\n  if (!d.encryption) top.push(`<div class=\"box small\" style=\"color:var(--crash)\">Secrets (tokens, webhooks) can't be saved here until the Worker has a SETTINGS_KEY secret of 32+ random characters. Everything else works now.</div>`);\n  const groups = d.groups.map((g) => {\n    const all = d.items.filter((x) => x.group === g);\n    const adv = all.filter((x) => x.advanced), basic = all.filter((x) => !x.advanced);\n    const open = state.sx.adv[g];\n    const intro = g === \"Bot rules\" ? `<div class=\"box small\">How the bot judges incidents. A setting left \"as in LOCALRULES.md\" follows the rules file; one set here wins over it from the bot's next run.\n      ${d.can_write ? `<button class=\"rbtn\" type=\"button\" onclick=\"rulesPaste()\">Fill from LOCALRULES.md text</button>` : \"\"}</div>`\n      : g === \"Categories\" ? `<div class=\"box small\">What each kind of incident does. post: a private draft · auto: may auto-post when the rules allow · dry: judged as auto but kept a draft (a trial) · skip: never posted. Locked kinds (self-harm, sexual offenses, child abuse, juvenile suspects) are never posted and can't be switched on.</div>` : \"\";\n    return `<details class=\"sxg\" ${state.sx.open === g ? \"open\" : \"\"} ontoggle=\"if(this.open)state.sx.open='${g}'\"><summary><h2 style=\"display:inline\">${esc(g)}</h2></summary><div style=\"display:flex;flex-direction:column;gap:10px;margin-top:10px\">\n      ${intro}${basic.map(sxField).join(\"\")}\n      ${adv.length ? (open ? adv.map(sxField).join(\"\") + `<button class=\"rbtn\" onclick=\"state.sx.adv['${g}']=false;sxRedraw()\">Hide advanced</button>`\n        : `<button class=\"rbtn\" onclick=\"state.sx.adv['${g}']=true;state.sx.open='${g}';sxRedraw()\">Show ${adv.length} advanced</button>`) : \"\"}\n    </div></details>`;\n  }).join(\"\");\n  $(\"#main\").innerHTML = top.join(\"\") + `\n    <details class=\"sxg\" ${state.sx.open === \"Pages\" ? \"open\" : \"\"} ontoggle=\"if(this.open)state.sx.open='Pages'\"><summary><h2 style=\"display:inline\">Facebook Pages</h2></summary><div id=\"sxpages\" style=\"display:flex;flex-direction:column;gap:10px;margin-top:10px\">${pagesManager()}</div></details>\n    ${groups}\n    <details class=\"sxg\" ontoggle=\"if(this.open)sxHistory()\"><summary><h2 style=\"display:inline\">Change history</h2></summary><div id=\"sxhist\" class=\"small\" style=\"margin-top:10px\">Loading…</div></details>\n    <details class=\"sxg\"><summary><h2 style=\"display:inline\">Safe to delete from Cloudflare (${(d.redundant || []).length})</h2></summary><div class=\"box small\" style=\"margin-top:10px\">${(d.redundant || []).length\n      ? `These are set here too, and the value here is the one used, so you can delete them in Cloudflare (Worker → Settings → Variables and Secrets). Keep a variable there only if you want it as a fallback for SETTINGS_PANEL=off.${d.redundant.map((k) => `<div>• ${esc(k)}</div>`).join(\"\")}`\n      : \"Nothing yet: copy Cloudflare's values here first.\"}</div></details>\n    <details class=\"sxg\"><summary><h2 style=\"display:inline\">Set in Cloudflare only</h2></summary><div class=\"box small\" style=\"margin-top:10px\">These protect the review page, the connector and the webhook, so they are never changed from here.\n      ${d.cloudflare_only.map((x) => `<div>${x.set ? \"✅\" : \"▫️\"} ${esc(x.key)}</div>`).join(\"\")}</div></details>\n    <div style=\"position:sticky;bottom:0;padding:10px 0;background:var(--bg)\"><button class=\"btn primary\" style=\"width:100%\" id=\"sxsave\" disabled onclick=\"saveSx()\">No changes</button></div>`;\n  for (const el of document.querySelectorAll(\".sxrow input, .sxrow select\")) {\n    el.addEventListener(\"change\", () => {\n      const key = el.id.slice(3);\n      if (el.dataset.secret) { if (el.value) state.sx.changes[key] = el.value; else delete state.sx.changes[key]; sxDirty(); return; }\n      if (el.value === \"\" && sxItem(key).source !== \"panel\") { delete state.sx.changes[key]; sxDirty(); return; }\n      sxSet(key, el.value === \"\" ? null : el.value);\n    });\n  }\n  sxDirty();\n}\nfunction sxFix(i) {\n  const c = state.sx.d.checks[i]; if (!c || !c.fix) return;\n  sxSet(c.fix.key, c.fix.value); sxRedraw(); toast(\"Changed below · review it, then Save\");\n}\n// Reads \"- KEY: value   (note)\" and \"- category: value\" lines pasted from LOCALRULES.md into unsaved changes.\nfunction rulesPaste() {\n  const ov = document.createElement(\"div\"); ov.className = \"sxov\";\n  ov.innerHTML = `<div class=\"sxdlg\"><b>Paste the SETTINGS and CATEGORIES sections of LOCALRULES.md</b>\n    <div class=\"small\">Only bot rules and categories are read; nothing is saved until you press Save.</div>\n    <textarea id=\"rpaste\" rows=\"12\" style=\"width:100%\"></textarea>\n    <div style=\"display:flex;gap:8px\"><button class=\"btn primary\" type=\"button\" id=\"rpok\">Fill in</button><button class=\"btn\" type=\"button\" id=\"rpno\">Cancel</button></div></div>`;\n  document.body.appendChild(ov);\n  $(\"#rpno\").onclick = () => ov.remove();\n  $(\"#rpok\").onclick = () => {\n    const items = state.sx.d.items.filter((x) => x.rules);\n    let n = 0; const bad = [];\n    for (const line of $(\"#rpaste\").value.split(\"\\n\")) {\n      const m = /^\\s*-\\s*([A-Za-z_]+):\\s*(.+)$/.exec(line); if (!m) continue;\n      const k = m[1].trim(), v = m[2].split(/\\s{2,}|\\s\\(/)[0].trim();\n      const it = items.find((x) => x.key === k.toUpperCase() && !x.category) || items.find((x) => x.category === k.toLowerCase());\n      if (!it) continue;\n      if (it.options && !it.options.includes(v)) { bad.push(`${k}: ${v}`); continue; }\n      if (sxVal(it.key) !== v) { sxSet(it.key, v); n++; }\n    }\n    ov.remove(); state.sx.open = \"Bot rules\"; sxRedraw();\n    toast(`${n} change${n === 1 ? \"\" : \"s\"} filled in · review, then Save${bad.length ? ` · not allowed here: ${bad.join(\"; \")}` : \"\"}`, bad.length ? 10000 : 4000);\n  };\n}\nfunction sxBusy(b) { state.busy = b; const x = $(\"#sxsave\"); if (x) { x.disabled = b; if (b) x.textContent = \"Saving…\"; } }\nasync function saveSx() {\n  const changes = { ...state.sx.changes };\n  sxBusy(true);\n  try {\n    const r = await api(\"settings/save\", { changes });\n    toast(`Saved${r.cleared && r.cleared.length ? ` · ${r.cleared.length} cleared` : \"\"}`);\n    const open = state.sx.open; await showSettings(); state.sx.open = open; sxRedraw();\n  } catch (e) { toast(e.message, 8000); }\n  sxBusy(false); sxDirty();\n}\nasync function importSx() {\n  if (Object.keys(state.sx.changes).length) { toast(\"Save or discard your changes first.\"); return; }\n  if (!confirm(`Copy ${state.sx.d.importable.length} Cloudflare value(s) into this page? Nothing changes in how the Worker runs: the same values are used.`)) return;\n  sxBusy(true);\n  try {\n    const r = await api(\"settings/import\", {});\n    toast(`Copied ${r.copied.length}${r.skipped.length ? ` · ${r.skipped.length} skipped: ` + r.skipped.map((x) => x.key + \" (\" + x.why + \")\").join(\"; \") : \"\"}`, r.skipped.length ? 12000 : 4000);\n    await showSettings();\n  } catch (e) { toast(e.message, 8000); }\n  sxBusy(false); sxDirty();\n}\nasync function sxHistory() {\n  const h = await api(\"settings/history\");\n  $(\"#sxhist\").innerHTML = h.history.length ? h.history.map((x) => `<div class=\"log\" style=\"margin-bottom:6px\">${esc(x.at)} · ${esc(x.by || \"\")}\\n${esc(x.key)}: ${esc(x.action)}${x.action === \"set\" ? ` → ${esc(String(x.new).slice(0, 200))}` : \"\"}${x.old != null ? `\\n(was ${esc(String(x.old).slice(0, 200))})` : \"\"}</div>`).join(\"\") : \"No changes yet.\";\n}\n\n// PAGES MANAGER: the main Page and each extra Page (FB_PAGES): name, ID, token, counties, and a live test.\nfunction pageKeys() { return String(sxVal(\"FB_PAGES\") || \"\").split(/[,;\\s]+/).map((x) => x.trim().toUpperCase().replace(/[^A-Z0-9_]/g, \"\")).filter((x) => x && x !== \"MAIN\"); }\nfunction pagesManager() {\n  const d = state.sx.d, ro = !d.can_write;\n  const card = (k) => {\n    const sfx = k === \"main\" ? \"\" : \"_\" + k;\n    const title = sxVal(\"FB_PAGE_TITLE\" + sfx) || (k === \"main\" ? \"Main Page\" : k);\n    const f = (name, label, help) => sxField({ ...sxItem(name + sfx), label, help });\n    return `<div class=\"box\"><div style=\"display:flex;justify-content:space-between;align-items:center\"><b>${esc(title)}</b><span class=\"chip\">${k === \"main\" ? \"Main Page\" : esc(k)}</span></div>\n      ${f(\"FB_PAGE_TITLE\", \"Name on the review page\", \"\")}\n      ${k === \"main\" ? \"\" : f(\"FB_PAGE_AREA\", \"Area it covers\", \"The text of a main Page share: Follow this Page for more incident reports from across ... e.g. southeast Ohio. Empty = the line ends at reports.\")}\n      ${f(\"FB_PAGE_ID\", \"Page ID\", \"From me/accounts in the Graph API Explorer, or the Page's About section.\")}\n      ${f(\"FB_PAGE_TOKEN\", \"Page access token\", \"The Page's own token (me/accounts), not your user token. Saved encrypted; never shown again.\")}\n      ${f(\"FB_PAGE_COUNTIES\", \"Counties\", k === \"main\" ? \"Empty = every post no other Page takes. Posts from counties no Page lists always go here.\" : \"Posts from these counties go to this Page. A county on two Pages is posted on both.\")}\n      <div class=\"row\"><button class=\"btn\" type=\"button\" onclick=\"testPage('${k}')\">Test connection</button>${k !== \"main\" && !ro ? `<button class=\"btn\" type=\"button\" onclick=\"testTag('${k}')\">Test tagging</button><button class=\"btn danger\" type=\"button\" onclick=\"removePage('${k}')\">Remove</button>` : \"\"}</div>\n      <div class=\"small\" id=\"pt_${k}\"></div></div>`;\n  };\n  return [\"main\", ...pageKeys()].map(card).join(\"\") + (ro ? \"\" : `<button class=\"btn\" type=\"button\" onclick=\"addPage()\">Add a Page</button>`)\n    + `<button class=\"btn\" type=\"button\" onclick=\"previewPages()\">Check where each county's posts go</button><div id=\"sxprev\"></div>`;\n}\nfunction addPage() {\n  const name = prompt(\"Name of the new Page (as it should appear on the review page):\");\n  if (!name) return;\n  let key = name.toUpperCase().replace(/[^A-Z0-9]+/g, \"\").slice(0, 12) || \"PAGE\";\n  const used = new Set([\"MAIN\", ...pageKeys()]);\n  for (let i = 2; used.has(key); i++) key = key.slice(0, 10) + i;\n  state.sx.changes.FB_PAGES = [...pageKeys(), key].join(\", \");\n  state.sx.changes[\"FB_PAGE_TITLE_\" + key] = name.trim().slice(0, 80);\n  state.sx.open = \"Pages\"; sxRedraw();\n  toast(\"Fill in the Page ID, token and counties, then Save.\");\n}\nfunction removePage(k) {\n  if (!confirm(\"Stop posting to this Page? Its settings saved here are cleared; posts already on Facebook stay.\")) return;\n  state.sx.changes.FB_PAGES = pageKeys().filter((x) => x !== k).join(\", \");\n  for (const n of [\"FB_PAGE_TITLE_\", \"FB_PAGE_AREA_\", \"FB_PAGE_ID_\", \"FB_PAGE_TOKEN_\", \"FB_PAGE_COUNTIES_\"]) if (sxItem(n + k).source === \"panel\") state.sx.changes[n + k] = null;\n  state.sx.open = \"Pages\"; sxRedraw();\n}\nasync function testPage(k) {\n  const el = $(\"#pt_\" + k); el.textContent = Object.keys(state.sx.changes).length ? \"Save your changes first; testing the saved settings…\" : \"Testing…\";\n  const r = await api(\"settings/test-page\", { page: k }).catch((e) => ({ ok: false, error: e.message }));\n  el.innerHTML = r.ok ? `✅ Facebook answered as \"${esc(r.name)}\"` : `<span style=\"color:var(--red)\">❌ ${esc(r.error)}</span>`;\n}\nasync function testTag(k) {\n  const el = $(\"#pt_\" + k); el.textContent = \"Testing with hidden posts…\";\n  const r = await api(\"settings/test-tag\", { page: k }).catch((e) => ({ ok: false, error: e.message }));\n  el.innerHTML = !r.ok ? `<span style=\"color:var(--red)\">❌ ${esc(r.error)}</span>` : `${r.tagged ? \"✅ Tagging works: you can turn on Tag the other Page in a share.\" : \"❌ Facebook did not tag this Page.\"}<br>${r.results.map((x) => `${x.tagged ? \"✅\" : \"❌\"} ${esc(x.what)} (${esc(x.id)}): ${esc(x.shows)}`).join(\"<br>\")}`;\n}\nasync function previewPages() {\n  const all = new Set();\n  for (const k of [\"COVERAGE_COUNTIES\", \"AUTO_POST_COUNTIES\", \"FB_PAGE_COUNTIES\", ...pageKeys().map((x) => \"FB_PAGE_COUNTIES_\" + x)])\n    for (const c of String(sxVal(k) || \"\").split(\";\").map((x) => x.trim()).filter(Boolean)) all.add(c);\n  if (!all.size) { $(\"#sxprev\").innerHTML = `<div class=\"small\">Choose your counties under Coverage first.</div>`; return; }\n  const r = await api(\"settings/preview?counties=\" + encodeURIComponent([...all].join(\";\")));\n  $(\"#sxprev\").innerHTML = `${Object.keys(state.sx.changes).length ? `<div class=\"small\" style=\"color:var(--crash)\">Shows the saved settings; save first to check your changes.</div>` : \"\"}\n    <div class=\"rtable\"><table><tr><th>County</th><th>Posts go to</th><th>Auto-post</th></tr>${r.preview.map((x) => `<tr><td>${esc(x.county)}</td><td>${esc(x.pages.join(\" + \"))}</td><td>${esc(x.auto_post)}</td></tr>`).join(\"\")}</table></div>`;\n}\n\n// NWS ALERT PICKER: each alert type off, draft or auto. Writes \"Tornado Warning=auto; Flood Warning=draft; ...\".\nfunction wxEvParse(v) {\n  return String(v || \"\").split(/[;,\\n]/).map((x) => x.trim()).filter((x) => x && x.toLowerCase() !== \"none\")\n    .map((x) => { const [name, m] = x.split(\"=\").map((y) => (y || \"\").trim()); return { name, mode: (m || \"\").toLowerCase() }; }).filter((x) => x.mode !== \"off\");\n}\nfunction pickWxEvents(key) {\n  const it = sxItem(key);\n  const base = sxVal(\"WX_POST\") || \"off\";\n  const sel = new Map(wxEvParse(sxVal(key) ?? it.def).map((x) => [x.name.toLowerCase(), x]));\n  const known = new Set((it.catalog || []).flatMap((g) => g[1].map((e) => e.toLowerCase())));\n  const ov = document.createElement(\"div\");\n  ov.className = \"sxov\";\n  document.body.appendChild(ov);\n  const modeOf = (name) => { const x = sel.get(name.toLowerCase()); return x ? x.mode || (base === \"auto\" ? \"auto\" : \"draft\") : \"off\"; };\n  const row = (name) => `<label class=\"sxck\" style=\"justify-content:space-between;display:flex;gap:8px\"><span>${esc(name)}</span><select data-e=\"${esc(name)}\">${[\"off\", \"draft\", \"auto\"].map((m) => `<option ${m === modeOf(name) ? \"selected\" : \"\"}>${m}</option>`).join(\"\")}</select></label>`;\n  function draw() {\n    const extra = [...sel.values()].filter((x) => !known.has(x.name.toLowerCase())).map((x) => x.name);\n    ov.innerHTML = `<div class=\"sxdlg\"><div style=\"display:flex;justify-content:space-between;align-items:center\"><b>${esc(it.label || key)}</b><button class=\"rbtn\" onclick=\"this.closest('.sxov').remove()\">Cancel</button></div>\n      <div class=\"small\">draft = a private draft for you · auto = publishes at once when verified (needs Auto-posting on and a county you auto-post). Special Weather Statements are never posted. Marine alerts cover marine zones, not counties, so they are not offered.</div>\n      <div class=\"sxlist\">${(it.catalog || []).map((g) => `<div class=\"small\" style=\"margin-top:8px\"><b>${esc(g[0])}</b></div>${g[1].map(row).join(\"\")}`).join(\"\")}\n      ${extra.length ? `<div class=\"small\" style=\"margin-top:8px\"><b>Added by hand</b></div>${extra.map(row).join(\"\")}` : \"\"}</div>\n      <div class=\"row\"><input id=\"wxadd\" placeholder=\"Another NWS alert name, e.g. Ashfall Warning\"><button class=\"rbtn\" id=\"wxaddb\">Add</button></div>\n      <button class=\"btn primary\" id=\"wxdone\">Done</button></div>`;\n    for (const sl of ov.querySelectorAll(\"select[data-e]\")) sl.onchange = () => { const n = sl.dataset.e; if (sl.value === \"off\") sel.delete(n.toLowerCase()); else sel.set(n.toLowerCase(), { name: n, mode: sl.value }); };\n    ov.querySelector(\"#wxaddb\").onclick = () => { const n = ov.querySelector(\"#wxadd\").value.trim(); if (n) { sel.set(n.toLowerCase(), { name: n, mode: \"draft\" }); draw(); } };\n    ov.querySelector(\"#wxdone\").onclick = () => {\n      const v = [...sel.values()].map((x) => `${x.name}=${x.mode || (base === \"auto\" ? \"auto\" : \"draft\")}`).join(\"; \");\n      sxSet(key, v || \"none\"); ov.remove(); sxRedraw();\n    };\n  }\n  draw();\n}\n\n// COUNTY PICKER: the built-in county list by state. Writes \"Name County, ST; ...\" or, for weather, \"STC123=Name County, ST;...\".\nasync function pickCounties(key) {\n  const it = sxItem(key), wx = it.type === \"wxcounties\";\n  const parse = (v) => String(v || \"\").split(\";\").map((x) => x.trim()).filter(Boolean).map((x) => (wx ? { code: x.split(\"=\")[0], label: x.split(\"=\")[1] || x } : { label: x }));\n  const sel = new Map(parse(sxVal(key)).map((x) => [x.label, x]));\n  const cov = String(sxVal(\"COVERAGE_COUNTIES\") || \"\").split(\";\").map((x) => x.trim()).filter(Boolean);\n  const stOf = (l) => (l.match(/,\\s*([A-Z]{2})$/) || [])[1];\n  let stc = stOf([...sel.keys()][0] || cov[0] || \"\") || state.sx.d.states[0];\n  const ov = document.createElement(\"div\");\n  ov.className = \"sxov\";\n  document.body.appendChild(ov);\n  const close = () => ov.remove();\n  async function draw() {\n    const list = (await api(\"settings/counties?state=\" + stc)).counties;\n    const q = (ov.querySelector(\"#cq\") || {}).value || \"\";\n    ov.innerHTML = `<div class=\"sxdlg\"><div style=\"display:flex;justify-content:space-between;align-items:center\"><b>${esc(it.label || key)}</b><button class=\"rbtn\" onclick=\"this.closest('.sxov').remove()\">Cancel</button></div>\n      <div class=\"row\"><select id=\"cs\">${state.sx.d.states.map((s) => `<option ${s === stc ? \"selected\" : \"\"}>${s}</option>`).join(\"\")}</select><input id=\"cq\" placeholder=\"Filter\" value=\"${esc(q)}\"></div>\n      <div class=\"row\">${cov.length && key !== \"COVERAGE_COUNTIES\" ? `<button class=\"rbtn\" id=\"cuse\">Use my ${cov.length} coverage counties</button>` : \"\"}<button class=\"rbtn\" id=\"call\">All in ${stc}</button><button class=\"rbtn\" id=\"cnone\">None in ${stc}</button></div>\n      <div class=\"small\">${sel.size} chosen${sel.size ? \": \" + esc([...sel.keys()].slice(0, 12).join(\"; \")) + (sel.size > 12 ? \"…\" : \"\") : \"\"}</div>\n      <div class=\"sxlist\">${list.filter((c) => !q || c.name.toLowerCase().includes(q.toLowerCase())).map((c) => `<label class=\"sxck\"><input type=\"checkbox\" data-l=\"${esc(c.label)}\" data-u=\"${esc(c.ugc)}\" ${sel.has(c.label) ? \"checked\" : \"\"}> ${esc(c.name)}${wx ? ` <span class=\"small\">${esc(c.ugc)}</span>` : \"\"}</label>`).join(\"\")}</div>\n      <button class=\"btn primary\" id=\"cdone\">Done</button></div>`;\n    ov.querySelector(\"#cs\").onchange = (e) => { stc = e.target.value; ov.querySelector(\"#cq\").value = \"\"; draw(); };\n    ov.querySelector(\"#cq\").oninput = () => { clearTimeout(ov._t); ov._t = setTimeout(draw, 250); };\n    for (const cb of ov.querySelectorAll(\".sxck input\")) cb.onchange = () => { if (cb.checked) sel.set(cb.dataset.l, { label: cb.dataset.l, code: cb.dataset.u }); else sel.delete(cb.dataset.l); };\n    const bulk = (on) => { for (const c of list) { if (on) sel.set(c.label, { label: c.label, code: c.ugc }); else sel.delete(c.label); } draw(); };\n    ov.querySelector(\"#call\").onclick = () => bulk(true);\n    ov.querySelector(\"#cnone\").onclick = () => bulk(false);\n    if (ov.querySelector(\"#cuse\")) ov.querySelector(\"#cuse\").onclick = async () => {\n      sel.clear();\n      for (const l of cov) {\n        let code = \"\";\n        if (wx) { const s = stOf(l); const cl = (await api(\"settings/counties?state=\" + s)).counties; code = (cl.find((c) => c.label === l) || {}).ugc || \"\"; }\n        if (!wx || code) sel.set(l, { label: l, code });\n      }\n      draw();\n    };\n    ov.querySelector(\"#cdone\").onclick = () => {\n      const v = [...sel.values()].map((x) => (wx ? `${x.code}=${x.label}` : x.label)).join(wx ? \";\" : \"; \");\n      sxSet(key, v); close(); sxRedraw();\n    };\n  }\n  await draw();\n}\n\n// X VERSION of a post: the header (type · place), the location/time line, then as many whole sentences\n// of the summary as fit in 280 (X counts an emoji as 2). No links. Updates go out as replies (Copy update).\nfunction xLen(t) { let n = 0; for (const ch of t) n += ch.codePointAt(0) > 0x2fff ? 2 : 1; return n; }\nfunction xText(text) {\n  const lines = String(text).split(\"\\n\");\n  const hn = parseHead(text).n;\n  const head = lines.slice(0, hn).filter(Boolean).join(\"\\n\");\n  const body = (lines.slice(hn).find((l) => l.trim() && !/^(🔄|UPDATE)/.test(l.trim())) || \"\").trim();\n  let out = head;\n  for (const sent of body.match(/[^.!?]+[.!?]+(\\s|$)|[^.!?]+$/g) || []) {\n    const next = out + (out === head ? \"\\n\\n\" : \" \") + sent.trim();\n    if (xLen(next) > 280) break;\n    out = next;\n  }\n  return out;\n}\nfunction xUpdate(text) {\n  const ups = String(text).split(\"\\n\").filter((l) => /^(🔄\\s*)?UPDATE\\b/i.test(l.trim()));\n  if (!ups.length) return \"\";\n  let u = ups[ups.length - 1].trim();\n  while (xLen(u) > 275) u = u.replace(/\\s*\\S+$/, \"\") + \"…\";\n  return u;\n}\n\nasync function showPost(id, quiet) {\n  const p0 = await api(\"post?id=\" + id);\n  if (quiet && state.post && state.post.id === p0.id) {\n    const old = state.post;\n    if (p0.version === old.version && p0.state === old.state) return;\n    const t = $(\"#txt\");\n    const editing = t && (t.value !== old.text || document.activeElement === t);\n    if (editing || state.busy) {\n      const n = $(\"#newer\");\n      if (n) { n.style.display = \"block\"; n.textContent = `Newer version (v${p0.version}, ${p0.last_by}) · tap to load it. Your unsaved edits will be lost.`; }\n      return;\n    }\n    toast(`Updated by ${p0.last_by}`);\n  }\n  const p = (state.post = p0);\n  setHeader(p.state === \"published\" ? \"Live post\" : p.state === \"scheduled\" ? \"Auto-post\" : \"Review draft\", true, false);\n  const editable = [\"draft\", \"scheduled\", \"failed\", \"published\"].includes(p.state);\n  const canPublish = [\"draft\", \"scheduled\", \"failed\"].includes(p.state);\n  const img = noImages() ? `<div class=\"box small\">Images are off (IMAGE_MAP=none): this posts as text only. The map point is still checked; see it under Fix location.</div>`\n    : p.image ? `<div class=\"media\" id=\"media\"><img class=\"mapimg\" id=\"mainimg\" alt=\"Map image for this post\" src=\"${imgSrc(p.image)}\"></div><div id=\"fbnow\"></div>` : `<div class=\"box small\">No map image.</div>`;\n  $(\"#main\").innerHTML = `\n    <div class=\"box small\" id=\"newer\" style=\"display:none;cursor:pointer;color:var(--fire)\" onclick=\"state.post=null;route()\"></div>\n    ${img}\n    ${camPicker(p)}\n    <div>${p.state === \"scheduled\" ? `<span class=\"chip\" style=\"color:var(--fire)\">Auto-post at ${esc(p.auto_post_at)}</span>` : \"\"}\n      <span class=\"chip\">${esc(p.state)}</span><span class=\"chip\">Updated ${esc(p.updated)} by ${esc(p.last_by)}</span>\n      ${pagesChips(p)}\n      ${p.error ? `<span class=\"chip\" style=\"color:var(--red)\">${esc(p.error)}</span>` : \"\"}</div>\n    ${(p.other_pages || []).map((x) => `<button class=\"btn\" data-topage=\"${esc(x.key)}\">Post to ${esc(x.title)}</button>`).join(\"\")}\n    ${shareBox(p)}\n    <a class=\"btn\" style=\"display:flex;align-items:center;justify-content:center;text-decoration:none\" href=\"#post-${p.id}/fix\">${p.state === \"published\" ? \"Fix location &amp; redraw image\" : \"Fix location, label &amp; image\"}</a>\n    <label for=\"txt\">Post text${editable ? \" · tap to edit\" : \"\"}</label>\n    <textarea id=\"txt\" ${editable ? \"\" : \"readonly\"}>${esc(p.text)}</textarea>\n    ${canPublish ? `<button class=\"btn primary\" id=\"pub\" ${state.list && state.list.facebook !== \"connected\" ? \"disabled\" : \"\"}>Publish to ${pubName()}</button>` : \"\"}\n    <div class=\"row\">\n      ${editable ? `<button class=\"btn\" id=\"save\">${p.state === \"published\" ? \"Save to \" + pubName() : \"Save edits\"}</button>` : \"\"}\n      ${p.state === \"scheduled\" ? `<button class=\"btn\" id=\"pull\">Hold as draft</button>` : \"\"}\n      ${canPublish ? `<button class=\"btn danger\" id=\"discard\">Discard</button>` : \"\"}\n    </div>\n    ${p.state === \"published\" ? `<h2>Post to X</h2><div class=\"box\">\n      <div class=\"small\">Short version for X (${xLen(xText(p.text))}/280): type, location and as much of the summary as fits. No links. Share opens your phone's share sheet with the map image attached: pick X.</div>\n      <div class=\"log\" id=\"xtxt\">${esc(xText(p.text))}</div>\n      <div class=\"row\"><button class=\"btn primary\" id=\"xshare\">Share to X</button><button class=\"btn\" id=\"xcopy\">Copy text</button></div>\n      ${xUpdate(p.text) ? `<div class=\"small\">Latest update (post it as a reply under your X post):</div><div class=\"log\" id=\"xupd\">${esc(xUpdate(p.text))}</div><button class=\"btn\" id=\"xcopyupd\">Copy update</button>` : \"\"}\n    </div>` : \"\"}\n    ${p.track ? `<h2>Tracking</h2><div class=\"log\">${esc(p.track)}</div>` : \"\"}\n    <h2>History</h2>${(p.versions || []).map((v) => `<div class=\"ver\">v${v.version} · ${esc(v.at)} · ${esc(v.by)}${v.note ? \" · \" + esc(v.note) : \"\"}</div>`).join(\"\")}`;\n  const txt = () => $(\"#txt\").value;\n  const busy = (b) => { state.busy = b; document.querySelectorAll(\"#main button\").forEach((x) => (x.disabled = b)); };\n  if ($(\"#save\")) $(\"#save\").onclick = async () => { busy(true); try { await api(\"save\", { id: p.id, version: p.version, text: txt() }); toast(\"Saved\"); await showPost(p.id); } catch (e) { toast(e.message, 6000); busy(false); } };\n  if ($(\"#pub\")) $(\"#pub\").onclick = async () => {\n    if (!confirm(\"Publish this post now (via \" + pubName() + \")?\")) return;\n    busy(true);\n    try { const r = await api(\"publish\", { id: p.id, version: p.version, text: txt() }); toast(\"Published\"); location.hash = \"#post-\" + r.id; await showPost(r.id); }\n    catch (e) { toast(e.message, 8000); busy(false); }\n  };\n  document.querySelectorAll(\"[data-topage]\").forEach((b) => (b.onclick = async () => {\n    const x = p.other_pages.find((y) => y.key === b.dataset.topage);\n    if (txt() !== p.text) { toast(\"Save or undo your text changes first.\", 6000); return; }\n    const bad = (p.pages || []).find((y) => y.page === x.title && y.error && !y.posted);\n    if (!confirm(`${bad ? `The last try failed (${bad.error}). Check that ${x.title} doesn't have this post already.\\n\\n` : \"\"}Post this on ${x.title} now? It goes out as it reads here, and later updates reach it too.`)) return;\n    busy(true);\n    try { const r = await api(\"topage\", { id: p.id, version: p.version, page: x.key }); toast(\"Posted on \" + r.page); state.post = null; await showPost(p.id); }\n    catch (e) { toast(e.message, 9000); busy(false); }\n  }));\n  if ($(\"#shareremove\")) $(\"#shareremove\").onclick = async () => {\n    if (!confirm(`Delete the share on ${p.share_to}? The ${p.pages && p.pages[0] ? p.pages[0].page : \"original\"} post stays.`)) return;\n    busy(true);\n    try { const r = await api(\"shareremove\", { id: p.id }); toast(\"Share removed from \" + r.page); state.post = null; await showPost(p.id); }\n    catch (e) { toast(e.message, 9000); busy(false); }\n  };\n  if ($(\"#sharemain\")) $(\"#sharemain\").onclick = async () => {\n    if (txt() !== p.text) { toast(\"Save or undo your text changes first.\", 6000); return; }\n    const bad = p.share && p.share.error && p.share.error !== \"removed\" ? `The last try failed (${p.share.error}). Check that ${p.share_to} doesn't have it already.\\n\\n` : \"\";\n    if (!confirm(`${bad}Share the ${p.share_from} post on ${p.share_to} now? Followers will see it.`)) return;\n    busy(true);\n    try { const r = await api(\"sharemain\", { id: p.id, version: p.version }); toast(\"Shared on \" + r.page); state.post = null; await showPost(p.id); }\n    catch (e) { toast(e.message, 9000); busy(false); }\n  };\n  if ($(\"#discard\")) $(\"#discard\").onclick = async () => { if (!confirm(\"Discard this draft?\")) return; busy(true); try { await api(\"discard\", { id: p.id }); toast(\"Discarded\"); location.hash = \"\"; } catch (e) { toast(e.message, 6000); busy(false); } };\n  const copy = async (t) => { try { await navigator.clipboard.writeText(t); toast(\"Copied\"); } catch { toast(\"Copy failed; long-press the text instead\"); } };\n  if ($(\"#xcopy\")) $(\"#xcopy\").onclick = () => copy(xText(p.text));\n  if ($(\"#xcopyupd\")) $(\"#xcopyupd\").onclick = () => copy(xUpdate(p.text));\n  if ($(\"#xshare\")) $(\"#xshare\").onclick = async () => {\n    const text = xText(p.text);\n    try {\n      if (p.image && !noImages() && navigator.canShare) {\n        const blob = await (await fetch(imgSrc(p.image))).blob();\n        const file = new File([blob], \"map.png\", { type: blob.type || \"image/png\" });\n        if (navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], text }); return; }\n      }\n    } catch (e) { if (e && e.name === \"AbortError\") return; }\n    window.open(\"https://x.com/intent/post?text=\" + encodeURIComponent(text), \"_blank\", \"noopener\");\n  };\n  if ($(\"#pull\")) $(\"#pull\").onclick = async () => { busy(true); try { await api(\"pullback\", { id: p.id }); toast(\"Held as a draft\"); await showPost(p.id); } catch (e) { toast(e.message, 6000); busy(false); } };\n  camPickerWire(p, busy);\n  if (p.state === \"published\" && p.image && !noImages()) fbNow(p);\n}\n// ON FACEBOOK NOW: a live post shows the photo(s) Facebook really has, not a fresh drawing (a camera picture is live).\nasync function fbNow(p) {\n  try {\n    const r = await api(\"fbphotos?id=\" + p.id);\n    if (!state.post || state.post.id !== p.id || !$(\"#mainimg\")) return;\n    if (!r.photos || !r.photos.length) { if (r.error) $(\"#fbnow\").innerHTML = `<div class=\"small\">Couldn't read the photo from Facebook (${esc(r.error)}): this is the image as drawn now.</div>`; return; }\n    $(\"#mainimg\").src = r.photos[0];\n    $(\"#mainimg\").alt = \"The photo on Facebook\";\n    $(\"#fbnow\").innerHTML = `<div class=\"small\" style=\"margin-top:4px\">✅ On Facebook now${r.photos.length > 1 ? ` · ${r.photos.length} photos` : \"\"}</div>`;\n    $(\"#media\").querySelectorAll(\"a\").forEach((x) => x.remove());\n    // Several photos on the post: show them all side by side (one per row on a phone), each opening full size.\n    for (const [i, u] of r.photos.slice(1).entries()) $(\"#media\").insertAdjacentHTML(\"beforeend\", `<a href=\"${esc(u)}\" target=\"_blank\" rel=\"noopener\"><img class=\"mapimg\" alt=\"Photo ${i + 2} on Facebook\" src=\"${esc(u)}\"></a>`);\n    const st = $(\"#campick .small\"); if (st && !(p.image || {}).camf) st.textContent = \"The picture above is what Facebook has now. Pick a frame below to replace it or add it as another photo.\";\n  } catch (e) {}\n}\n\n// CAMERA FRAME PICKER: on a post with a traffic camera picture. Grab frame saves the camera's picture now; the frame\n// you pick is exactly the picture that goes out (or, on a live post, replaces the photo or is added as another one).\nfunction camPicker(p) {\n  const im = p.image || {};\n  if (noImages() || !p.cameras || !/^https:\\/\\//.test(String(im.cam || \"\"))) return \"\";\n  const live = p.state === \"published\";\n  const grabs = (p.grabs || []).slice().reverse();\n  const offered = !!im.camo && !im.camf;\n  const status = offered ? (live ? \"Facebook has the map. This camera was offered because the post names a landmark it sees: pick a frame below to replace the photo or add it as another one.\"\n      : \"Offered, not used: the post names a landmark this camera sees, so the map goes out unless you choose the camera. Tap a frame, Grab frame, or Use live camera.\")\n    : im.camf ? (live ? \"📸 Facebook has the grabbed frame shown above.\" : \"📸 The grabbed frame shown above goes out.\")\n    : live ? \"Facebook has the camera frame from when the post published. The picture above is the camera live now, so it can differ.\"\n    : \"Live camera: the picture is taken when the post publishes. Frames are also saved every couple of minutes while the post is new; tap one, or Grab frame, to choose it yourself.\";\n  return `<div class=\"box\" id=\"campick\"><h2 style=\"margin:0\">📷 Camera picture · ${esc(im.camn || \"traffic camera\")}</h2>\n    <div class=\"small\">${status}</div>\n    ${grabs.length ? `<div class=\"grabs\">${grabs.map((g) => `<button class=\"grab ${g.k === im.camf ? \"on\" : \"\"}\" data-k=\"${esc(g.k)}\"><img loading=\"lazy\" alt=\"Frame from ${esc(g.at)}\" src=\"${API}camgrab?k=${encodeURIComponent(g.k)}\"><span>${esc(g.at)}${g.auto ? \" · auto\" : \"\"}${g.k === im.camf ? \" · in use\" : \"\"}</span></button>`).join(\"\")}</div>\n      <div class=\"small\">${live ? \"Tap a frame to select it, then choose what to do with it.\" : \"Tap a frame to use it.\"}</div>` : \"\"}\n    <div class=\"row\"><button class=\"btn\" id=\"cgrab\">📸 Grab frame</button>${!live && (im.camf || offered) ? `<button class=\"btn\" id=\"clive\">${offered ? \"📷 Use live camera\" : \"Live camera\"}</button>` : \"\"}${!live && !offered ? `<button class=\"btn\" id=\"cmap\">🗺️ Use the map</button>` : \"\"}</div>\n    ${live ? `<div class=\"row\"><button class=\"btn\" id=\"cadd\" disabled>➕ Add as 2nd photo</button><button class=\"btn\" id=\"cswap\" disabled>Replace photo</button></div>\n      <button class=\"btn\" id=\"caddmap\">➕ Add the map as 2nd photo</button>\n      ${p.photo_copy ? `<a class=\"btn\" style=\"display:flex;align-items:center;justify-content:center;text-decoration:none\" href=\"${API}fbphoto?id=${p.id}\" download>Download the saved copy of the first photo</a>` : \"\"}` : \"\"}\n  </div>`;\n}\nfunction camPickerWire(p, busy) {\n  if (!$(\"#campick\")) return;\n  const live = p.state === \"published\";\n  let sel = null;\n  const act = async (body, confirmText, done) => {\n    if (confirmText && !confirm(confirmText)) return;\n    busy(true);\n    try { const r = await api(\"camera\", { id: p.id, version: p.version, ...body }); toast(r.image || done, r.image ? 9000 : 3500); state.post = null; await showPost(p.id); }\n    catch (e) { toast(e.message, 8000); busy(false); }\n  };\n  $(\"#cgrab\").onclick = () => act({ action: \"grab\" }, null, live ? \"Frame grabbed: select it below\" : \"Frame grabbed: this picture goes out\");\n  if ($(\"#clive\")) $(\"#clive\").onclick = () => act({ action: \"live\" }, null, (p.image || {}).camo ? \"Camera used: its live picture goes out\" : \"Live camera again\");\n  if ($(\"#cmap\")) $(\"#cmap\").onclick = () => act({ action: \"map\" }, null, \"The map goes out\");\n  document.querySelectorAll(\"#campick .grab\").forEach((b) => (b.onclick = () => {\n    if (!live) return act({ action: \"pick\", k: b.dataset.k }, null, \"Frame picked: this picture goes out\");\n    sel = b.dataset.k;\n    document.querySelectorAll(\"#campick .grab\").forEach((x) => x.classList.toggle(\"on\", x === b));\n    $(\"#cadd\").disabled = $(\"#cswap\").disabled = false;\n  }));\n  if (live) {\n    $(\"#cadd\").onclick = () => sel && act({ action: \"add\", k: sel }, \"Add this frame to the Facebook post as a second photo? The current photo stays first (a copy is saved first).\", \"Photo added\");\n    $(\"#cswap\").onclick = () => sel && act({ action: \"pick\", k: sel }, \"Replace the photo on Facebook with this frame? The current photo is removed from the post.\", \"Photo replaced\");\n    $(\"#caddmap\").onclick = () => act({ action: \"add\" }, \"Add the map to the Facebook post as a second photo? The current photo stays first (a copy is saved first).\", \"Map added\");\n  }\n}\n\nconst MODES = [[\"pin\", \"Pin\", \"Exact address or intersection: a pin at zoom 18.\"], [\"block\", \"Block\", \"A home: a soft circle on the block, no pin.\"], [\"road\", \"Road\", \"A road or interstate exit: a wider circle.\"], [\"mile\", \"MM\", \"Interstate mile marker: wide circle, zoom 14.5.\"], [\"town\", \"Town\", \"Town view, no marker.\"], [\"county\", \"County\", \"County view, no marker.\"], [\"pins\", \"Pins\", \"Storm posts: one map with a mark for each call, from the list of points below.\"]];\nasync function showFix(id) {\n  const p = (state.post = await api(\"post?id=\" + id));\n  setHeader(\"Fix details\", true, false);\n  const lines = String(p.text).split(\"\\n\");\n  const hd = parseHead(p.text);\n  const labelPart = hd.label, placePart = hd.place, locPart = hd.loc, datePart = hd.date;\n  const img = Object.assign({ e: \"\", l1: \"\", l2: \"\", l3: \"\", mode: \"town\", q: \"\", lat: \"\", lon: \"\", z: \"\", pts: \"\" }, p.image || {});\n  $(\"#main\").innerHTML = `\n    <img class=\"mapimg\" id=\"prev\" alt=\"Map preview\" src=\"${p.image ? imgSrc(p.image) : \"\"}\">\n    ${p.state === \"published\" ? `<div class=\"box small\">This post is live. Text changes go to Facebook when you save. A redrawn image is swapped on Facebook automatically for posts published since automatic swaps began; you'll see whether it was when you save. If it wasn't (older posts), tap <b>Download image</b>, then on Facebook edit the post, remove the old photo and add the new one.</div>\n    <a class=\"btn\" id=\"dl\" download=\"map.png\" style=\"display:flex;align-items:center;justify-content:center;text-decoration:none\" href=\"${p.image ? imgSrc(p.image) : \"#\"}\">Download image</a>` : \"\"}\n    <h2>Post header</h2>\n    <div class=\"small\">The first line of the post text, not the image. Fix it here when the location is wrong; Look up coordinates uses it when the search box is empty.</div>\n    <label>Label<input id=\"f_label\" value=\"${esc(labelPart || \"\")}\"></label>\n    <label>Town, county and state<input id=\"f_place\" value=\"${esc(placePart || \"\")}\"></label>\n    <label>Location line<input id=\"f_loc\" value=\"${esc(locPart || \"\")}\"></label>\n    <h2>Map image</h2>\n    ${noImages() ? `<div class=\"box small\">Images are off (IMAGE_MAP=none): posts go out as text only. The map point still has to be found before an auto-post publishes, so fix it here.</div>` : \"\"}\n    <div class=\"seg\" role=\"group\" aria-label=\"How the location is marked\">${MODES.map(([k, v]) => `<button data-m=\"${k}\" class=\"${img.mode === k ? \"on\" : \"\"}\">${v}</button>`).join(\"\")}</div>\n    <div class=\"small\" id=\"modehelp\"></div>\n    <label>Find this place (address, cross streets or town)<input id=\"f_q\" value=\"${esc(img.q)}\"></label>\n    <div class=\"row\"><label>Latitude<input id=\"f_lat\" inputmode=\"decimal\" value=\"${esc(img.lat)}\"></label><label>Longitude<input id=\"f_lon\" inputmode=\"decimal\" value=\"${esc(img.lon)}\"></label></div>\n    <div class=\"small\">Latitude and longitude, when filled, win over the search text (used for mile markers).</div>\n    <label id=\"ptsbox\">Storm map points (latitude,longitude; one after another with \";\" between, ~ after one = an area)<textarea id=\"f_pts\" rows=\"3\">${esc(img.pts)}</textarea></label>\n    <button class=\"btn\" id=\"lookup\">Look up coordinates</button>\n    <div id=\"lookres\"></div>\n    <label>Zoom (blank = default for the mode)<input id=\"f_z\" inputmode=\"decimal\" value=\"${esc(img.z)}\"></label>\n    <label>Image line 1<input id=\"f_l1\" value=\"${esc(img.l1)}\"></label>\n    <label>Image line 2<input id=\"f_l2\" value=\"${esc(img.l2)}\"></label>\n    <label>Image line 3<input id=\"f_l3\" value=\"${esc(img.l3)}\"></label>\n    ${p.cameras || img.cam ? `<label>Traffic camera<select id=\"f_cam\"><option value=\"auto\" ${img.cam !== \"off\" ? \"selected\" : \"\"}>${img.cam && img.cam !== \"off\" ? (img.camo ? \"Offered (map goes out): \" : \"Camera: \") + esc(img.camn || \"picked\") : \"Automatic: a camera next to the point, if there is one\"}</option>${img.camo && img.cam !== \"off\" ? `<option value=\"use\">Use the camera: ${esc(img.camn || \"offered\")}</option>` : \"\"}<option value=\"off\" ${img.cam === \"off\" ? \"selected\" : \"\"}>Off: always the map</option></select></label>\n    <div class=\"small\">The camera is picked again when you save (a new location can pick another or none). Its picture shows for the first hours, then the map.</div>` : \"\"}\n    <label style=\"flex-direction:row;align-items:center;justify-content:space-between;min-height:44px\">Attach the image<input type=\"checkbox\" id=\"f_img\" ${p.image ? \"checked\" : \"\"} style=\"width:22px;height:22px\"></label>\n    <button class=\"btn\" id=\"preview\">Preview map</button>\n    <div class=\"box\"><h2 style=\"margin:0\">Teach the bot this fix</h2>\n      <div class=\"small\">Saved as a correction the bot reads every run, like places.md. Example: heard \"GRACELAND\" on Lincoln County fire means Branchland.</div>\n      <label>Heard as<input id=\"c_heard\" placeholder=\"e.g. GRACELAND\"></label>\n      <label>Means<input id=\"c_means\" placeholder=\"e.g. Branchland (Lincoln County, WV)\"></label>\n      <label>Where it applies (optional)<input id=\"c_scope\" placeholder=\"e.g. Lincoln WV fire channels\"></label>\n    </div>\n    <button class=\"btn primary\" id=\"savefix\">Save and redraw</button>`;\n  let mode = img.mode;\n  const help = () => { $(\"#modehelp\").textContent = (MODES.find((x) => x[0] === mode) || [, , \"\"])[2]; $(\"#ptsbox\").style.display = mode === \"pins\" ? \"\" : \"none\"; };\n  help();\n  document.querySelectorAll(\".seg button\").forEach((b) => (b.onclick = () => { mode = b.dataset.m; document.querySelectorAll(\".seg button\").forEach((x) => x.classList.toggle(\"on\", x === b)); help(); }));\n  const curImage = () => {\n    if (!$(\"#f_img\").checked) return null;\n    const o = { e: img.e || (labelPart || \"\").trim().split(\" \")[0], l1: $(\"#f_l1\").value, l2: $(\"#f_l2\").value, l3: $(\"#f_l3\").value, mode, q: $(\"#f_q\").value, lat: $(\"#f_lat\").value, lon: $(\"#f_lon\").value, z: $(\"#f_z\").value };\n    if (mode === \"pins\") o.pts = $(\"#f_pts\").value;\n    // Camera: \"off\" keeps the map; automatic sends the saved camera back, so the Worker keeps it (and when it was\n    // picked) while it is still the right one, and picks again otherwise.\n    const camSel = $(\"#f_cam\") ? $(\"#f_cam\").value : null;\n    if (camSel === \"off\") o.cam = \"off\";\n    else if (img.cam && img.cam !== \"off\") Object.assign(o, { cam: img.cam, camn: img.camn || \"\", camc: img.camc || \"\", camt: camSel === \"use\" ? String(Math.floor(Date.now() / 60000)) : img.camt || \"\", camf: img.camf || \"\", camo: camSel === \"use\" ? \"\" : img.camo || \"\" });\n    for (const k of Object.keys(o)) if (!String(o[k]).trim()) delete o[k];\n    return o;\n  };\n  // Pasting \"38.23140376988755, -81.91326185060728\" (as Google Maps copies it) into Latitude, Longitude or\n  // \"Find this place\" splits it into both boxes.\n  const splitLatLon = (el) => {\n    const m = String(el.value).match(/^\\s*\\(?\\s*(-?\\d{1,2}(?:\\.\\d+)?)\\s*[,\\s]\\s*(-?\\d{1,3}(?:\\.\\d+)?)\\s*\\)?\\s*$/);\n    if (!m) return;\n    const lat = Number(m[1]), lon = Number(m[2]);\n    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return;\n    $(\"#f_lat\").value = lat.toFixed(6); $(\"#f_lon\").value = lon.toFixed(6);\n    if (el.id === \"f_q\") el.value = \"\";\n    if (mode === \"town\" || mode === \"county\") { mode = \"pin\"; document.querySelectorAll(\".seg button\").forEach((y) => y.classList.toggle(\"on\", y.dataset.m === \"pin\")); help(); }\n    toast(\"Latitude and longitude filled; tap Preview map\");\n  };\n  [\"#f_lat\", \"#f_lon\", \"#f_q\"].forEach((id) => $(id).addEventListener(\"input\", (e) => splitLatLon(e.target)));\n  // A new search text replaces the saved point: clear the coordinates so the map is looked up again.\n  $(\"#f_q\").addEventListener(\"input\", () => { if ($(\"#f_q\").value.trim()) { $(\"#f_lat\").value = \"\"; $(\"#f_lon\").value = \"\"; } });\n  $(\"#lookup\").onclick = async () => {\n    // Empty search box: look up the post's own location line and town instead.\n    let q = $(\"#f_q\").value.trim();\n    if (!q && $(\"#f_loc\").value.trim()) { q = [$(\"#f_loc\").value.trim(), $(\"#f_place\").value.trim()].filter(Boolean).join(\", \"); $(\"#f_q\").value = q; }\n    if (!q) { toast(\"Type the address in \\u201cFind this place\\u201d first.\"); return; }\n    const btn = $(\"#lookup\"); btn.disabled = true; btn.textContent = \"Looking up\\u2026\";\n    try {\n      const d = await api(\"geocode?q=\" + encodeURIComponent(q) + \"&l3=\" + encodeURIComponent($(\"#f_l3\").value));\n      const c = d.candidates || [];\n      $(\"#lookres\").innerHTML = c.length ? c.map((x, i) => `<div class=\"box small\"><b>${esc(x.source)}</b> ${x.inCounty === true ? \"\\u2705 in the county\" : x.inCounty === false ? \"\\u274c \" + esc(x.county || \"other county\") : \"county unknown\"}<br>${esc(x.name)}<br>${Number(x.lat).toFixed(5)}, ${Number(x.lon).toFixed(5)} <button class=\"btn\" data-use=\"${i}\">Use this</button></div>`).join(\"\") : `<div class=\"box small\">No source found that address.</div>`;\n      document.querySelectorAll(\"[data-use]\").forEach((b) => (b.onclick = () => {\n        const x = c[Number(b.dataset.use)];\n        $(\"#f_lat\").value = Number(x.lat).toFixed(5); $(\"#f_lon\").value = Number(x.lon).toFixed(5);\n        if (mode === \"town\" || mode === \"county\") { mode = \"pin\"; document.querySelectorAll(\".seg button\").forEach((y) => y.classList.toggle(\"on\", y.dataset.m === \"pin\")); help(); }\n        toast(\"Coordinates set; tap Preview map\");\n      }));\n    } catch (e) { toast(e.message, 8000); }\n    finally { btn.disabled = false; btn.textContent = \"Look up coordinates\"; }\n  };\n  $(\"#preview\").onclick = async () => {\n    const o = curImage();\n    if (!o) { toast(\"Turn on \\u201cAttach the image\\u201d first.\"); return; }\n    const btn = $(\"#preview\"); btn.disabled = true; btn.textContent = \"Drawing map\\u2026\"; $(\"#prev\").style.opacity = \".4\";\n    try {\n      const r = await fetch(imgSrc(o) + \"&t=\" + Date.now());\n      if (!r.ok) {\n        const t = await r.text(); let msg = t;\n        try { msg = JSON.parse(t).error || t; } catch {}\n        throw new Error(\"Couldn't draw the map: \" + String(msg).slice(0, 200));\n      }\n      const blob = await r.blob();\n      $(\"#prev\").src = URL.createObjectURL(blob);\n      if ($(\"#dl\")) $(\"#dl\").href = imgSrc(o);\n      toast(\"Preview updated\");\n    } catch (e) { toast(e.message, 8000); }\n    finally { btn.disabled = false; btn.textContent = \"Preview map\"; $(\"#prev\").style.opacity = \"1\"; }\n  };\n  $(\"#savefix\").onclick = async () => {\n    const newLines = buildHead({ one: hd.one, label: $(\"#f_label\").value, place: $(\"#f_place\").value, loc: $(\"#f_loc\").value, date: datePart }).concat(lines.slice(hd.n));\n    try {\n      const heard = $(\"#c_heard\").value.trim(), means = $(\"#c_means\").value.trim();\n      if (heard && means) await api(\"corrections\", { heard, means, scope: $(\"#c_scope\").value.trim() });\n      const sr = await api(\"save\", { id: p.id, version: p.version, text: newLines.join(\"\\n\"), image: curImage(), image_set: true });\n      toast(sr.image ? \"Saved: \" + sr.image : \"Saved\", sr.image ? 9000 : 3500); location.hash = \"#post-\" + p.id;\n    } catch (e) { toast(e.message, 6000); }\n  };\n}\n\nasync function showFixes() {\n  setHeader(\"Bot fixes\", false, true);\n  const r = await api(\"corrections\");\n  $(\"#main\").innerHTML = `<div class=\"box\"><h2 style=\"margin:0\">Add a fix</h2>\n      <label>Heard as<input id=\"c_heard\" placeholder=\"e.g. GRACELAND\"></label>\n      <label>Means<input id=\"c_means\" placeholder=\"e.g. Branchland (Lincoln County, WV)\"></label>\n      <label>Where it applies (optional)<input id=\"c_scope\"></label>\n      <button class=\"btn\" id=\"add\">Save fix</button></div>` +\n    ((r.corrections || []).map((c) => `<div class=\"card\" style=\"cursor:default\"><div class=\"meta\" style=\"flex:1\"><span class=\"title\">${esc(c.heard)} → ${esc(c.means)}</span><span class=\"small\">${esc(c.scope || \"everywhere\")} · added ${esc(c.created)}</span></div><button class=\"btn danger\" data-del=\"${c.id}\" style=\"height:44px\">Remove</button></div>`).join(\"\") || `<div class=\"empty\">No fixes saved yet.</div>`);\n  $(\"#add\").onclick = async () => { try { await api(\"corrections\", { heard: $(\"#c_heard\").value, means: $(\"#c_means\").value, scope: $(\"#c_scope\").value }); toast(\"Saved\"); showFixes(); } catch (e) { toast(e.message); } };\n  document.querySelectorAll(\"[data-del]\").forEach((b) => (b.onclick = async () => { if (!confirm(\"Remove this fix?\")) return; await api(\"corrections/delete\", { id: Number(b.dataset.del) }); showFixes(); }));\n}\n\n// RADIOS: what the Worker learned about each 🆔 radio ID, and the network map. Your choices win and are never relearned.\n// One sortable table row per radio; filters and sorting run in the page. The network map uses dropdowns of the\n// systems and talkgroups ThinLine lists (daily talkgroup check) plus any the Worker has heard.\nfunction radioRole(x) {\n  if (x.owner_state === \"ignored\") return \"ignored\";\n  if (x.owner_state === \"set\") return x.owner_role || \"unit\";\n  return x.learned_role || \"unsure\";\n}\nfunction radioLabel(x, unitLabels) {\n  if (x.owner_state === \"ignored\") return { t: \"(ignored)\", cls: \"small\" };\n  if (x.owner_state === \"set\") return { t: \"✔ \" + (x.owner_label || (x.owner_role === \"dispatch\" ? \"Dispatch\" : \"\")), cls: \"\" };\n  if (x.learned_role === \"dispatch\") return { t: \"~Dispatch\", cls: \"\" };\n  if (x.learned_role === \"unit\") return { t: \"~\" + x.learned_label + (unitLabels ? \"\" : \" (shadow)\"), cls: unitLabels ? \"\" : \"small\" };\n  return { t: \"\", cls: \"small\" };\n}\nasync function showRadios() {\n  setHeader(\"Radios\", false, true);\n  const rf = (state.rf = state.rf || { q: \"\", net: \"\", sys: \"\", tg: \"\", role: \"\", sort: \"heard\", dir: -1 });\n  const [r, ch] = await Promise.all([api(\"radios\"), state.rch ? Promise.resolve(state.rch) : api(\"radios/channels\").catch(() => ({ systems: [], talkgroups: [] }))]);\n  state.rch = ch;\n  const t = r.totals || {}, all = r.radios || [];\n  const sysName = new Map((ch.systems || []).map((s) => [String(s.ref), s.label]));\n  const tgName = new Map((ch.talkgroups || []).map((g) => [g.key, g.label]));\n  const ruleText = (rule) => { const [s, g] = rule.split(\"/\"); return `${esc(sysName.get(s) || \"System \" + s)} [${esc(s)}]` + (g ? ` / ${esc(tgName.get(rule) || \"talkgroup \" + g)} [${esc(g)}]` : \" (whole system)\"); };\n  const uniq = (xs) => [...new Set(xs.filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b)));\n  const nets = uniq(all.map((x) => x.network)), systems = uniq(all.map((x) => x.system));\n  const tgOpts = new Map();\n  // With a System picked, the Talkgroup filter lists only that system's talkgroups (and drops a choice from another system).\n  const sysRefs = new Set(rf.sys ? all.filter((x) => x.system === rf.sys).flatMap((x) => x.talkgroups.map((g) => g.tg.split(\"/\")[0])) : []);\n  for (const x of all) for (const g of x.talkgroups) if (!tgOpts.has(g.tg) && (!rf.sys || sysRefs.has(g.tg.split(\"/\")[0]))) tgOpts.set(g.tg, g.label || tgName.get(g.tg) || g.tg);\n  if (rf.tg && !tgOpts.has(rf.tg)) rf.tg = \"\";\n  const opt = (v, l, cur) => `<option value=\"${esc(v)}\" ${cur === v ? \"selected\" : \"\"}>${esc(l)}</option>`;\n  const sel = (id, label, cur, list) => `<select id=\"${id}\" aria-label=\"${label}\">${opt(\"\", label + \": all\", cur)}${list.map(([v, l]) => opt(v, l, cur)).join(\"\")}</select>`;\n  const COLS = [[\"unit_ref\", \"ID\"], [\"label\", \"Label\"], [\"role\", \"Role\"], [\"network\", \"Network\"], [\"system\", \"System\"], [\"tg\", \"Top talkgroup\"], [\"heard\", \"Heard\"], [\"last\", \"Last heard\"], [\"\", \"\"]];\n  const val = (x, c) => c === \"label\" ? radioLabel(x, r.unitLabels).t : c === \"role\" ? radioRole(x) : c === \"tg\" ? ((x.talkgroups[0] || {}).label || \"\") : c === \"last\" ? x.last_ms : c === \"unit_ref\" ? (Number(x.unit_ref) || x.unit_ref) : x[c];\n  let rows = all.filter((x) => (!rf.net || x.network === rf.net) && (!rf.sys || x.system === rf.sys) && (!rf.tg || x.talkgroups.some((g) => g.tg === rf.tg)) && (!rf.role || (rf.role === \"owner\" ? !!x.owner_state : radioRole(x) === rf.role)));\n  if (rf.q) { const q = rf.q.toLowerCase(); rows = rows.filter((x) => [x.unit_ref, x.network, x.system, x.learned_label, x.owner_label, ...x.talkgroups.map((g) => g.label)].some((v) => String(v || \"\").toLowerCase().includes(q))); }\n  rows.sort((a, b) => { const va = val(a, rf.sort), vb = val(b, rf.sort); return (typeof va === \"number\" && typeof vb === \"number\" ? va - vb : String(va ?? \"\").localeCompare(String(vb ?? \"\"))) * rf.dir; });\n  const shown = rows.slice(0, 500);\n  const act = (x, a, l, cls) => `<button class=\"rbtn ${cls || \"\"}\" data-k=\"${esc(x.k)}\" data-a=\"${a}\">${l}</button>`;\n  const tr = (x) => {\n    const lb = radioLabel(x, r.unitLabels), g = x.talkgroups[0];\n    const learnedTgs = x.learned_role === \"dispatch\" && !x.owner_state ? \" on \" + x.learned_tgs.map((tg) => (x.talkgroups.find((y) => y.tg === tg) || {}).label || tg).join(\", \") : \"\";\n    return `<tr title=\"${esc(x.talkgroups.map((y) => (y.label || y.tg) + \" ×\" + y.n).join(\" · \") + (x.says.length ? \" · says \" + x.says.join(\", \") : \"\"))}\">\n      <td><button class=\"rbtn rid\" data-lines=\"${esc(x.k)}\" title=\"Show this radio's transcripts\">${esc(x.unit_ref)} ▸</button></td><td class=\"${lb.cls}\">${esc(lb.t)}<span class=\"small\">${esc(learnedTgs)}</span></td><td>${esc(radioRole(x))}</td>\n      <td>${esc(x.network)}</td><td>${esc(x.system || \"\")}</td><td>${esc(g ? (g.label || g.tg) + \" ×\" + g.n : \"\")}</td><td style=\"text-align:right\">${x.heard}</td><td class=\"small\">${esc(x.last)}</td>\n      <td style=\"white-space:nowrap\">${!x.owner_state && x.learned_role ? act(x, \"confirm\", \"Confirm\") : \"\"}${act(x, \"rename\", \"Rename\")}${x.owner_state !== \"ignored\" ? act(x, \"ignore\", \"Ignore\", \"danger\") : \"\"}${x.owner_state ? act(x, \"reset\", \"Relearn\") : \"\"}</td></tr>`;\n  };\n  const sugg = (r.suggestions || []).map((s, i) => `<div class=\"small\" style=\"padding:8px 0;border-top:1px solid var(--line2)\"><b>${esc(s.from)}</b> and <b>${esc(s.into)}</b> share ${s.shared} radios (${s.examples.map(esc).join(\", \")}…). Heard on ${esc(s.from)}: ${s.talkgroups.map((g) => esc(g.label || g.tg)).join(\", \") || \"?\"}; on ${esc(s.into)}: ${(s.intoTalkgroups || []).map((g) => esc(g.label || g.tg)).join(\", \") || \"?\"}.\n      <button class=\"rbtn\" data-sugg=\"${i}\">Merge those talkgroups…</button></div>`).join(\"\");\n  const sysList = ch.systems || [];\n  const tgsOf = (sr) => (ch.talkgroups || []).filter((g) => g.key.split(\"/\")[0] === sr);\n  $(\"#main\").innerHTML = `\n    <div class=\"box\"><div class=\"small\">${r.on ? \"\" : \"<b>Learning is off (RADIO_LEARN=off).</b> \"}${t.radios || 0} radios · ${t.dispatch || 0} learned dispatch · ${t.units || 0} learned units · ${t.owner || 0} set by you.\n      \"~\" labels are learned: dispatch ones go to the bot, unit ones ${r.unitLabels ? \"too\" : \"stay here until RADIO_UNIT_LABELS=on\"}. Labels never appear in posts.</div></div>\n    <details class=\"box\" ${state.rmapOpen || !(r.networks || []).length ? \"open\" : \"\"} id=\"rmap\"><summary style=\"cursor:pointer;font-weight:600\">Network map (${(r.networks || []).length} rule${(r.networks || []).length === 1 ? \"\" : \"s\"})${(r.suggestions || []).length ? \" · \" + r.suggestions.length + \" suggestion(s)\" : \"\"}</summary>\n      <div class=\"small\">Radio IDs belong to the radio network, not the ThinLine system. Pick a system (and optionally one talkgroup) and give its network a name. A talkgroup rule beats a system rule; anything unmapped is its own network. Map first: a change restarts learning for those channels.${ch.fromThinLine ? \"\" : \" (Only systems the Worker has heard are listed until the daily talkgroup check runs.)\"}</div>\n      ${(r.networks || []).map((n) => `<div class=\"row\" style=\"gap:8px;align-items:center\"><span style=\"flex:1\">${ruleText(n.rule)} → <b>${esc(n.network)}</b></span><button class=\"rbtn danger\" data-rmnet=\"${esc(n.rule)}\">Remove</button></div>`).join(\"\")}\n      <div class=\"row\" style=\"gap:8px;flex-wrap:wrap\">\n        <select id=\"n_sys\" style=\"flex:2;min-width:180px\"><option value=\"\">System…</option>${sysList.map((s) => `<option value=\"${esc(s.ref)}\">${esc((s.label || \"System\") + \" [\" + s.ref + \"]\")}</option>`).join(\"\")}</select>\n        <select id=\"n_tg\" style=\"flex:2;min-width:180px\" disabled><option value=\"\">Whole system</option></select>\n        <input id=\"n_net\" list=\"n_nets\" placeholder=\"Network, e.g. WVSIRN\" style=\"flex:1;min-width:140px\"><datalist id=\"n_nets\">${uniq((r.networks || []).map((n) => n.network)).map((n) => `<option value=\"${esc(n)}\">`).join(\"\")}</datalist>\n        <button class=\"btn\" id=\"n_add\">Add</button></div>\n      ${sugg}</details>\n    <div class=\"row\" style=\"gap:8px;flex-wrap:wrap\">\n      <input id=\"rq\" placeholder=\"Search\" value=\"${esc(rf.q)}\" style=\"flex:1;min-width:140px\">\n      ${sel(\"rnet\", \"Network\", rf.net, nets.map((n) => [n, n]))}\n      ${sel(\"rsys\", \"System\", rf.sys, systems.map((n) => [n, n]))}\n      ${sel(\"rtg\", \"Talkgroup\", rf.tg, [...tgOpts].sort((a, b) => String(a[1]).localeCompare(String(b[1]))))}\n      ${sel(\"rrole\", \"Role\", rf.role, [[\"dispatch\", \"Dispatch\"], [\"unit\", \"Unit\"], [\"unsure\", \"Not sure yet\"], [\"ignored\", \"Ignored\"], [\"owner\", \"Set by you\"]])}\n    </div>\n    <div class=\"small\">${rows.length} of ${all.length} radios${rows.length > shown.length ? \" (first 500 shown)\" : \"\"}. Tap a column to sort; tap an ID for what that radio said; hover a row for all its talkgroups and the numbers it says.\n      <button class=\"rbtn\" id=\"rexp\">Download labels (CSV)</button><button class=\"rbtn\" id=\"rexpall\">…with learned</button></div>\n    <div class=\"rtable\"><table><thead><tr>${COLS.map(([c, l]) => c ? `<th data-sort=\"${c}\">${l}${rf.sort === c ? (rf.dir > 0 ? \" ▲\" : \" ▼\") : \"\"}</th>` : \"<th></th>\").join(\"\")}</tr></thead>\n      <tbody>${shown.map(tr).join(\"\") || `<tr><td colspan=\"9\" class=\"empty\">${all.length ? \"No radios match.\" : \"No radios yet. They appear a few minutes after traffic with radio IDs comes in.\"}</td></tr>`}</tbody></table></div>`;\n  $(\"#rmap\").ontoggle = () => { state.rmapOpen = $(\"#rmap\").open; };\n  // Transcripts: tap a radio ID to open its recent lines under its row (from the Worker's own saved batches).\n  document.querySelectorAll(\"[data-lines]\").forEach((b) => (b.onclick = async () => {\n    const trEl = b.closest(\"tr\"), next = trEl.nextElementSibling;\n    if (next && next.classList.contains(\"rlines\")) { next.remove(); b.textContent = b.textContent.replace(\"▾\", \"▸\"); return; }\n    b.disabled = true;\n    try {\n      const d = await api(\"radios/lines?k=\" + encodeURIComponent(b.dataset.lines));\n      const row = document.createElement(\"tr\"); row.className = \"rlines\";\n      row.innerHTML = `<td colspan=\"9\" style=\"white-space:normal;background:var(--card2)\">${(d.lines || []).map((l) => `<div style=\"padding:4px 0\"><span class=\"small\">${esc(l.when)} · ${esc(l.channel)}${l.kind === \"alert\" ? \" · alert\" : \"\"}</span><br>${esc(l.text)}</div>`).join(\"\") || `<div class=\"small\">No saved lines from this radio in the last ${d.keep_days} days (only alerts and radio batches the Worker saved are kept; short lines are left out of batches).</div>`}</td>`;\n      trEl.after(row); b.textContent = b.textContent.replace(\"▸\", \"▾\");\n    } catch (e) { toast(e.message, 6000); }\n    b.disabled = false;\n  }));\n  const dl = async (learned) => {\n    try {\n      const r2 = await fetch(API + \"radios/export\" + (learned ? \"?learned=1\" : \"\"), { headers: { \"X-Scribe\": \"1\" } });\n      if (!r2.ok) throw new Error(\"export failed (HTTP \" + r2.status + \")\");\n      const a = document.createElement(\"a\"); a.href = URL.createObjectURL(await r2.blob()); a.download = learned ? \"radio-labels-all.csv\" : \"radio-labels.csv\"; a.click();\n    } catch (e) { toast(e.message, 6000); }\n  };\n  $(\"#rexp\").onclick = () => dl(false); $(\"#rexpall\").onclick = () => dl(true);\n  $(\"#rq\").onchange = () => { rf.q = $(\"#rq\").value.trim(); showRadios(); };\n  for (const [id, key] of [[\"rnet\", \"net\"], [\"rsys\", \"sys\"], [\"rtg\", \"tg\"], [\"rrole\", \"role\"]]) $(\"#\" + id).onchange = () => { rf[key] = $(\"#\" + id).value; showRadios(); };\n  document.querySelectorAll(\"th[data-sort]\").forEach((th) => (th.onclick = () => { const c = th.dataset.sort; rf.dir = rf.sort === c ? -rf.dir : ([\"heard\", \"last\"].includes(c) ? -1 : 1); rf.sort = c; showRadios(); }));\n  $(\"#n_sys\").onchange = () => {\n    const sr = $(\"#n_sys\").value, list = sr ? tgsOf(sr) : [];\n    $(\"#n_tg\").innerHTML = `<option value=\"\">Whole system</option>` + list.map((g) => `<option value=\"${esc(g.key)}\">${esc((g.label || \"Talkgroup\") + \" [\" + g.key.split(\"/\")[1] + \"]\")}</option>`).join(\"\");\n    $(\"#n_tg\").disabled = !sr;\n  };\n  const net = async (body) => { try { await api(\"radios/network\", body); toast(\"Saved\"); showRadios(); } catch (e) { toast(e.message, 6000); } };\n  $(\"#n_add\").onclick = () => { const rule = $(\"#n_tg\").value || $(\"#n_sys\").value; if (!rule) return toast(\"Pick a system first\"); net({ rule, network: $(\"#n_net\").value.trim() }); };\n  document.querySelectorAll(\"[data-rmnet]\").forEach((b) => (b.onclick = () => { if (confirm(\"Remove this rule? Those channels go back to their own network and start learning again.\")) net({ rule: b.dataset.rmnet, remove: true }); }));\n  document.querySelectorAll(\"[data-sugg]\").forEach((b) => (b.onclick = async () => {\n    const s = r.suggestions[Number(b.dataset.sugg)];\n    const named = [s.into, s.from].find((n) => !n.startsWith(\"sys:\")) || \"\";\n    const name = prompt(\"Network these talkgroups share (e.g. WVSIRN). Only the talkgroups listed are mapped; add a whole-system rule yourself if the whole system is on it:\", named);\n    if (!name) return;\n    try {\n      for (const g of [...s.talkgroups, ...(s.intoTalkgroups || [])]) if (!(r.networks || []).some((n) => n.rule === g.tg && n.network === name)) await api(\"radios/network\", { rule: g.tg, network: name });\n      toast(\"Mapped\"); showRadios();\n    } catch (e) { toast(e.message, 6000); }\n  }));\n  document.querySelectorAll(\"[data-a]\").forEach((b) => (b.onclick = async () => {\n    const body = { k: b.dataset.k, action: b.dataset.a };\n    if (body.action === \"rename\") { const l = prompt(\"Unit or role for this radio (e.g. Medic 5, Engine 8, Dispatch). Never a person's name:\", \"\"); if (!l) return; body.label = l; }\n    try { await api(\"radios/set\", body); toast(\"Saved\"); showRadios(); } catch (e) { toast(e.message, 6000); }\n  }));\n}\n\nasync function showPrayers(quiet, refresh, scan) {\n  const r = await api(\"prayers\" + (refresh ? \"?refresh=1\" : scan ? \"?scan=\" + scan : \"\"));\n  const sig = JSON.stringify(r); if (quiet && sig === state.prSig) return; state.prSig = sig;\n  setHeader(\"Prayer meter\", false, true);\n  const pct = (x) => (x.c ? Math.round((100 * x.p) / x.c) + \"% of comments\" : \"no comments yet\");\n  const stat = (label, x) => `<div class=\"box\" style=\"flex:1;align-items:center;gap:2px\"><div class=\"small\">${label}</div><div style=\"font-size:30px;font-weight:700\">🙏 ${x.p}</div><div class=\"small\">${pct(x)}</div></div>`;\n  $(\"#main\").innerHTML = `\n    <div class=\"row\">${stat(\"Today\", r.today)}${stat(\"7 days\", r.week)}</div>\n    ${stat(\"All time\", r.all)}\n    <h2>Most prayed for</h2>\n    ${(r.top || []).map((t, i) => `<div class=\"card\" style=\"cursor:default\"><div class=\"meta\"><span class=\"kicker\">#${i + 1} · ${esc(t.when)}</span><span class=\"title\">${esc(t.title)}</span><span class=\"small\">🙏 ${t.prayers} of ${t.comments} comments</span></div></div>`).join(\"\") || `<div class=\"empty\">No prayers counted yet.</div>`}\n    <h2>Prayers per post, by call type</h2>\n    ${(r.types || []).map((t) => `<div class=\"ver\">${esc(t.type)} · 🙏 ${(t.prayers / t.posts).toFixed(1)} per post · ${t.posts} post${t.posts === 1 ? \"\" : \"s\"}</div>`).join(\"\") || `<div class=\"small\">Nothing yet.</div>`}\n    <div class=\"small\">Last checked ${esc(r.last || \"never\")}. Counts only, no names or comment text are kept.</div>\n    <button class=\"btn\" id=\"prnow\">Check now</button>\n    <div class=\"box small\">${!r.scan ? \"All time counts posts from the last few days until you scan the Page's older posts.\"\n      : r.scan.running ? `Scanning older posts: ${r.scan.posts} so far${r.scan.oldest ? \", back to \" + esc(r.scan.oldest) : \"\"}. About 25 posts a minute; this page updates on its own.`\n      : `Scanned ${r.scan.posts} posts${r.scan.oldest ? \", back to \" + esc(r.scan.oldest) : \"\"}.`}\n      ${r.scan && r.scan.running ? `<button class=\"btn\" id=\"prscan\" data-a=\"stop\">Stop scanning</button>` : `<button class=\"btn\" id=\"prscan\" data-a=\"start\">${r.scan ? \"Scan again\" : \"Count all past posts\"}</button>`}</div>`;\n  $(\"#prscan\").onclick = async () => { const a = $(\"#prscan\").dataset.a; if (a === \"start\" && !confirm(\"Count prayers on every older post? It runs in the background, about 25 posts a minute.\")) return; try { await showPrayers(false, false, a); toast(a === \"start\" ? \"Scan started\" : \"Scan stopped\"); } catch (e) { toast(e.message, 6000); } };\n  $(\"#prnow\").onclick = async () => { $(\"#prnow\").disabled = true; try { await showPrayers(false, true); toast(\"Counted\"); } catch (e) { toast(e.message, 6000); $(\"#prnow\").disabled = false; } };\n}\n\n// 📊 Post stats: averages per group (posts at least a day old) and each post's numbers. Read-only.\nasync function showStats(quiet, refresh) {\n  state.stBy = state.stBy || \"variant\"; state.stDays = state.stDays || 14;\n  const r = await api(`stats?by=${state.stBy}&days=${state.stDays}${refresh ? \"&refresh=1\" : \"\"}`);\n  const sig = JSON.stringify(r); if (quiet && sig === state.stSig) return; state.stSig = sig;\n  setHeader(\"Post stats\", false, true);\n  document.querySelector(\".wrap\").classList.add(\"wide\");\n  const n = (x, d) => (x == null ? \"–\" : d ? Number(x).toFixed(d) : Math.round(x).toLocaleString());\n  const opt = (v, l, cur) => `<option value=\"${v}\" ${String(cur) === String(v) ? \"selected\" : \"\"}>${l}</option>`;\n  const money = r.summary.some((g) => g.earnings_total != null);\n  $(\"#main\").innerHTML = `\n    <div class=\"row\" style=\"gap:8px;flex-wrap:wrap\">\n      <select id=\"stby\">${[[\"variant\", \"Image + link\"], [\"image\", \"Image\"], [\"link_comment\", \"Link placement\"], [\"type\", \"Call type\"], [\"hour\", \"Time of day\"], [\"day\", \"Day\"]].map(([v, l]) => opt(v, l, state.stBy)).join(\"\")}</select>\n      <select id=\"stdays\">${[7, 14, 30, 90].map((d) => opt(d, d + \" days\", state.stDays)).join(\"\")}</select>\n      <button class=\"btn\" id=\"stnow\" style=\"width:auto\">Check now</button>\n    </div>\n    <h2>Average per post (posts at least ${r.min_age_hours} h old)</h2>\n    <div class=\"rtable\"><table><thead><tr><th>Group</th><th>Posts</th><th>Reach</th><th>Median reach</th><th>Views</th><th>Reactions</th><th>Comments</th><th>Shares</th><th>Link clicks</th><th>Eng./100 reached</th>${money ? \"<th>Earnings</th>\" : \"\"}</tr></thead><tbody>\n      ${r.summary.map((g) => `<tr><td>${esc(g.group)}</td><td>${g.posts}</td><td>${n(g.avg.reach)}</td><td>${n(g.median_reach)}</td><td>${n(g.avg.views)}</td><td>${n(g.avg.reactions, 1)}</td><td>${n(g.avg.comments, 1)}</td><td>${n(g.avg.shares, 1)}</td><td>${n(g.avg.link_clicks, 1)}</td><td>${n(g.engagement_per_100_reached, 2)}</td>${money ? `<td>${n(g.earnings_total, 2)}</td>` : \"\"}</tr>`).join(\"\") || `<tr><td colspan=\"11\" class=\"empty\">No posts old enough yet.</td></tr>`}\n    </tbody></table></div>\n    <h2>Posts</h2>\n    <div class=\"rtable\"><table><thead><tr><th>Published</th><th>Post</th><th>Image</th><th>Link</th><th>Reach</th><th>Views</th><th>Reactions</th><th>Comments</th><th>Shares</th><th>Link clicks</th>${money ? \"<th>Earnings</th>\" : \"\"}</tr></thead><tbody>\n      ${r.posts.map((p) => `<tr title=\"${esc(p.error || \"checked \" + (p.checked || \"never\"))}\"><td>${esc(p.published)}</td><td><a href=\"#post-${p.id}\">${esc(p.title.slice(0, 60))}</a></td><td>${esc(p.image)}${p.variant === \"inferred\" ? \"*\" : \"\"}</td><td>${p.link_comment ? \"comment\" : \"post\"}</td><td>${n(p.reach)}</td><td>${n(p.views)}</td><td>${n(p.reactions)}</td><td>${n(p.comments)}</td><td>${n(p.shares)}</td><td>${n(p.link_clicks)}</td>${money ? `<td>${n(p.earnings, 2)}</td>` : \"\"}</tr>`).join(\"\") || `<tr><td colspan=\"11\" class=\"empty\">No stats yet. Posts are read every 15 minutes.</td></tr>`}\n    </tbody></table></div>\n    <div class=\"small\">Reach = unique viewers (post_total_media_view_unique), views = post_media_view. * = published before tracking, image read from the photo's shape. Earnings: ${esc(r.earnings)}.\n    Last check: ${r.last_check ? esc(r.last_check.at + \" · \" + r.last_check.read + \" read\" + (r.last_check.error ? \" · \" + r.last_check.error : \"\") + (r.last_check.skipped_metrics && r.last_check.skipped_metrics.length ? \" · skipped: \" + r.last_check.skipped_metrics.join(\", \") : \"\")) : \"none yet\"}.\n    Call type moves reach far more than the image does: compare formats within a call type before deciding.</div>`;\n  $(\"#stby\").onchange = (e) => { state.stBy = e.target.value; showStats(); };\n  $(\"#stdays\").onchange = (e) => { state.stDays = Number(e.target.value); showStats(); };\n  $(\"#stnow\").onclick = async () => { $(\"#stnow\").disabled = true; try { await showStats(false, true); toast(\"Checked\"); } catch (e) { toast(e.message, 6000); $(\"#stnow\").disabled = false; } };\n}\n\nasync function showLogs(quiet) {\n  setHeader(\"Run logs\", false, true);\n  const r = await api(\"runlogs\");\n  const sig = JSON.stringify(r.runlogs || []); if (quiet && sig === state.logSig) return; state.logSig = sig;\n  $(\"#main\").innerHTML = `<div class=\"log\"><a href=\"/review/setup\">⚙️ Setup check</a>: what's connected, what the ThinLine key can hear, and talkgroup changes.</div>` + ((r.runlogs || []).map((l) => `<div class=\"log\">${esc(l.text)}</div>`).join(\"\") || `<div class=\"empty\">No run logs yet.</div>`);\n}\nroute();\n</script>\n</body>\n</html>\n";

# Architecture

## Flow
1. **Ingest.** ThinLine Radio sends alerts to the Worker's webhook. A backup poller (`POLL=on`, every minute) reads TLR's transcripts API for alert keywords the webhook missed, and while an incident is active it saves the surrounding radio traffic as context batches (`CONTEXT=on`).
2. **Wake.** The Worker batches new items and fires the Claude scheduled task through its API trigger, at most every `WAKE_EVERY_MINUTES` (urgent words sooner). To save usage, `WAKE_FIXED_MINUTES` (e.g. 15) switches to fixed clock-slot runs instead: at most one run per slot, only when work is waiting, urgent alerts still within `WAKE_FIXED_URGENT_MINUTES` (default 3), and when a run ends with work that has already waited a whole slot (`WAKE_FIXED_CATCHUP_MINUTES`, default the slot length) the next run starts at once so a busy hour cannot build a growing backlog. Routine wakes can go to a cheaper light task. A run counts as in progress until its run log arrives. An urgent alert (structure fire, entrapment...) that arrives during a run starts a second, urgent run at once, which gets only the urgent alerts (`URGENT_RUN`). With a backup account set (`CLAUDE_FIRE_URL_BACKUP`), wakes switch to it when the main account refuses a wake or a woken run never reaches `get_work` within `RUN_START_MINUTES`.
3. **Agent run.** The task calls `get_work` on the scribe connector (MCP at `/mcp`), reads `CORE.md`, the profile's `RULES.md` and `local/`, and creates or updates drafts, tracking records and the storm tracker. It finishes with `runlog_write`.
4. **Review.** Drafts appear on `/review` (Cloudflare Access). The owner edits, publishes, holds or discards them. Scheduled auto-posts, when enabled, publish after a delay unless held.
5. **Publish.** The Worker posts to the Facebook Page (Graph API), or through Publer with `PUBLISHER=publer` (docs/PUBLISHING.md), and edits live posts as updates arrive. Discord and Pushover get notices.

## Storage
- **D1** (`DB`): alerts, context batches, incidents (tracking records), posts and their versions, run logs, corrections, storm tracker, prayer counts, learned radio IDs and the radio network map (the review page's Radios tab). Tables are created on first use; old alerts and batches are cleaned after `D1_KEEP_DAYS`.
- **Settings** (D1 `settings`, `settings_history`): values saved on the review page's ⚙️ Settings tab, laid over the Worker's variables on every request; secrets encrypted with `SETTINGS_KEY` (docs/SETTINGS.md). The built-in county list (`data/us-counties.csv`) is put into the Worker by `tools/build_worker.py`.
- **KV** (`SEEN`): poller cursors, wake timing, notice de-duplication.

## Safety
- The agent never publishes. Only the Worker publishes: on the owner's action, or a scheduled auto-post the rules allowed.
- Post versions: the owner's edits win. An agent update against an old version is refused and must be re-applied to the current text.
- Secrets are Worker secrets only.
- LOCKED categories in `CORE.md` cannot be turned on by local settings.

## Profiles
A profile is a `RULES.md` plus templates. The Worker and connector are the same for every profile; the profile decides what traffic matters and what the output looks like. `public-safety` is complete; `railroad` (train records, daily terminal digests and problem drafts, never published) is new and in testing. A railroad instance sets `CONTEXT=always` so ordinary traffic is kept without an alert (profiles/railroad/README.md lists its Worker settings).

## Tools
- `tools/fetch_roads.py`: builds road files from OpenStreetMap (roads, route names, intersections and road points with coordinates, interstate exits, addressed places), plus `local/roads/shapes/` (each road's shape) for `roadpoint.py`.
- `tools/fetch_milepoints.py`: KY, WV and OH. Writes `local/roads/mp/<county>-<st>.txt` from the state DOT map services (a point per route per whole mile), used for route mile marker map pins.
- `tools/fetch_interstates.py`: run after fetch_milepoints.py. Fills the interstate miles and half miles the DOT layer lacks, measured along the real road (Overture Maps shapes), into `local/roads/mp/interstates-<st>.txt`.
- `tools/roadpoint.py`: the point a given distance along a road ("about 2 miles up Ritter Hollow"), from `local/roads/shapes/`, for the map image; standard library only.
- `tools/roadmatch.py`: sound-alike road matching for garbled transcripts (consonant skeletons, weighted edits for radio and accent confusions, cross-road boost).
- `tools/fetch_channels.py`: lists every system and talkgroup the API key can see (ThinLine 26.12.01+ `/systems` and `/talkgroups`; recent calls on older servers, or a database export from `tools/talkgroups.sql`) and fills the refs in `local/channels.csv`.
- Connector tool `talkgroups` (Worker): the same lists live from ThinLine's `/systems` and `/talkgroups`, for an assistant setting up or checking `channels.csv`. Read-only; only what the API key's ThinLine user can hear.
- Connector tool `map_address` (Worker): looks an address, road or crossing of two roads the radio gave up on the map inside its county (through the image Worker's `/locate`). `post_create` uses the same lookup: a crash or fire about to be held over its location, or saved with none, must send the words heard (`heard`), and the hold is refused when the map has them. An address the county lacks is also tried in the bordering counties of the same state (house number, street and town must all match, in one county only); the answer then names that county (`other_county`).
- Worker talkgroup check: once a day it saves ThinLine's talkgroup list and reports new, renamed and removed talkgroups (Discord log channel, `/status`, `/review/setup`, the `talkgroups` tool). `TALKGROUP_CHECK=off` turns it off.
- `/review/setup` (Worker): one-page setup check behind the review sign-in, with a fix for every missing piece.
- `tools/build_worker.py`: inlines `worker/review.html` into `worker.js`.
- `tools/check_deploy.mjs`: pre-deploy check of a wrangler config (ids, bindings, cron, keep_vars, review page inlined); the build command of a GitHub auto-deploy.
- `tools/import_symbols.py`: turns a saved railfan wiki symbol page into `local/symbols/<railroad>.csv` for the railroad profile.

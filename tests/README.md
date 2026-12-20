# Worker smoke tests

`node tests/run-all.mjs` (Node 22.5 or newer) copies `worker/worker.js` here as `worker.mjs` and runs each test
against an in-memory D1 database and KV store. Facebook, Discord, Pushover and the Claude triggers are faked, so
nothing leaves your machine.

| Test | Covers |
|---|---|
| `run.mjs` | the scribe connector: get_work, claim, mark, incidents, run logs, single-flight wakes |
| `ctx.mjs` | the transcript poller and radio batches (late transcriptions, corrections) |
| `posts.mjs` | drafts, versions, owner edits winning, publish, supersede, pull back, review API |
| `junk.mjs` | the Whisper hallucination / junk filter |
| `prayers.mjs` | the prayer tracker, the all-time scan and the self-updating Discord message |
| `wake.mjs` | wake timing and the urgent-alert lane |
| `urgent.mjs` | which alert wording counts as urgent |
| `publer.mjs` | publishing through Publer: image upload job, publish job, post lookup, live updates, daily limit |
| `geocode.mjs` | image Worker geocoding: county check, Census backup, area fallback |
| `refs.mjs` | system/talkgroup refs and unit IDs in alert and radio-batch headers |
| `radios.mjs` | learned radio ID labels: dispatch per talkgroup, unit labels in shadow mode, owner choices, network map |
| `traffic.mjs` | the traffic_search connector tool: split numbers, same-channel neighbors, symbol candidates, SYMBOL_PATTERN |
| `camgrab.mjs` | the review page camera frame picker: grab/pick frames, auto grabs from the cron, the photos Facebook has, publish the exact frame, add a second photo to a live post (with a saved copy put back if Facebook drops the first) |
| `landmarkcam.mjs` | landmark cameras (CAMERA_LANDMARKS): a post naming a landmark gets that camera by name; used in the camera's state, only offered (map goes out) elsewhere, taken up from the review page |
| `reels.mjs` | incident reels (REEL_WORKER): the Reel box on published fire/crash posts, law channels refused, preselected lines, audio uploads, the incident JSON, cron status checks, the video with Range |
| `always.mjs` | `CONTEXT=always` (radio batches with no alert) and `CONTEXT_URGENT_WORDS` |

`node tests/serve.mjs` serves the review page with sample posts at http://localhost:8787/review to click through.
These are smoke tests: they print what happened and fail on crashes, not on every wrong value.

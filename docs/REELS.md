# Incident reels (optional)

A vertical captioned video (1080×1920, about 90 seconds or less) of the radio traffic for one **published fire or
crash post**: the dispatch, the size-up, under control, clearing. It is made on the review page's 🎬 Reel box and
**never posted by Scribe**: you watch it, download it and upload it to Facebook yourself.

The Worker doesn't render video. A separate **reel Worker**, bound to the main Worker as the service binding
`REEL_WORKER`, does that in a Cloudflare Container (ffmpeg, a video renderer, an AI model to pick clips and time
captions). With no `REEL_WORKER` binding the Reel box doesn't show.

## What the main Worker does

- Shows the Reel box on published posts whose header label matches `REEL_TYPES` (default
  `fire|crash|collision|wreck|extrication|entrapment|rollover`). Never on posts with LOCKED-topic, death,
  accidental-shooting or person-struck-by-a-train wording.
- Lists the post's radio lines from saved traffic (20 minutes before the post to 30 minutes after its last change, at
  most 6 hours; only the channels its tracking record names, when it names any). Saved traffic is kept
  `D1_KEEP_DAYS` days, so make a reel within that time.
- **Time and channels** (🔎 on the Reel box, `POST /review/api/reel/window`): set your own window (radio time, up to
  12 hours, within two days of the post) and turn channels on or off. Law channels are listed but always off. **Find
  calls** also pulls the window's calls from ThinLine `/transcripts` (systemRefs + talkgroupRefs of the channels that
  are on, `order=asc`, up to 600 calls, kept with the window), so a call the saved traffic missed, such as the official
  clearing after the incident timed out, can be picked; a pulled call that matches a saved line only lends it its call
  ID. Reset goes back to the post's own time and channels.
- Preselects the first dispatch, the first size-up, the first "under control" and the last clearing line. You pick
  2 to `REEL_MAX_CLIPS` (default 15, at most 20) spoken lines; tones don't count. Law channels (`REEL_LAW_CHANNELS`, a regular expression on the
  channel name; default matches PD, police, sheriff, SO, deputy, trooper, state police, patrol...) are never listed or used.
- **Audio:** with ThinLine's `GET /api/public/v1/calls/{id}/audio` (key with the **Audio** grant), each picked line's
  call is found again on `/transcripts` (same system/talkgroup ref, within the line's minute, closest transcript) and
  its WAV is fetched when you make the draft (or the first time you play the line on the Reel box). Each ticked line has
  a player and an editable transcript: the AI drafts captions from your fixed text.
- **Tones:** calls ThinLine alerted on keep their call ID. A tones-only alert (the tone-out, no speech) on the incident's
  channels, or up to 10 minutes before its first line, is listed as a 🔔 tones line and pre-ticked as the opening. It goes
  to the reel Worker as `incident.tones` (the AI never sees it) and is cut to about one tone set by default. Saved lines carry no call ID, so a line whose call can't be matched asks
  for a file. You can always add a file by hand instead (it wins over ThinLine's); `REEL_AUDIO=off` makes files the
  only way. `TLR_AUDIO_KEY` is used instead of `TLR_API_KEY` when set (a separate key with only the Audio grant).
- **Muting is the owner's call** (Mike 2026-12-20): the reel Worker marks names (a small model's list), house numbers,
  phone numbers, plates, dates of birth and spelled-out letters as suggestions and mutes them on the draft. The editor
  shows each clip's Whisper words with the muted ones in [brackets]: take brackets off to unmute, add them to mute any
  word. Render re-mutes from the clip's unmuted copy (`<clip>_o.wav`) at those words (`edits.clips[].mutes`). Unmuting a
  suggested name shows a warning. No clip is dropped for privacy any more: you review every reel before uploading.
- **Trim tool:** each clip has a waveform with drag handles, Play selection, and start/end at the playhead, so a long
  multi-department tone-out can be cut to the one tone set you want. Split at the playhead and remove a part to keep
  several parts of one clip (one tone set, then the dispatch voice): `edits.clips[].keeps`, 2 to 8 ranges, gaps cut out.
- **Make draft:** the reel Worker picks clips from your lines, writes captions and titles and mutes private details,
  then stops. **Edit:** listen to each muted clip, change the headline, badge, title, place and outcome, each clip's
  speaker and caption, untick a clip to leave it out, cut seconds off its start or end. **Render** makes the MP4
  from the draft with your edits; edit and render again as often as you like (every render starts from the draft,
  so cuts never stack). The cron checks running jobs every minute; the review page plays and downloads the MP4
  (`/review/api/reel/video?id=<post>`, Range requests supported).

Text variables (all optional): `REEL_AUDIO`, `TLR_AUDIO_KEY` (secret), `REEL_TYPES`, `REEL_LAW_CHANNELS`, `REEL_MAX_CLIPS`, `REEL_BRAND_NAME` (default
`PAGE_NAME`), `REEL_TAGLINE`, `REEL_CTA`, `REEL_FOOTER`.

## Reel Worker protocol

Any Worker that answers these routes can be the reel Worker. It should have no public address (no workers.dev, no
routes): only the service binding reaches it.

| Route | Does |
|---|---|
| `PUT /clips/<post>/<file>` | saves one clip's audio (`<file>` = `<line id>.<wav/mp3/m4a/ogg/opus/aac/flac>`, at most 15 MB) |
| `GET /clips/<post>` | `{clips: [{file, bytes, at}]}` |
| `POST /jobs` | `{id, post_id, incident, clips: [file...]}` makes a draft (ends in state `review`); `409` while another reel is being made |
| `GET /jobs/<id>/draft` | the draft `reel.json`: `hook, badge, title, place, outcome, clips: [{src, speaker, at, duration, words: [{text, start, end}]}]` |
| `GET /jobs/<id>/clip/<file>` | one muted draft clip (WAV) |
| `POST /jobs/<id>/render` | `{edits: {hook, badge, title, place, outcome, clips: [{src, keep, speaker, text, trim_start, trim_end}]}}` renders the draft with the edits |
| `GET /jobs/<id>` | `{state: queued/picking/muting/review/rendering/done/failed/skipped/lost, step, error, result: {hook, title, summary, clips}, scrub: [{muted: [...]} or {dropped: true, why}], bytes}` |
| `GET /jobs/<id>/reel.mp4` | the video, with Range support |

`incident` is the incident reel creator's input format: `title`, `nature`, `category`
(`fire` or `crashes`), `location`, `city`, `timezone`, `summary` (the post's body, no footer), `startedAt`,
`viewbox` (a small box around the post's map point, so the map can't land in another town), `tones: [{startedAt, audio, label}]` (tone-outs to add as clips of their own), `brand`
(`name`, `tagline`, `cta`, `footer`) and `transmissions: [{startedAt, transcript, audio}]` with `audio` = a clip file.

**The reel Worker must:** never publish anything; never render before `render` is called; mute private details in the audio and captions before rendering
(names, house and apartment numbers, phone numbers, dates of birth, plates, IDs), and fail closed (leave a clip out)
when it can't be sure they are gone.

The TSN instance's reel Worker (built on the TLR developer's incident reel creator) is private until that project has
a license.

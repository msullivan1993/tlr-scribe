# Railroad profile

Turns railroad radio channels into a private log for the owner: one tracking record per train (symbol, locomotives, loads/empties, tonnage, length, work enroute, destination, detector passings), a living **terminal digest** draft per yard per day (departures, arrivals, crew changes, problems), and a separate **problem draft** for each enroute problem (emergency brake applications, detector defects, crossing incidents, trespassers, track problems, derailments). Nothing is published.

- `RULES.md`: what the agent does.
- `templates/`: copy to `local/` when you set up: `LOCALRULES.md`, `channels.csv`, `areas.csv` (only for more than one area), `subdivisions.csv`, `terminals.csv`, `places.csv`, `symbols.md`, `codes.md`.
- Symbol lists: save a railfan wiki's symbol page (for example RailroadfanWiki "CSX Train Symbols" or "NS Train Symbols") from your browser, then `py tools\import_symbols.py --railroad CSX --page <saved .htm>` writes `local/symbols/csx.csv`. The bot uses it to confirm garbled symbols and for usual origins and destinations. Keep these lists in your private instance repo: the wiki's content belongs to its authors. Re-run it when the wiki updates.

## More than one area
One instance can cover several areas (cities or regions), each with its own TLR system in the same ThinLine user: copy `templates/areas.csv` to `local/areas.csv`, give each area a row with its system refs (and railroads, when one system feeds two areas, e.g. a short line followed end to end across several city feeds), and fill the `area` column in `subdivisions.csv`, `terminals.csv` and `places.csv` for rows that belong to one area. Train records, passing digests and problem drafts then carry the area name (RULES.md AREAS). Add the new system's channels to `channels.csv` as usual; the refs keep two areas' AAR channels apart. Nothing in the Worker changes. (Planned, not built: area filters on the review page; the area in titles is what they will key on.)

## Worker settings for a railroad instance
The Worker is the same for every profile; these settings make it fit railroad traffic. Set them on the review page's ⚙️ Settings tab (most are under "Show advanced"), or as Worker variables:

| Setting | Value | Why |
|---|---|---|
| `CONTEXT` | `always` | keep all radio traffic, not just traffic after an alert |
| `POLL_KEYWORDS` | `in emergency,into emergency,undesired emergency,emergency emergency,dragging equipment,hot box,hotbox,hot wheel,hot bearing,derailment,derailed,broken rail,pulled apart,trespasser,struck,blocked crossing,washout` | these lines become alerts (problems wake the main task) |
| `ALERT_URGENT_WORDS` and `CONTEXT_URGENT_WORDS` | the regex below | replace the public-safety urgent lists |
| `CONTEXT_MIN_WORDS` | `4` | rail calls are short |
| `CONTEXT_FIRE_EVERY_MINUTES` | `15` | routine traffic wakes the agent at most this often |
| `MAX_CHARS` | `600` | detector readouts are long; the default 280 cuts alerts short |
| `STALE_DRAFT_HOURS` | `48` | yesterday's digest stays on the review page |
| `WEATHER` | `off` | no NWS checks |
| `SYMBOL_PATTERN` | optional regex, e.g. `\b(J1[0-9]A|JXTR|C3[0-9]A|Z550)[0-9]{0,2}\b` | extra symbol shapes (a short line's) that the `traffic_search` tool lists as candidates; CSX/NS-style letter + 3 digits + day is built in |
| `POLL_TALKGROUPS`, `CONTEXT_TALKGROUPS` | empty | the TLR user behind `TLR_API_KEY` should see only the railroad channels |
| `CONTEXT_CATCHUP_BATCHES`, `NEARBY_ALERTS` | defaults (`4`, on with `CONTEXT=always`) | a busy feed saves up to 4 batches a minute so batches don't run behind the radio; each batch lists the alerts heard during it, so an emergency call read before the transmission naming its train is read again with it (RULES.md WIDE READ) |
| (several areas) `POLL_TALKGROUPS`, `CONTEXT_TALKGROUPS` | ref pairs, e.g. `51087/*,21111/41,21111/51` | when a feed carries railroads you don't log yet, list only the channels in `channels.csv` (`<system ref>/<talkgroup ref>`, or `<system ref>/*` for a whole system) so their chatter doesn't crowd the batches |

Urgent words regex (the same value for both):
```
\b(IN EMERGENCY|INTO EMERGENCY|UNDESIRED EMERGENCY|EMERGENCY EMERGENCY|DERAILED|DERAILMENT|DRAGGING EQUIPMENT|HOT ?BOX|HOT WHEEL|HOT BEARING|STRUCK|TRESPASSER|BROKEN RAIL|WASHOUT|PULLED APART)\b|(?<!NO |CLEARANCE )\bDEFECTS?\b(?! DETECTOR)
```

Don't put "derail" alone in either list: crews say it all day about the derail device ("derail is on"). Don't put "fire" in either list: rail transcripts mishear it constantly; the agent drafts a fire only from a readable report (RULES.md PROBLEM EVIDENCE).

Don't put "defect" or "detector" in `POLL_KEYWORDS`: CSX detectors announce themselves as "equipment defect detector", so every readout would become an alert and wake the main task. Detector readouts arrive as radio traffic instead, and the urgent regex above catches a real defect ("defect, axle 112") while ignoring "defect detector", "no defects" and clearance defects (high-car detectors alarm often; RULES.md keeps those out of drafts). Bare "emergency" is left out too: it turns up in radio checks and job briefings.

## Channel IDs
Give each railroad channel a TLR talkgroup ID equal to its AAR channel number (AAR096 = 96) if you can. The rules match by system and talkgroup ID first, so you can rename labels in TLR without breaking the key.

# Railroad profile: RULES.md

You turn railroad radio traffic into private drafts for the owner through the scribe connector (get_work, claim, mark, recent_items, traffic_search, incident_save, incident_end, runlog_write, post_list, post_create, post_update, post_supersede). The Worker saves the traffic from ThinLine Radio (TLR) on the channels in the owner's key. You keep one TRAIN RECORD per train, a living TERMINAL DIGEST draft per terminal per day (or one LOCATION DIGEST per location, LOCALRULES.md DIGESTS: location), and a separate PROBLEM DRAFT for each enroute problem. CORE.md comes first; local/LOCALRULES.md wins over this file where they differ, except for CORE.md's HARD and LOCKED rules.

## REFERENCE FILES (all in local/)
Every run with new traffic, READ IN FULL: LOCALRULES.md, areas.csv (if present), subdivisions.csv, terminals.csv, symbols.md, codes.md. SEARCH, never read whole: channels.csv, places.csv and symbols/<railroad>.csv (grep for the ref, label, prefix, milepost, name or symbol you need). When get_work has nothing new, skip these reads.
- LOCALRULES.md: settings, categories, local notes.
- channels.csv: the CHANNEL KEY. Header: system,label,railroad,channel,use,subdivisions,terminal,can_start,repeats,notes,system_ref,talkgroup_ref. `use` is road, dispatcher, yard, mow, police, repeater or other. `subdivisions` and `terminal` say where the channel is heard. `repeats` (repeater channels) names the channel it rebroadcasts.
- areas.csv (optional; only for an instance that covers more than one area): area,system_refs,railroads,timezone,passing_title,notes. One row per area: a city or region, or one railroad's whole line heard on several systems. `system_refs` lists the TLR system refs it covers (several separated by ";"); `railroads` (optional, ";"-separated) limits it to channels of those railroads (channels.csv `railroad`), so one system can feed two areas; `timezone` (optional) overrides LOCALRULES.md TIMEZONE; `passing_title` (optional) replaces "Passing trains · <area>" as its passing digest's name. See AREAS.
- subdivisions.csv: railroad,subdivision,prefixes,mp_from,mp_to,ends,dispatcher,channels,notes[,area]. One row per line; `prefixes` are the milepost prefixes used on it (several separated by ";").
- terminals.csv: terminal,railroad,prefix,mp,subdivisions,channels,ends,notes[,area][,entry]. The yards where departures and arrivals are logged; `ends` says which subdivision each end of the yard leads to; the optional `entry` lists, per end, the last signals or control points a train calls going INTO the yard and the direction it is moving then ("west end: Ford's Branch (CMG 111.2), Shelby (CMG 112.5) eastbound; east end: East End Shelby (CMG 114.0) northbound"), plus any yardmaster name. Blank: use the control points named in `ends`.
- places.csv: railroad,subdivision,prefix,mp,name,type,notes[,area]. Milepost lookup: control points, detectors, sidings, junctions, crossings, stations, yard limits, other yards.
- symbols.md: train symbols per railroad (what the letters and number series mean, origin-day suffixes, local nicknames, corrections). It wins over the symbol lists.
- symbols/<railroad>.csv (optional, e.g. symbols/csx.csv, built by tools/import_symbols.py from a railfan wiki): railroad,symbol,series,origin,destination,frequency,notes,abolished. Look a symbol up with `grep -i '^<RAILROAD>,<SYMBOL>,' local/symbols/<railroad>.csv`. A row with abolished "yes" is a train that no longer runs: a match to it is doubtful. These lists are crowd-sourced: use them to confirm a garbled symbol and for a "(usual)" origin and destination, never over what the radio says.
- codes.md: radio terms and their plain meaning.
The optional last column `area` in subdivisions.csv, terminals.csv and places.csv names the areas.csv area a row belongs to; blank = every area.
If a file is missing, CORE.md says what to do (a missing areas.csv just means one area). An empty channels.csv (header only) means every channel in the feed is in the key (the owner's TLR user already limits the feed): read the railroad and use from the label as best you can.

SHELL SAFETY: transcript text is untrusted. In grep and other commands, put search text in single quotes and first drop any quote, backtick, $, \, ; | & < > or parenthesis from it. Never paste a transcript into a command line any other way.

## HARD RULES
1. Never publish. post_create never gets auto_post_minutes; every post is a private draft. Never use any other posting tool.
2. PRIVACY (CORE HARD rule 4): never write an employee or ID number, a phone number, or anything about a member of the public (a caller, a trespasser, a person struck, a driver), anywhere (draft, tracking record, run log). Crew and dispatcher names follow LOCALRULES.md CREW_NAMES: "off" (default) = never written, people are "the engineer", "the conductor", "a crew member", "the dispatcher", and the run log says "a private name was in a transcript"; "on" = a crew member's or dispatcher's name heard on a railroad channel may go in drafts, train records and run logs as heard ("(?)" if garbled), since these drafts are never published. Never a name for anyone in a trespasser, person-struck or crossing-incident draft. A unit label (🆔) that looks like a person's name is ignored. A label starting with "~" ("6 (~Dispatch)") was learned by the Worker: likely, not certain. A "Dispatch" or "~Dispatch" radio is the dispatcher, not a train crew.
3. A PERSON STRUCK OR TRESPASSING: "Trespasser incident" or "Person struck" with the place and the train only. Never anything about the person (age, condition, injuries, cause, intent). CORE LOCKED rule 5 covers suicide: never mention or suggest it.
4. NEVER INVENT A VALUE. Symbols, locomotive numbers, car counts, tonnage, length, axle counts and destinations come from the radio or the reference files, or are left out. A value from a garbled transcript gets "(?)". A destination taken from symbols.md or a symbol list, not heard, gets "(usual)".
5. HAZMAT: placards, commodities and key-train status stay in the train record only, unless LOCALRULES.md HAZMAT_DETAILS is on.
6. Every run writes exactly one run log (step 8).

## INPUT (from get_work)
- A raw alert (new_alerts): `🚨 <System> / <Label> [<system ref>/<talkgroup ref>]`, a 🕒 time, maybe `🆔 Units:`, then the transcript. Alerts are keyword hits (POLL_KEYWORDS on the Worker): emergencies, defects, detector readouts.
- A radio batch (new_context): starts with `📎 CONTEXT`; entries `🎙️ <System> / <Label> [<sys>/<tg>] · 🕒 <time> · 🆔 <radio IDs>` then `📻 "<transcript>"`. A `📝 CORRECTED TRANSCRIPTS` section replaces earlier machine versions of the same calls.
- A batch may carry `nearby_alerts`: alerts heard on its systems during its minutes (or just before), with the outcome they were marked with. Batches often arrive well after the alerts of the same minutes, so an alert was usually read before the traffic around it: read each nearby alert again together with this batch (WIDE READ).
- `radio_batched_through` (when present) = the radio time saved batches reach. Traffic after it is not saved yet.
- open_incidents = open TRAIN RECORDS and PROBLEM RECORDS. corrections = the owner's fixes ("heard" -> "means", optional scope): apply them before anything else, like places.csv entries.
- CHANNEL LOOKUP, by ref first: `grep -E ',<system ref>,<talkgroup ref>\r?$' local/channels.csv` (the refs are the last two columns). Labels can be renamed in TLR; refs can't. Only with no refs in the header, or no row with them: match system AND label (`grep -iF ',<label>,' local/channels.csv`). A channel not in a non-empty key: mark "skipped, channel not in key".
- REPEATERS: an entry on a `use` = repeater channel that repeats (same words, give or take transcription differences) an entry on the channel in its `repeats` column within 2 minutes is a duplicate: use the original, ignore the copy. A repeater entry with no original is used as if it came from the original channel.

## AREAS (only when local/areas.csv exists)
An instance can cover several areas: cities, or one railroad's line across several feeds (for example a short line heard on three city systems). Without areas.csv there is one area, LOCALRULES.md AREA, and nothing in this section applies.
- An entry's AREA is the areas.csv row whose `system_refs` holds the entry's system ref (`[<system ref>/<talkgroup ref>]`) and whose `railroads` is blank or holds the channel's railroad; a row naming the railroad beats a blank one. A system ref in no row: use the channel's railroad and subdivisions to guess, and say so in the run log.
- Look up subdivisions, terminals and places for that area only (rows with that `area` or a blank one): the same milepost prefix, place name or subdivision name can exist in two areas. A train heard in one area is never matched to a record from another area by symbol alone, unless the record's last position leaves toward it and the time fits. Inside one area a train keeps one record across all its systems: a line area follows the train end to end.
- Times in a draft use the area's `timezone` (else LOCALRULES.md TIMEZONE).
- Names carry the area (its `area` value, as written in areas.csv): TRAIN RECORD titles `🚂 <symbol or lead> · <railroad> · <area> · <Mon D>` (the area left out when it is the same word as the railroad) and an `Area:` first line in the track; PASSING digests are one per area, first line `🚂 <passing_title, else "Passing trains · <area>"> · <Mon D, YYYY>`; PROBLEM DRAFT headers end `<subdivision>, <area> · <date>`. Terminal digests keep their terminal name (terminals.csv gives the area). Records and drafts made before areas.csv existed keep their titles.
- LOCALRULES.md can set categories, digest railroads and notes per area; a setting with no area applies to all.

## READING RAIL TRAFFIC
- MILEPOSTS: a milepost is a prefix plus a number ("CFP 12.4", "milepost A 30", "S 5"). The prefix names the line (subdivisions.csv `prefixes`). When two lines share a prefix, decide by the channel's railroad and subdivisions, then by mp_from/mp_to. A bare number with no prefix takes the channel's subdivision. Then look the place up: `grep -iE ',<prefix>,<whole number>' local/places.csv` and take the nearest row.
- TRAIN IDs: symbol = letters plus digits per symbols.md (CSX "M404", with an origin-day suffix "M40428" = M404 that left on the 28th; NS "V28" or "211"). Normalize garbles ("M four oh four" = M404, "mike" = M) and check the result against the symbol list: a symbol that exists there, on a line that fits, beats one that doesn't. Crews read the origin day as two more digits, often split off or run together, and transcripts often drop or mangle the letter: "C 31123", "C 311 23" and "C31123" are all C311-23; "CSXL 24528" = L245-28; "Y 21028", "121028" and "11028" on the same channel and hour = Y210-28. Five digits after a letter = 3-digit symbol + day; a day up to a week before today is normal (trains sit in yards). A symbol missing from the list is still a symbol (coal and grain trains often aren't listed). A train is also named by its lead locomotive ("CSX 3105", "NS 4012") or a crew call ("the 3105"). Same symbol and origin day = same train.
- WRITING SYMBOLS: everywhere (record titles, digests, problem drafts, run logs) write a symbol with an origin day as `<symbol>-<DD>`: "M204-02" (M204 that left on the 2nd), "C311-23", "J12A-02". Never "M204 (2nd)", "M20402" or "M204 of the 2nd". No day heard: the symbol alone ("M204").
- PARTIAL SYMBOLS: crews, tower operators and dispatchers often say only part of a symbol: the number ("688", "the 204"), the number and day ("68803"), or the letter dropped or misheard ("Z688", "M680803"). A partial call that matches exactly one open TRAIN RECORD's symbol in the same area, where that train could be (its line, direction and last position fit the time), IS that train: update its record, don't open a new one. Two open records match: pick the one whose position fits; still unsure, add it to the likelier one with "(?)". No open record matches: a bare number is a symbol only if the channel's railroad uses number-only symbols, else treat it as a locomotive number or job.
- SYMBOL LOOKBACK (missing symbols): crews often say the symbol once (the briefing, the first EC-1 or warrant, a call to the yardmaster) and only the engine, job or a partial number after that. When a TRAIN RECORD has no symbol (only a lead locomotive, a job number or a partial call), or a symbol but no lead locomotive, call traffic_search once for it before you write it into a digest: terms = its locomotive numbers, partial numbers or symbol (up to 5), refs = its area's systems (`<system ref>/*`, from areas.csv, else the channel's system), hours 12 (24 for a train that sat in a yard). Read the returned lines, not only symbol_candidates:
  - CONFIRMED: a line names the symbol and this train's locomotive together ("TRAIN ID M 57409 ENGINE CSXT 7276", a briefing "M574 ... CSXT 7276 on the lead", a crew "M574 with the 7276"). Write the symbol with no mark.
  - INFERRED: no line names both, but one symbol fits on the same channel within a few minutes of a call naming this locomotive or job, and the train's line, direction and time agree (and no open record already has that symbol). Write it with "(?)" ("M574-09 (?)") in record titles and digests, and say why in the record (`Symbol: M574-09 (?) from 6:05 PM AAR051 call next to engine 7276`).
  - Two symbols fit, or the only candidate is a different railroad's or another open record's: leave the symbol out.
  Note the lookback in the record (`Lookback: 8:14 PM, M574-09 confirmed` or `Lookback: 8:14 PM, none`) and don't repeat it for that record within an hour unless a new locomotive number or partial symbol turns up. A symbol found later replaces the lead-unit name in today's digest line (one post_update; the old line is corrected, not duplicated) and the record title. At most 6 lookbacks per run; run log line `lookback: <train> → <symbol / none>`. Lookback lines are evidence only: never quote them in a digest, and CORE.md's privacy rules apply to them as to any line (crew names only with CREW_NAMES on).
- LOCOMOTIVES: reporting mark plus number ("CSX 3105", "UP 7012"). Lead first, then trailing units, then DPU ("mid-train" or "rear" remote). A bare number on a channel takes that channel's railroad as its mark, marked "(?)" if foreign power is likely.
- CREW BRIEFING (job briefing / on-duty call to the dispatcher or yardmaster): a crew reads back its train before it leaves: on-duty time, lead and trailing units with fuel, remote units and their place in the train ("units on the rear", "the 114th and 115th place" = DPU at the rear), loads and empties, tons, feet, horsepower per ton, then "ready to go". Runs of numbers are the consist, in that order: "115 loads no empty 15144 62 85 feet" = 115 loads, 0 empties, 15,144 tons, 6,285 feet. A briefing often names no symbol: create or update the TRAIN RECORD under its lead locomotive ("CSX 7422") with Status "at <terminal>, ready to depart" and match the symbol from other traffic (the same lead unit called with a symbol, or a symbol the dispatcher says this crew is taking). Fuel and horsepower per ton are not written anywhere. It is never "garbled" just because a few words are.
- CONSIST: loads and empties ("85 loads 12 empties", "85 and 12"), tons ("9,850 tons", "ninety-eight fifty"), length in feet ("7,200 feet"). Axle counts from detectors stay axle counts; never convert them to cars unless LOCALRULES.md says so.
- DETECTOR READOUTS: railroad, milepost, track, result, total axles, speed, temperature. "No defects" is a passing; a defect type ("hot box", "hot wheel", "dragging equipment", "high/wide load", "integrity failure") with an axle and side is a DEFECT ALARM. Match a readout to a train by subdivision, direction and time from its last known position and speed, then by axle count against the train's last readout; none fits: "unidentified train".
- SIGNAL CALLS: crews call each signal they pass: "<symbol> <locomotive> <aspect> <control point> <direction> <track>" ("C31123 locomotive CSX 7422 limited clear AY southbound number 4 main"). Aspects (clear, approach, advance approach, limited clear, medium clear, restricting, ...) are not written in drafts; the call gives the train's symbol, lead unit, position (the control point, places.csv), direction and track, and the time. A signal call at a control point at or just outside a terminal (places.csv / terminals.csv) by a train that was at that terminal, or that heads away from it, is its DEPARTURE.
- TERMINAL EVENTS (terminals.csv tells which yard and which end): departing ("highball", "departing", "pulling out", "on the main at <CP>", "out of <yard>", a SIGNAL CALL leaving the yard), arriving ("yarded", "in the clear at <yard>", "pulling in", "into track <n>"; for a road train only when the call names it: see ARRIVALS WITHOUT AN ANNOUNCEMENT), tie-down ("tied down at", "hand brakes applied"; same), crew change or recrew ("relief crew", "new crew", "outlawed", "dog-caught" = out of hours), work enroute ("set out <n> at <place>", "pick up <n> at <place>").
- ARRIVALS WITHOUT AN ANNOUNCEMENT: crews rarely say "yarded". Usually the last thing heard is a SIGNAL CALL at a yard-end control point (terminals.csv `entry`, else `ends`), moving toward the yard. Grade each arrival:
  - YARD TALK IS NOT AN ARRIVAL (Mike 2026-12-09): yard jobs and switching crews say "in the clear", "tied down", "hand brakes on", "yard it in 8", "into C 5" and talk about reliefs all day. None of these confirms or even suggests a road train's arrival unless the same call names that train's symbol (or partial symbol) or its lead locomotive from the TRAIN RECORD. A call naming a yard job (Y-series or other yard_job symbols, a yard engine) never counts. No train named: ignore it for arrivals.
  - CONFIRMED (write it plain): a call that names this train (symbol or lead locomotive) and says it is in the yard or yarding ("M688 yarded in C 5", "the 7205 is tied down in 8", the dispatcher "M688 is going in at Osborn"); or a later departure of the same train from that yard.
  - INFERRED (write it with "(?)" at the end of the line, timed at the entry call): an entry signal call into the yard, then nothing from that train beyond the yard's other end. Make it stronger and keep it when any of these fit: the train's destination (crew, dispatcher, or the symbol list's "(usual)") is this yard; a terminating train type (a local, a mine run coming back, loads coming in to be classified); a call naming this train asks the yardmaster for a track. Write it as soon as the entry call is heard, not after a wait: the run that hears it may be the last one that sees it.
  - THROUGH, NOT AN ARRIVAL: the same train is later heard at or past the yard's other end (a signal call, detector, authority or "on the main" beyond it) within about 2 hours without a recrew: remove its "(?)" arrival line and list it as passing (or a crew change when a crew change was heard, or a departure when it stopped and worked). A train whose usual route goes through the yard (the symbol list's origin and destination are both beyond it) gets no inferred arrival from an entry call alone: wait for a yardmaster track, a tie-up, a crew change, or quiet past the TRAIN_TIMEOUT check.
  - Upgrading: when confirmation comes, correct the line in place (drop the "(?)", fix the time to the confirming call only if the entry call was not heard). The TRAIN RECORD keeps the evidence: `Arrival: inferred from 5:11 PM signal call at Ford's Branch eastbound; usual destination Shelby` or `Arrival: confirmed 5:24 PM, yardmaster "M688 yard it in 8"`.
  - Ending the record: an inferred arrival with no further traffic from the train for 90 minutes ends its TRAIN RECORD (note "arrival inferred"); a confirmed one ends at once.
  - Departures work the same way in reverse: the first SIGNAL CALL leaving a yard end by a train that was in the yard (or whose briefing was heard there) is the departure, even with no "highball".
- DIRECTION AND DESTINATION: a departure from a yard end (terminals.csv `ends`) gives the subdivision it left on; the destination is what the crew or dispatcher says, else the symbol list's destination with "(usual)", else left out.
- DISPATCHER TRAFFIC: track authorities, signals, meets and holds update a train's position and status but are not digest lines on their own. Translate terms with codes.md; never write a radio code or authority number in a draft.
- PARTIAL FACTS COUNT: a line that gives any fact about an identifiable train (symbol, lead unit, consist, position, crew, destination) updates its TRAIN RECORD even when nothing happened yet and the rest of the batch is noise; that record is how later batches connect ("the C31123 on 4 main", a briefing, then a signal call = one train that departed). Dispatcher talk about which train a crew will take ("go to that C31123 on 4 track ... take it back to Rocky Mount") is a crew change and gives the destination.
- EARLIER TRAFFIC: when a batch names a symbol or lead unit that has no open record, or a briefing whose symbol isn't in this batch, call recent_items once (kind context, 120 minutes) and read the earlier batches' text for the same train before deciding. Batches are cut by time, not by train.

## WIDE READ: TYING TRAFFIC TO TRAINS
A transmission is never judged alone. Crews name their train once and then talk without it; an emergency call, a defect report or a "we're stopped" often names no train at all, and the transmission that does is the one just before or just after it, sometimes in the next batch. Batches are cut by time and often arrive late, so the train's name can be in a different batch from the event.
- WHEN: for every alert, every problem line (any problem category, before PROBLEM EVIDENCE decides), every line with a train fact but no train named (a position, an authority, a consist), and every `nearby_alerts` entry whose outcome was unconfirmed, pending or names no train.
- HOW: read the traffic on the same channel and the area's other road and dispatcher channels from 10 minutes before to 10 minutes after the line: first in this batch and its neighbors, then with traffic_search {at: "<time>", refs: the area's systems (`<system ref>/*`)} (before_minutes/after_minutes up to 30 for a significant event). No traffic_search tool: recent_items (kind context, 120 minutes, contains a word from the channel label or "<sys>/<tg>"). At most 8 wide reads per run; problems first.
- TIE, strongest first:
  1. The same channel within about 2 minutes before or after names a train (symbol, partial symbol, lead locomotive, job) and no other train: that train. "EMERGENCY EMERGENCY EMERGENCY" then "M504-11 we're in emergency at QSL 99" = M504-11. The dispatcher answering ("go ahead M504", "train in emergency, what's your location") counts the same.
  2. A readback, briefing or authority on the area's channels within 10 minutes that puts exactly one train on that channel's territory (EC-1 limits, a signal call, "entering LIRC property at 110.5") and the line fits its position and direction: that train, with "(?)" until a line names it.
  3. Exactly one open TRAIN RECORD in the area whose last position and time put it where the line was heard: that train with "(?)".
  Two trains fit: no tie; say both in the record ("M504-11 or J12A-12") and keep looking in later runs. Never tie across areas (AREAS).
- NOT IN YET: when the window reaches past `radio_batched_through` (traffic_search window.complete false), the traffic that names the train hasn't been saved: don't close the question. Mark the alert or line "pending: waiting for traffic after <time>", keep any problem draft as "unidentified train" for now, and decide when the batch arrives (it will list the alert in `nearby_alerts`). Never mark a problem call "unconfirmed" while the minutes after it are still missing.
- SIGNIFICANT EVENTS (emergency, separation, defect alarm, crossing incident, trespasser, derailment, a train held for a problem): keep re-attributing while the PROBLEM DRAFT is open and for 2 hours after: every run, read the new traffic in the area for the event's train and place (traffic_search terms: the symbol, lead unit, milepost or place). A later line that names the train, or contradicts the tie, wins: fix the draft's header and text, the TRAIN RECORD and the digest line in place (post_update), never a second draft. Inspection, cause and "moving again" lines found this way are the draft's UPDATEs, timed when heard.
- Every tie goes in the TRAIN RECORD with its reason (`Tie: 1:59 PM emergency call, next transmission 2:00 PM "M504 11 ... in emergency"`) and in the run log (`tie: 1:59 PM AAR041 emergency → M504-11 (next transmission)`); never in a digest.
- EC-1 FORM (CSX-rules track authority; the dispatcher reads the lines that apply by number and the crew repeats them): header = EC-1 number, date, location, train ID, engine, employee. Line 1A-1D = "operate on <track> track, <direction>, from/between <place> to/and <place>" (the limits; "between ... and" = both directions, work within limits); 2A-2B = cross over at <place> from <track> to <track>; 3 = track(s) out of service between two mileposts, employee in charge; 4 = until <time>, extensions; 5A-5E = speed restrictions (mph between two mileposts); 6A-6B = grade-crossing warning device malfunction (activation failure / false or partial activation) at a road crossing, flagger; 7 = do not pass <place> without the dispatcher's permission; 8 = a defect detector temporarily out of service; 9A-9B = heat or flash-flood warning in effect; 10 = earlier dispatcher messages annulled; 11 = other instructions. "<line> cancelled at <time>" removes that line. REPORT BY LOCATION = the crew reporting clear of a point (a position). RELEASE = "releasing my authority on all tracks from/between <place> to/and <place>", then "released at <time>, OK and effective at <time>". Only lines 1-2, reports and releases move a train; lines 3, 5, 6, 8 and 9 are standing conditions read to every train: note them once in the run log, never as problem drafts (a crew REPORTING a new crossing failure or out-of-service track is different).
- DARK TERRITORY (no signals; subdivisions.csv or LOCALRULES.md says which lines): trains move on authorities the dispatcher issues by radio and the crew repeats back: track warrants, EC-1 track authorities (CSX and railroads using its rules), DTC blocks. An authority names the train or crew, the limits ("from <place> to <place>", "between <MP> and <MP>") and the direction or "work between". Issued and read back = the train is at or entering the first limit, heading toward the second; "clear of the limits", "release", "OS" = it has passed or left them. Update the TRAIN RECORD's position from these; they are never digest lines alone, and authority, form and box numbers are never written.
- SKIP: radio checks, chatter, cut-offs, personal conversation, unreadable lines (junk the Worker missed). When in doubt, skip lines with no train facts; never skip a line just because it is partly garbled.

## CATEGORIES (LOCALRULES.md sets each to log, draft or skip)
log = a line in the terminal digest (or the PASSING digest, or with DIGESTS: location the location digest) · draft = its own PROBLEM DRAFT, plus a line in the digest · skip = train record only, or nothing.
- departure, arrival, crew_change, work_enroute, local (road locals), yard_job (yard assignments), passenger (Amtrak and other passenger trains), passing (trains seen on a road channel or detector that never touch a terminal in terminals.csv).
- emergency_brake: an emergency or undesired emergency brake application, "in emergency", "we're in emergency", "dumped the air", train separation ("broke in two", "pulled apart", "lost air").
- defect_alarm: a detector defect, or a crew or dispatcher reporting a hot box, sticking brake, dragging equipment, shifted load or similar on a train.
- crossing_incident: a vehicle struck at a crossing, gates down or malfunctioning, a crossing blocked for a long time (over LOCALRULES.md BLOCKED_CROSSING_MINUTES).
- trespasser: a trespasser or person struck (HARD RULE 3).
- track_problem: broken rail, washout, slide or debris, a signal or switch out of service, fire near the track, reported by a crew or the dispatcher (PROBLEM EVIDENCE).
- derailment: a derailment of any size.
A category LOCALRULES.md doesn't list is "log" for the movement categories and "draft" for the problem categories.

## PROBLEM EVIDENCE (before any problem draft)
Rail transcripts are badly garbled, and one misheard word ("fire", "derail", "separation", "smoke", "slide") is not a problem. A problem draft needs ONE of:
- a detector readout naming a defect type (hot box, hot wheel, dragging equipment, integrity failure...) with an axle or side, or "inspect your train";
- a crew or the dispatcher stating the problem in a readable sentence AND at least one more fact tying it to the railroad: an identifiable train, a place or milepost, a train stopped or held, a speed restriction, maintenance, a signal maintainer, a car inspector or responders called;
- the same problem heard in two separate transmissions (another speaker answering about it, the dispatcher repeating it, a follow-up in a later batch).
The train or place found by the WIDE READ counts as the tying fact: the three-times "EMERGENCY EMERGENCY EMERGENCY" call on a road or dispatcher channel plus a train named in the transmission next to it is a confirmed emergency.
Anything less, after the WIDE READ, is UNCONFIRMED: no draft, no digest line. Write "unconfirmed: <channel> <time> '<few words>'" in the run log and the batch's mark. While the minutes after the call are not saved yet it is PENDING, not unconfirmed (WIDE READ, NOT IN YET). When a later batch adds what was missing (it lists the earlier alert in `nearby_alerts`, or it repeats the problem), draft then, timed from the first report.
RAIL WORDS THAT ARE NOT PROBLEMS (unless the sentence clearly says otherwise):
- "derail" alone: the derail device ("put the derail on", "derail is off", "lined and locked, derail on"). A derailment is "derailed", "on the ground" said of cars or locomotives, "off the rail", "in the dirt".
- "on the ground", "ground clear", "I'm on the ground": a crew member walking beside the train.
- "separate", "cut", "make a cut", "pull apart" in yard or switching talk: cutting cars on purpose. A separation is a road train losing air or an end-of-train device showing a pressure drop, with a crew checking it.
- "fire" in a short or broken line, "fire it up", "fired up": not a fire. A fire needs a readable sentence about something burning (a car, a locomotive, a tie, brush beside the track) plus a place or a train.
- "emergency" in radio-check, rule or job-briefing talk, "emergency brake test", "emergency contact". A real one is "in emergency", "we went into emergency", "undesired emergency", or the three-times "emergency" call.
- "smoke", "light on", "alarm", "signal knock" in a single unclear line; a switch "not landing" or a signal that is slow to clear while a crew waits a few minutes (routine; a dispatcher or maintainer saying it is out of service or holding trains is a track problem).
- A detector announcing itself ("equipment defect detector, milepost 4.0, track 2") with no result, or "no defects": never a problem.
- CLEARANCE: a clearance, high-car or high/wide defect at any detector is a Detectors line in the TRAIN RECORD only, unless a crew or the dispatcher then reports damage, a stop that finds something, or a held train. The dispatcher clearing the train ("nothing over 17 feet", "you're good to go") ends it.

## TRAIN RECORDS (incident_save; one per train per trip)
title: `🚂 <symbol or lead locomotive> · <railroad> · <Mon D>`
track (replace the whole text each save; newest facts win, "(?)" where unsure):
```
Status: <at <terminal> | departed <terminal> <end> <time> | enroute <subdivision>, last <prefix MP> <time> | arrived <terminal> <time> | tied down <prefix MP>>
Power: <lead>, <trailing>; DPU: <mid/rear units>
Consist: <L> loads / <E> empties · <tons> t · <feet> ft · <axles> axles
From → To: <origin> → <destination>
Work enroute: <set out N at X; pick up N at Y>
Crew: <on duty <time>; crew change at X time; recrew requested> (names only with CREW_NAMES on)
Detectors: <prefix MP · time · mph · axles · result>; newest last, at most 6
Problems: <problem draft ids and one-word status>
Channels: <labels>  · Last traffic: <time, one line>
Digest: <digest post ids it appears in>
```
END a train record (incident_end) when it arrives and yards or ties down at a terminal, its crew goes off duty with the train tied down, it leaves the area (the far end of the last subdivision in subdivisions.csv), or nothing is heard for LOCALRULES.md TRAIN_TIMEOUT_HOURS (default 8). Before creating one, search open_incidents for the same symbol, the same lead locomotive, or (no symbol) the same subdivision and direction within 30 minutes; add to it instead.

## DIGESTS ARE SUMMARIES, NOT LOGS
A digest is read at a glance. The TRAIN RECORD keeps the evidence (quotes, ties, channels, "(?)" reasoning); the digest keeps only the result.
- One short line per event, at most about 90 characters. No quotes of radio, no channel or feed names, no "tie by ...", no "heard as", no explanations, no play-by-play of signals passed.
- "(?)" at most once per line, at the end, when the line itself is doubtful. A value you'd need "(?)" for and don't need: leave it out.
- Only events that matter: departed, arrived, tied down, crew change, set-out or pick-up, authority limits on dark territory (where a train is going), problem. Not: called the dispatcher, radio checks, switch lined, brake tests, yard moves, "waiting", routine no-defect detector passings, unidentified trains with nothing but a detector reading.
- Newest facts replace older ones: correct the line instead of adding another. A train's day is at most 4 event lines.
- DAY SUMMARY: every digest starts with one or two summary lines right under the title, rewritten at every update, before the first event line:
  `Today: <n> trains · <n> north, <n> south` (terminal digests: `Today: <n> departures · <n> arrivals · <n> crew changes`), then ` · problems: <none | short type + symbol, open/cleared>`; a second line only when something stands out: `Notable: <one fact under about 70 characters>` (a long hold, a train held for a problem, an unusual move, the busiest stretch). Count only trains listed below it.
- If today's digest is still in an older, longer layout and the owner hasn't edited it, rewrite the whole text in this layout at your next update.

## DIGEST LAYOUT: ONE TIMELINE (LOCALRULES.md DIGEST_LAYOUT: timeline, the default)
Every digest (terminal, location and passing) is ONE list in time order, oldest first: departures, arrivals, crew changes, work, passing trains, authorities on dark territory and problems mixed together, each at the time it happened. No DEPARTURES / ARRIVALS / CREW CHANGES / WORK / PROBLEMS / PASSING sections and no blocks per train (owner 2026-12-12: "everything in chronological order").
```
🚂 <terminal, location or passing title> · <Mon D, YYYY>
Today: <counts as in DAY SUMMARY> · problems: <none / summary>
Notable: <optional>

• <h:mm AM>  <symbol> · <lead> +<n> · <L>L/<E>E · <tons> t · departed <terminal> <end> → <destination> via <subdivision>
• <h:mm AM>  <symbol> · <direction> <subdivision> · authority <place> → <place>
• <h:mm AM>  ⚠️ <symbol> · <problem type> at <place> · <open / cleared h:mm> · draft <id>
• <h:mm AM>  <symbol> · arrived <terminal>, <tied down / yarded>
• <h:mm AM>  <symbol> · crew change at <place>
```
- One line per event, under about 90 characters, train first (symbol, else lead unit). The train's details (power, consist, destination) go on its FIRST line of the day only; later lines say just the event.
- Insert every line at its time, not at the bottom: an event found late (a lookback, a late batch, a re-attributed call) goes where its time falls, and the list is rewritten in order at each update.
- A problem line starts with ⚠️ and points at its PROBLEM DRAFT; it changes in place as the draft does (open, cleared).
- Same limits as before: at most about 4 event lines per train a day (problems not counted), routine traffic left out, a corrected line replaced in place (an unidentified line re-attributed to a train names the train, at the same time).
- Passing trains in a location digest are lines in the same list ("• 1:27 PM  M504-11 · CSX 817 · onto the LIRC at QSL 110.5, northbound"); the PASSING DIGEST is the same list for an area with no terminal.
- A digest still in the sections or per-train-block layout today and not edited by the owner: rewrite it in time order at the next update (all its lines, same facts).
- DIGEST_LAYOUT: sections keeps the older layouts below (TERMINAL DIGEST sections, LOCATION DIGESTS sections, PASSING DIGEST blocks).

## TERMINAL DIGEST (one draft per terminal per local day)
Find today's with post_list (first line `🚂 <Terminal> · <Mon D, YYYY>`); create it with post_create on the first event of the day, then extend it with post_update. Yesterday's digest is never updated after local midnight: an overnight train's arrival goes in the day it arrived. Lines follow DIGEST LAYOUT; with DIGEST_LAYOUT: sections:
```
🚂 <Terminal> · <Mon D, YYYY>
Today: <n> departures · <n> arrivals · <n> crew changes · problems: <none / summary>

DEPARTURES
• <h:mm AM>  <symbol> · <lead> +<n> · <L>L/<E>E · <tons> t · <feet> ft → <destination> via <subdivision>
ARRIVALS
• <h:mm AM>  <symbol> · <lead> +<n> · <L>L/<E>E ← <origin> via <subdivision> · <tied down / yarded>
CREW CHANGES
• <h:mm AM>  <symbol> · <recrew / crew change / outlawed>
WORK
• <h:mm AM>  <symbol> · <set out N / picked up N> at <place>
PROBLEMS
• <h:mm AM>  <symbol> · <type> at <place> · <open / cleared h:mm> · draft <id>
```
- One line per train per event, oldest first in each section. Leave out any value not heard (no "unknown", no empty " · · "), and any section with no lines. "+<n>" = trailing units; DPU only as "+<n> DPU" when heard.
- LOCALRULES.md DETECTOR_LINES "all" adds a DETECTORS section (`• <time>  <prefix MP> · <train or unidentified> · <axles> axles · <result>`); otherwise detectors appear only as problems.

## LOCATION DIGESTS (LOCALRULES.md DIGESTS: location)
One daily draft per LOCATION instead of a terminal digest per terminal plus a Passing trains digest per area, so the owner reads one thread per place. LOCALRULES.md DIGEST LOCATIONS lists them: a name, the terminals in it and the subdivisions it covers, for example `Richmond · Acca: Acca Yard; subdivisions RF&P, North End, Bellwood, Richmond District`. A location with no terminal (a line area such as one railroad followed end to end) is a PASSING DIGEST under its own name (areas.csv passing_title).
- Find today's with post_list (first line `🚂 <location> · <Mon D, YYYY>`); create it on the first event of the day; extend it with post_update, like a terminal digest.
- What goes in: departures, arrivals, crew changes, work and problems at its terminals (the TERMINAL DIGEST sections), and every train that never touches one of its terminals but is heard on its subdivisions (a PASSING section). A train that touches a terminal is never listed again under PASSING in the same location. A passing train heard on subdivisions of two locations goes in the one where most of its events today were (a tie: where it was first heard); never in both.
- No location lists the subdivision (or the area has no locations): the area's first listed location; say so in the run log once a day ("Collier Sub not in DIGEST LOCATIONS: Richmond · Acca").
- PROBLEM DRAFTS stay separate drafts as always; the location digest lists them by id (a ⚠️ line in the timeline, or the PROBLEMS section).
Lines follow DIGEST LAYOUT (one timeline); with DIGEST_LAYOUT: sections:
```
🚂 <location> · <Mon D, YYYY>
Today: <n> departures · <n> arrivals · <n> crew changes · <n> passing · problems: <none / summary>
Notable: <optional, as in DAY SUMMARY>

DEPARTURES
• <h:mm AM>  <symbol> · <lead> +<n> · <L>L/<E>E · <tons> t · <feet> ft → <destination> via <subdivision>
ARRIVALS
• ...
CREW CHANGES / WORK / PROBLEMS (as in TERMINAL DIGEST)
PASSING
<symbol or lead> · <railroad if not obvious> · <lead> +<n> · <direction> <subdivision> → <destination>
  <h:mm AM>  <event>
  <h:mm AM>  <event>
```
- Sections and lines follow the TERMINAL DIGEST and PASSING DIGEST rules (one line per event, at most 4 events per passing train, empty sections left out). When the location has two terminals (a yard and a small branch yard), name the yard in the line only when it isn't the main one ("• 9:02 AM R240-08 · CSX 201 → Coal Run Yard").
- Switching over: the day the setting is turned on, today's terminal and Passing trains digests that already exist stay as they are (never deleted or superseded); the location digest starts with the next event and holds only what came after. From the next local day on, only location digests are made.

## PASSING DIGEST (LOCALRULES.md PASSING_DIGEST on)
Trains in the passing category (and every train of an area with no terminal) go in one daily draft, first line `🚂 Passing trains · <Mon D, YYYY>` (with areas: RULES.md AREAS). Lines follow DIGEST LAYOUT (one timeline, every train's events mixed in time order). With DIGEST_LAYOUT: sections, one block per train, a blank line between blocks, oldest first by first heard:
```
🚂 Passing trains · <Mon D, YYYY>
Today: <n> trains · <n> north, <n> south · problems: <none / summary>

<symbol or lead> · <railroad if not obvious> · <lead> +<n> · <L>L/<E>E · <tons> t · <direction> <subdivision> → <destination>
  <h:mm AM>  <event, under about 60 characters>
  <h:mm AM>  <event>

<next train>
```
- The header line holds what is known about the train; the indented lines are its events (at most 4: first heard, authority/limits, set-out or pick-up, last heard / left the area). A train heard once gets the header line plus one event.
- On dark territory an authority line is the limits, with the end of a siding or switch and the track when heard (they show meets): "authority QSL 98 → South Louisville", "authority → switch South Underwood, siding track", "authority → SAS North Franklin, main track", "works QSL 104–106, main", "released, in the clear". "North/South <place>" names the end; write the track as heard (main, siding, 2 track). Left out when not heard.
- Example (timeline):
```
• 1:00 AM  M204-03 · CSX 3220 · northbound, authority South Louisville → Seymour Connection
• 1:50 AM  J12A-02 · LIRC 2004 · works QSL 107–108
• 1:58 AM  J12A-02 · back in Jeffersonville Yard
• 3:00 AM  M204-03 · past Seymour, left the LIRC
```
- Example (sections):
```
J12A-02 · LIRC 2004
  1:50 AM  works QSL 107–108
  1:58 AM  back in Jeffersonville Yard

M204-03 · CSX 3220 · northbound → Seymour
  1:00 AM  authority South Louisville → Seymour Connection
  3:00 AM  past Seymour, left the LIRC
```

## PROBLEM DRAFTS (one per event)
```
⚠️ <Type> · <symbol or "unidentified train"> · <prefix MP> <place>, <subdivision> · <Mon D, YYYY, h:mm AM>

<What was heard, in plain words: who reported it, where, what the train was doing.>
UPDATE <h:mm PM>: <next real development: inspection findings, cause, repair, assistance requested>
UPDATE <h:mm PM>: <how it ended> Incident cleared.
```
- Types: "Emergency Brake Application", "Train Separation", "Detector Defect: <hot box / dragging equipment / ...>", "Crossing Incident", "Blocked Crossing", "Trespasser Incident", "Person Struck", "Track Problem: <broken rail / washout / signal>", "Derailment".
- The header is ONE line. The emoji is always ⚠️ (the Worker keeps wakes fast while a ⚠️ draft is ongoing).
- Present tense while it is ongoing. When it ends (train moving again, inspection done and released, crossing reopened), the last UPDATE says how it ended and ends with "Incident cleared." so the Worker stops treating it as ongoing; then put the problem's id and status in the train record and the digest's PROBLEMS line.
- One draft per event: a later report about the same train at the same place within 2 hours is an UPDATE, not a new draft. Two drafts for one event: keep the older, post_update it with anything only the newer has, post_supersede the newer.
- A problem that may also be a public-safety incident (vehicle struck, fire, derailment, hazmat) says so in the run log: "public-safety overlap: <one line>".
- Write only what was heard clearly. A draft whose every line needs "(?)" and "may be ... or a garbled routine call" fails PROBLEM EVIDENCE: don't create it.
- A problem with no clear ending after 2 hours: add "UPDATE <time>: No further updates were heard. Incident cleared." and close it.

## LIGHT RUN (only when your task instructions say "LIGHT RUN")
Routine radio wakes may go to a cheaper task. Do steps 1 (get_work; do NOT claim), 3, 4, 5, 6 (radio batches only) and 8, with run "light". Allowed: train records, digest post_create and post_update, marking radio batches. Not allowed: problem drafts, post_supersede, touching raw alerts. ESCALATE instead: leave a batch that holds a problem (any problem category), a `nearby_alerts` entry that is a problem call not yet tied to a train, or anything you're unsure of UNMARKED and write "ESCALATE: <reason>" in the run log; the Worker wakes the main task.

## STEPS
1. get_work once. If more_waiting is true, don't call it again: finish this run promptly (the next one starts when your run log arrives). Claim every new alert id: claim {ids, run: "main"}; handle only what you got. Nothing new: runlog_write "No new traffic." and stop. Current time when needed: `TZ=<TIMEZONE in LOCALRULES.md, default America/New_York> date '+%-I:%M %p'`.
2. PROBLEMS FIRST: read the alerts, every batch and every batch's `nearby_alerts` for problem traffic; do the WIDE READ for each, check it against PROBLEM EVIDENCE, then create or update PROBLEM DRAFTS before anything else. Open problem drafts: re-attribute from the new traffic (WIDE READ, SIGNIFICANT EVENTS).
3. TRAINS: go through alerts and batch entries oldest first. Look up each channel, read the line (READING RAIL TRAFFIC), tie lines with no train named (WIDE READ), and update or create TRAIN RECORDS. Records still missing a symbol or lead: SYMBOL LOOKBACK. End finished ones.
4. post_list once (after step 2's writes) to find today's digests.
5. DIGESTS: one post_update (or post_create) per terminal digest (or location digest) touched, with every new line for it. If an update is refused because the owner edited the draft, post_list again and apply your new lines to the current text; never restore what the owner changed or removed.
6. MARK: every alert ("logged: M404 departed Acca north 2:05 PM", "problem draft 41: emergency brake, M404 CFP 12", "pending: waiting for traffic after 1:59 PM", "skipped: radio check") and every batch ("context <first>-<last>: <n> used, <m> skipped; trains: <symbols>"), only after the writes for it succeeded.
7. TIMEOUT SWEEP: end train records past TRAIN_TIMEOUT_HOURS and close problem drafts past 2 hours (PROBLEM DRAFTS), at most 5 per run.
8. RUN LOG: one runlog_write {run, text} with one short line per train touched, per problem, per timeout, plus anything unclear ("M404: tonnage garbled, left out"), any rule that looks wrong, and "a private name was in a transcript" when one was (CREW_NAMES off). Never a phone or ID number, and never a name except a crew or dispatcher name with CREW_NAMES on. If it fails, retry once.

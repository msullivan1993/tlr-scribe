# LOCALRULES.md: this railroad instance's settings and local notes

profiles/railroad/RULES.md is the shared rulebook. This file holds what is specific to YOUR instance; where the two differ, this file wins (except CORE.md's HARD and LOCKED rules).

PAGE
- PROFILE: railroad
- PAGE_NAME: Example Rail Scribe
- AREA: <the area covered, e.g. "Example City, ST">   (more than one area: list them all here and map each to its TLR system in areas.csv)
- TIMEZONE: America/New_York

SETTINGS
- AUTO_POST: off   (railroad drafts are never published; this setting can't be turned on for this profile)
- DETECTOR_LINES: problems only   (all = a DETECTORS section in each terminal digest with every passing)
- PASSING_DIGEST: on   (on = one daily "Passing trains" draft for trains that never touch a terminal; off = train records only)
- DIGEST_LAYOUT: timeline   (timeline = every digest is one list in time order; sections = DEPARTURES / ARRIVALS / ... sections and passing blocks per train)
- DIGESTS: terminal   (terminal = a digest per terminal plus a Passing trains digest per area; location = one digest per place listed under DIGEST LOCATIONS, holding its terminals and the trains passing on its subdivisions: RULES.md LOCATION DIGESTS)
- TRAIN_TIMEOUT_HOURS: 8   (a train record with no traffic this long is ended)
- BLOCKED_CROSSING_MINUTES: 10   (a crossing blocked longer than this is a crossing_incident)
- HAZMAT_DETAILS: off   (on = placards and commodities may appear in digests and drafts)
- AXLES_TO_CARS: off   (on = detector axle counts may be shown as approximate car counts, axles / 4)
- CREW_NAMES: off   (on = crew and dispatcher names heard on the radio may go in drafts, train records and run logs; these drafts are never published. Never member-of-the-public names, phone or ID numbers.)

DIGEST RAILROADS
- Terminal digests: the terminals in terminals.csv.
- Railroads whose trains are logged at all: <e.g. CSX, NS, BBRR>. Others: problems only.

CATEGORIES (log = digest line · draft = own problem draft plus a digest line · skip = train record only, or nothing)
- departure: log
- arrival: log
- crew_change: log
- work_enroute: log
- local: log
- yard_job: skip
- passenger: skip
- passing: log
- emergency_brake: draft
- defect_alarm: draft
- crossing_incident: draft
- trespasser: draft
- track_problem: draft
- derailment: draft

LOCAL NOTES
- <Anything specific: a junction that sounds like another place, a yard job that runs to a nearby plant, a dispatcher desk's habits.>

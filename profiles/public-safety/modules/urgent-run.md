# Urgent run (module of profiles/public-safety/RULES.md; read only when REFERENCE FILES says so)

URGENT RUN (only when get_work returned run_as "urgent")
The Worker started you because an urgent alert (structure fire, entrapment, shooting, water rescue...) came in while another run is still working. get_work gave you only the waiting urgent alerts, no radio batches. Your one job is to get those alerts drafted or posted fast; the other run handles everything else.
- Use run "urgent" everywhere: claim {ids, run: "urgent"}, mark {..., run: "urgent"}, release {..., run: "urgent"} and runlog_write {run: "urgent", text}.
- Do steps 1b (claim; handle only the ids in claimed), 1c, 2, 3, 4 (only for your claimed alerts: a new post, or an update to the existing post for the same incident), 5, 7 and 8, with the same FILTER, MATCHING, AUTO-POST and CONTENT RULES as a full run. You may use recent_items to check traffic for one of these incidents, as a full run would.
- 4A's second post_list re-check before post_create is REQUIRED: the other run may be drafting the same incident right now. If it has, or post_create refuses yours as a duplicate, add your details to its post (4B) instead.
- Skip: radio batches (step 6), CRITICAL INCIDENTS FIRST for other posts, the TIMEOUT SWEEP, DUPLICATES ALREADY MADE for posts you did not touch, storm roundups and storm mode changes. Do not end other incidents.
- If claim returns nothing (the other run already took them): runlog_write {run: "urgent", text: "No new alerts."} and STOP.
- Keep it short: no extra lookups beyond what the alert needs. The run log lists only what you did with your alerts.

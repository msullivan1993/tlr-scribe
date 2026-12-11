"""Collect ThinLine system and talkgroup refs, and fill them into local/channels.csv.

The scribe rules match channels by ref ("[21019/1234]" in alert headers) before names, so you can
rename talkgroups in ThinLine without breaking the key. This script asks your TLR server's public API
for every system and talkgroup your key can see (/api/public/v1/systems and /talkgroups, ThinLine
26.12.01 and later), writes them to local/channels-seen.csv, and can fill the system_ref / talkgroup_ref
columns of local/channels.csv for rows it can match by name. Older servers without those endpoints:
it falls back to reading recent calls (/api/public/v1/transcripts), which only finds channels that had calls.

The API only shows the systems and talkgroups the key's ThinLine user is allowed to hear. To add a new
county, give that user the county's talkgroups in ThinLine first; then they appear here at once,
quiet channels included.

Needs TLR_HOST (https://scanner.example.com) and TLR_API_KEY (a tlr_... key with the Transcripts
capability) in the environment or in a git-ignored .env file in the repo root. Read-only.

  py tools\\fetch_channels.py                 list every talkgroup the key can see -> local/channels-seen.csv
  py tools\\fetch_channels.py --system 39053  only systems with this ref (comma-separated for several)
  py tools\\fetch_channels.py --fill          also fill refs in local/channels.csv (existing refs are kept)
  py tools\\fetch_channels.py --fill --force  overwrite existing refs too
  py tools\\fetch_channels.py --sync-names   after renaming in ThinLine: copy the new system names and talkgroup
                                             labels into local/ by ref (channels.csv, channels-skipped.csv,
                                             systems.csv, departments.csv); --dry-run shows the changes only
  py tools\\fetch_channels.py --sync-names --tonesets C:\\temp\\tonesets.csv
                                             also list departments.csv tone names ThinLine no longer has
                                             (export from tools/tonesets.sql; the public API has no tone sets)
  py tools\\fetch_channels.py --calls --hours 168
                                             old way: channels seen in recent calls (servers before 26.12.01)
  py tools\\fetch_channels.py --from C:\\temp\\talkgroups.csv --fill
                                             fill from a list exported from the TLR database (tools/talkgroups.sql)

In --calls mode pages are fetched --delay seconds apart (default 1.5) and a 429 rate limit waits and retries.
"""
import csv
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path


def load_env():
    env = dict(os.environ)
    p = Path(".env")
    if p.exists():
        for line in p.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                env.setdefault(k.strip(), v.strip().strip('"').strip("'"))
    return env


def arg(name, default=None):
    if name in sys.argv:
        i = sys.argv.index(name)
        if i + 1 < len(sys.argv):
            return sys.argv[i + 1]
    return default


def norm(x):
    return " ".join(str(x or "").lower().split())


UA = "tlr-scribe-fetch-channels/1.1 (+https://github.com/msullivan1993/tlr-scribe)"  # Cloudflare blocks "Python-urllib"


def get_json(host, key, path):
    """GET host+path. Returns parsed JSON, or None on 404 (endpoint missing on older servers)."""
    req = urllib.request.Request(f"{host}{path}", headers={"Authorization": f"Bearer {key}",
                                                           "Accept": "application/json", "User-Agent": UA})
    for attempt in range(12):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", "replace")[:300]
            if e.code == 404:
                return None
            if e.code == 429 or e.code >= 500:
                wait = int(e.headers.get("Retry-After") or 0) or min(15 * (attempt + 1), 90)
                print(f"  HTTP {e.code} (rate limit or busy server), waiting {wait}s ...", flush=True)
                time.sleep(wait)
                continue
            if e.code in (401, 403):
                sys.exit(f"ThinLine returned HTTP {e.code}: {body}\n401/403: check the key has the Transcripts "
                         "capability. A Cloudflare HTML page instead: a WAF or bot rule is blocking the request.")
            sys.exit(f"ThinLine returned HTTP {e.code}: {body}")
        except Exception as e:
            print(f"  request failed ({e}), retrying ...", flush=True)
            time.sleep(5)
    sys.exit(f"Gave up on {path}")


def fetch_list(host, key, only_refs):
    """Every system and talkgroup the key's user can hear. None if the server has no /talkgroups endpoint."""
    systems = get_json(host, key, "/api/public/v1/systems")
    if systems is None:
        return None
    talkgroups = get_json(host, key, "/api/public/v1/talkgroups")
    if talkgroups is None:
        return None
    syss = [x for x in systems.get("systems") or [] if not only_refs or str(x.get("systemRef")) in only_refs]
    print(f"{len(syss)} systems visible to this key:")
    for x in sorted(syss, key=lambda x: str(x.get("label", "")).lower()):
        print(f"  [{x.get('systemRef')}] {x.get('label')}: {x.get('talkgroupCount')} talkgroups")
    rows = []
    for t in talkgroups.get("talkgroups") or []:
        sref, tref = t.get("systemRef"), t.get("talkgroupRef")
        if sref in (None, "") or tref in (None, ""):
            continue
        if only_refs and str(sref) not in only_refs:
            continue
        rows.append({"system": t.get("systemLabel") or "", "label": t.get("label") or "", "name": t.get("name") or "",
                     "system_ref": str(sref), "talkgroup_ref": str(tref), "tag": t.get("tag") or "",
                     "groups": "; ".join(t.get("groups") or []), "calls": ""})
    return rows


def fetch(host, key, since_ms, max_pages, delay):
    seen = {}
    for page in range(max_pages):
        q = urllib.parse.urlencode({"dateFrom": since_ms, "limit": 200, "offset": page * 200})
        req = urllib.request.Request(f"{host}/api/public/v1/transcripts?{q}",
                                     headers={"Authorization": f"Bearer {key}", "Accept": "application/json",
                                              "User-Agent": UA})
        data = None
        for attempt in range(12):
            try:
                with urllib.request.urlopen(req, timeout=30) as r:
                    data = json.loads(r.read().decode("utf-8"))
                break
            except urllib.error.HTTPError as e:
                body = e.read().decode("utf-8", "replace")[:300]
                if e.code == 429 or e.code >= 500:
                    wait = int(e.headers.get("Retry-After") or 0) or min(15 * (attempt + 1), 90)
                    print(f"  HTTP {e.code} (rate limit or busy server), waiting {wait}s ...", flush=True)
                    time.sleep(wait)
                    continue
                print(f"ThinLine returned HTTP {e.code}: {body}")
                if e.code in (401, 403):
                    print("401/403 from ThinLine: check the key has the Transcripts capability. "
                          "A Cloudflare HTML page instead: a WAF or bot rule is blocking the request.")
                break
            except Exception as e:
                print(f"  request failed ({e}), retrying ...", flush=True)
                time.sleep(5)
        if data is None:
            print("Stopped early; keeping the channels collected so far.")
            break
        batch = data.get("results") or []
        for c in batch:
            sref, tref = c.get("systemRef"), c.get("talkgroupRef")
            if sref in (None, "") or tref in (None, ""):
                continue
            k = (str(sref), str(tref))
            e = seen.setdefault(k, {"system_ref": str(sref), "talkgroup_ref": str(tref),
                                    "system": c.get("systemLabel") or "", "label": c.get("talkgroupLabel") or "",
                                    "name": c.get("talkgroupName") or "", "calls": 0})
            e["calls"] += 1
        print(f"  page {page + 1}: {len(batch)} calls, {len(seen)} channels so far", flush=True)
        if len(batch) < 200:
            break
        time.sleep(delay)
    else:
        print(f"  stopped at --max-pages {max_pages}; older calls in the window were not read")
    return seen


def main():
    env = load_env()
    src = arg("--from")
    hours = float(arg("--hours", "24"))
    max_pages = int(arg("--max-pages", "400"))
    local = Path("local")
    local.mkdir(exist_ok=True)

    if src:
        # A full system/talkgroup list exported from the TLR database (tools/talkgroups.sql)
        with open(src, newline="", encoding="utf-8-sig") as f:
            rows = [{"system": r.get("system", ""), "label": r.get("label", ""), "name": r.get("name", ""),
                     "system_ref": str(r.get("system_ref", "")).strip(), "talkgroup_ref": str(r.get("talkgroup_ref", "")).strip(), "calls": ""}
                    for r in csv.DictReader(f)]
        rows = [r for r in rows if r["system_ref"] and r["talkgroup_ref"]]
        print(f"{len(rows)} talkgroups read from {src}")
    else:
        host = (env.get("TLR_HOST") or "").rstrip("/")
        key = (env.get("TLR_API_KEY") or "").strip()
        if not host or not key:
            sys.exit("Set TLR_HOST and TLR_API_KEY in the environment or in .env (never commit .env).")
        only = {x.strip() for x in (arg("--system") or "").split(",") if x.strip()}
        rows = None
        if "--calls" not in sys.argv:
            rows = fetch_list(host, key, only)
            if rows is None:
                print("This ThinLine server has no /systems and /talkgroups endpoints (before 26.12.01): reading recent calls instead.")
        if rows is None:
            print(f"Reading calls from the last {hours:g} h ...")
            seen = fetch(host, key, int((time.time() - hours * 3600) * 1000), max_pages, float(arg("--delay", "1.5")))
            rows = [e for e in seen.values() if not only or e["system_ref"] in only]
            for e in rows:
                e.setdefault("tag", "")
                e.setdefault("groups", "")
        rows = sorted(rows, key=lambda e: (e["system"].lower(), e["label"].lower()))
        out = local / "channels-seen.csv"
        with out.open("w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=["system", "label", "name", "system_ref", "talkgroup_ref", "tag", "groups", "calls"],
                               lineterminator="\n")
            w.writeheader()
            w.writerows(rows)
        print(f"{len(rows)} channels -> {out}")

    if "--sync-names" in sys.argv:
        sync_names(local, rows, "--dry-run" in sys.argv, arg("--tonesets"))
    if "--fill" not in sys.argv:
        return
    key_path = local / "channels.csv"
    if not key_path.exists():
        sys.exit(f"{key_path} not found")
    with key_path.open(newline="", encoding="utf-8") as f:
        table = list(csv.reader(f))
    head = table[0]
    for col in ("system_ref", "talkgroup_ref"):
        if col not in head:
            head.append(col)
            for r in table[1:]:
                r.append("")
    ix = {c: i for i, c in enumerate(head)}
    for r in table[1:]:
        while len(r) < len(head):
            r.append("")

    by_name = {}
    for e in rows:
        for nm in {e["label"], e["name"]}:
            if nm:
                by_name.setdefault((norm(e["system"]), norm(nm)), []).append(e)

    force = "--force" in sys.argv
    filled, kept, missing, ambiguous = 0, 0, [], []
    for r in table[1:]:
        if not any(r):
            continue
        if r[ix["system_ref"]] and r[ix["talkgroup_ref"]] and not force:
            kept += 1
            continue
        names = [r[ix["label"]]] + [x for x in r[ix.get("also_matches", ix["label"])].split(";") if x.strip()]
        found = {}
        for nm in names:
            for e in by_name.get((norm(r[ix["system"]]), norm(nm)), []):
                found[(e["system_ref"], e["talkgroup_ref"])] = e
        label = f'{r[ix["system"]]} / {r[ix["label"]]}'
        if len(found) == 1:
            e = next(iter(found.values()))
            r[ix["system_ref"]], r[ix["talkgroup_ref"]] = e["system_ref"], e["talkgroup_ref"]
            filled += 1
        elif found:
            ambiguous.append(f"{label}: " + ", ".join(f"[{a}/{b}]" for a, b in found))
        else:
            missing.append(label)
    with key_path.open("w", newline="", encoding="utf-8") as f:
        csv.writer(f, lineterminator="\n").writerows(table)
    print(f"channels.csv: {filled} filled, {kept} already had refs, {len(missing)} not seen, {len(ambiguous)} ambiguous")
    for a in ambiguous:
        print("  ambiguous (fill by hand from channels-seen.csv):", a)
    for m in missing:
        print("  not found:", m)


STATE_POLICE = re.compile(r"state police|highway patrol|\bksp\b|\bwvsp\b|\bvsp\b|\boshp\b", re.I)  # worker.js STATE_POLICE_SYS


def read_csv(path):
    with path.open(newline="", encoding="utf-8-sig") as f:
        return list(csv.reader(f))


def write_csv(path, table):
    with path.open("w", newline="", encoding="utf-8") as f:
        csv.writer(f, lineterminator="\n").writerows(table)


def sync_names(local, rows, dry, tonesets):
    """Copy ThinLine's current names into local/ by ref. Refs never change on a rename; names do.

    channels.csv: a row with refs gets ThinLine's system name and talkgroup label (the old label is dropped
    from also_matches; ThinLine's talkgroup name is added there when it differs). A system renamed in ThinLine
    is renamed in the system column of channels-skipped.csv, systems.csv and departments.csv too. Text files
    (LOCALRULES.md and so on) are only listed for a hand check. Rows without refs are left alone: run --fill.
    """
    by_ref = {(e["system_ref"], e["talkgroup_ref"]): e for e in rows}
    sys_by_ref = {}
    for e in rows:
        sys_by_ref.setdefault(e["system_ref"], e["system"])
    changes, sys_renames, conflicts = [], {}, []

    def sync_table(path, label_col):
        if not path.exists():
            return
        table = read_csv(path)
        if not table:
            return
        head = table[0]
        ix = {c: i for i, c in enumerate(head)}
        if "system_ref" not in ix or "system" not in ix:
            return
        touched = False
        for r in table[1:]:
            while len(r) < len(head):
                r.append("")
            sref = r[ix["system_ref"]].strip()
            tref = r[ix["talkgroup_ref"]].strip() if "talkgroup_ref" in ix else ""
            new_sys = sys_by_ref.get(sref)
            if new_sys and r[ix["system"]] != new_sys:
                old = r[ix["system"]]
                if sys_renames.get(old, new_sys) != new_sys:
                    conflicts.append(f'"{old}" is ThinLine system [{sref}] "{new_sys}" and also "{sys_renames[old]}": rows left as they are')
                    continue
                sys_renames[old] = new_sys
                changes.append(f"{path.name}: system [{sref}] {old} -> {new_sys}")
                r[ix["system"]] = new_sys
                touched = True
            e = by_ref.get((sref, tref))
            if label_col and e and e["label"] and r[ix[label_col]] != e["label"]:
                old = r[ix[label_col]]
                r[ix[label_col]] = e["label"]
                if "also_matches" in ix:
                    alts = [a.strip() for a in r[ix["also_matches"]].split(";") if a.strip() and norm(a) not in (norm(old), norm(e["label"]))]
                    if e["name"] and norm(e["name"]) != norm(e["label"]) and norm(e["name"]) not in map(norm, alts):
                        alts.insert(0, e["name"])
                    r[ix["also_matches"]] = "; ".join(alts)
                changes.append(f"{path.name}: {r[ix['system']]} [{sref}/{tref}] {old} -> {e['label']}")
                touched = True
        if touched and not dry:
            write_csv(path, table)

    sync_table(local / "channels.csv", "label")
    sync_table(local / "channels-skipped.csv", "label")
    # Name-keyed files: follow the system renames found above.
    for name in ("systems.csv", "departments.csv", "channels-skipped.csv"):
        path = local / name
        if not path.exists() or not sys_renames:
            continue
        table = read_csv(path)
        if not table or "system" not in table[0]:
            continue
        i = table[0].index("system")
        n = 0
        for r in table[1:]:
            if len(r) > i and r[i] in sys_renames:
                r[i] = sys_renames[r[i]]
                n += 1
        if n:
            changes.append(f"{name}: {n} rows renamed to the new system names")
            if not dry:
                write_csv(path, table)
    for old, new in sys_renames.items():
        if STATE_POLICE.search(old) and not STATE_POLICE.search(new):
            changes.append(f'WARNING: "{new}" lost the state police word the Worker uses for follow-up address traffic '
                           "(state police, highway patrol, KSP, WVSP, VSP, OSHP)")
    mentions = []
    for f in sorted(local.glob("*.md")):
        text = f.read_text(encoding="utf-8")
        for old in sys_renames:
            if old in text:
                mentions.append(f'  {f.name} mentions "{old}"')
    print(f"\nName sync{' (dry run, nothing written)' if dry else ''}: {len(changes)} changes")
    for c in changes:
        print("  " + c)
    for c in conflicts:
        print("  CONFLICT: " + c)
    if mentions:
        print("Old system names still in text files (edit by hand if they name the system):")
        print("\n".join(mentions))
    if tonesets:
        check_tonesets(local, tonesets)


def check_tonesets(local, src):
    """departments.csv tone names that are not in a tools/tonesets.sql export, per system."""
    path = local / "departments.csv"
    if not path.exists():
        return
    have = {}
    with open(src, newline="", encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            have.setdefault(norm(r.get("system")), set()).add(norm(r.get("tone_set")))
    table = read_csv(path)
    ix = {c: i for i, c in enumerate(table[0])}
    if "tone_names" not in ix:
        return
    missing = []
    for r in table[1:]:
        if len(r) <= ix["tone_names"]:
            continue
        sysn = norm(r[ix["system"]])
        if sysn not in have:
            continue  # system not in the export: nothing to compare with
        for t in [x.strip() for x in r[ix["tone_names"]].split(";") if x.strip()]:
            if norm(t) not in have[sysn]:
                missing.append(f"  {r[ix['system']]} / {r[ix['department']] if 'department' in ix else ''}: {t}")
    print(f"\nTone names in departments.csv that ThinLine no longer has: {len(missing)}")
    print("\n".join(missing) if missing else "  none")
    if missing:
        print("A renamed tone set has no ref to follow: put its new name in tone_names by hand (see the export).")


if __name__ == "__main__":
    main()

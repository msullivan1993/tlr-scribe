"""
A point a given distance along a road, for "about 2 miles up Ritter Hollow" (RULES.md MAP IMAGE, distance along a
road). Reads local/roads/shapes/<county>-<st>.txt (built by tools/fetch_roads.py).

  python3 tools/roadpoint.py <county>-<st> "<road>" <miles> [--from "<cross road>" | --from <lat>,<lon>]

  python3 tools/roadpoint.py mcdowell-wv "Ritter Hollow Road" 2
  python3 tools/roadpoint.py mcdowell-wv "Ritter Hollow Road" 2 --from "WV 16"

Where the distance is counted from:
  --from "<road>"   where the road meets that cross road (the road it comes off, or the landmark road dispatch named)
  --from lat,lon    a point on or next to the road (a ROAD POINTS or INTERSECTIONS line)
  (none)            the road's mouth: its only end that meets another road. A road with several such ends (it runs
                    between two roads) is ambiguous without --from.

  <miles> 0 with --from <lat>,<lon>: the point on the road nearest that point (up to 500 m off it), for a crossing the
                    map lacks: the side road's own point gives the place on the main road.

Prints one line:
  POINT <lat>,<lon> (<miles> mi along <road> from <start>)
  AMBIGUOUS <why>; candidates: ...   use --from, or map the road without a pin
  TOO FAR <road> is only <x> mi long from <start>
  NOT FOUND <why>
Uses only the Python standard library.
"""
import heapq
import math
import re
import sys
from collections import defaultdict
from pathlib import Path

MILE = 1609.344
SUFFIX = {"road": "rd", "rd": "rd", "street": "st", "st": "st", "drive": "dr", "dr": "dr", "avenue": "ave", "ave": "ave",
          "lane": "ln", "ln": "ln", "hollow": "holw", "holler": "holw", "holw": "holw", "branch": "br", "br": "br",
          "highway": "hwy", "hwy": "hwy", "creek": "crk", "crk": "crk", "fork": "frk", "frk": "frk", "boulevard": "blvd",
          "blvd": "blvd", "court": "ct", "ct": "ct", "circle": "cir", "cir": "cir", "pike": "pike", "route": "rte"}
ROUTE = re.compile(r"^(?:(US|SR|KY|WV|OH|I|CR|TR|STATE ROUTE|ROUTE|RT|RTE)[\s-]*)(\d+[A-Z]?(?:/\d+)?)$", re.I)


def norm(name):
    """Compare names the way road files and dispatch differ: case, suffix spelling, a trailing Road, route forms."""
    s = re.sub(r"[^a-z0-9/ ]", " ", str(name).lower()).split()
    if not s:
        return ""
    m = ROUTE.match(" ".join(s).upper())
    if m:
        kind = m.group(1).upper()
        kind = {"STATE ROUTE": "SR", "ROUTE": "SR", "RT": "SR", "RTE": "SR", "OH": "SR"}.get(kind, kind)
        return f"{kind} {m.group(2)}".lower()
    s = [SUFFIX.get(w, w) for w in s]
    if len(s) > 1 and s[-1] == "rd":  # "Ritter Hollow" and "Ritter Hollow Road" are the same road
        s = s[:-1]
    return " ".join(s)


def dist(a, b):
    k = math.cos(math.radians((a[0] + b[0]) / 2))
    return math.hypot((a[0] - b[0]) * 110540, (a[1] - b[1]) * 111320 * k)


def load(slug):
    path = None
    for base in (Path("local/roads/shapes"), Path("roads/shapes")):
        if (base / f"{slug}.txt").exists():
            path = base / f"{slug}.txt"
            break
    if not path:
        return None
    ways = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line or line.startswith("#") or "|" not in line:
            continue
        labels, coords = line.split("|", 1)
        pts = [tuple(float(x) for x in c.split(",")) for c in coords.split()]
        ways.append(([x.strip() for x in labels.split(" ; ")], pts))
    return ways


def key(p):
    return (round(p[0], 5), round(p[1], 5))


def onto(p, a, b):
    """The point of segment a-b nearest p."""
    k = math.cos(math.radians(p[0]))
    dy, dx = b[0] - a[0], (b[1] - a[1]) * k
    n = dx * dx + dy * dy
    t = max(0.0, min(1.0, ((p[0] - a[0]) * dy + (p[1] - a[1]) * k * dx) / n)) if n else 0.0
    return (a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]))


def main(argv):
    frm = None
    if "--from" in argv:
        i = argv.index("--from")
        if i + 1 >= len(argv):
            return "NOT FOUND --from needs a cross road or lat,lon"
        frm = argv[i + 1]
        del argv[i:i + 2]
    if len(argv) != 3:
        return __doc__.strip().splitlines()[3].strip()
    slug, road, miles = argv[0].lower(), argv[1], argv[2]
    try:
        miles = float(miles)
    except ValueError:
        return f"NOT FOUND miles must be a number, not {miles!r}"
    at = re.match(r"^\s*-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?\s*$", frm or "")
    if not 0 < miles < 100 and not (miles == 0 and at):
        return "NOT FOUND miles must be between 0 and 100"
    ways = load(slug)
    if ways is None:
        return f"NOT FOUND no local/roads/shapes/{slug}.txt (build it: py tools\\fetch_roads.py --geo-only)"
    want = norm(road)
    mine = [(lb, pts) for lb, pts in ways if any(norm(x) == want for x in lb)]
    if not mine:
        return f"NOT FOUND {road} is not in the shapes for {slug} (check the road file's spelling)"
    label = next(x for x in mine[0][0] if norm(x) == want)
    if miles == 0:
        p = tuple(float(x) for x in frm.split(","))
        best = min((onto(p, a, b) for _, pts in mine for a, b in zip(pts, pts[1:])), key=lambda c: dist(c, p))
        off = dist(best, p)
        if off > 500:
            return f"NOT FOUND {frm} is {off:.0f} m from {label}, too far to be where it meets it"
        return f"POINT {best[0]:.5f},{best[1]:.5f} ({off:.0f} m from {frm.strip()}, the nearest point on {label})"
    # The road's graph: points are nodes, consecutive points are edges.
    adj = defaultdict(dict)
    for _, pts in mine:
        for a, b in zip(pts, pts[1:]):
            ka, kb = key(a), key(b)
            if ka != kb:
                d = dist(a, b)
                adj[ka][kb] = min(d, adj[ka].get(kb, d))
                adj[kb][ka] = adj[ka][kb]
    others = defaultdict(set)  # point -> labels of other roads through it
    for lb, pts in ways:
        if any(norm(x) == want for x in lb):
            continue
        for p in pts:
            if key(p) in adj:
                others[key(p)].update(lb)
    # Connected pieces (a name can be used twice in one county).
    comp, pieces = {}, []
    for n in adj:
        if n in comp:
            continue
        stack, part = [n], []
        comp[n] = len(pieces)
        while stack:
            x = stack.pop()
            part.append(x)
            for y in adj[x]:
                if y not in comp:
                    comp[y] = len(pieces)
                    stack.append(y)
        pieces.append(part)

    def nearest(p, nodes=None):
        nodes = nodes if nodes is not None else adj.keys()
        best = min(nodes, key=lambda n: dist(n, p))
        return best, dist(best, p)

    if frm and re.match(r"^\s*-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?\s*$", frm):
        p = tuple(float(x) for x in frm.split(","))
        start, off = nearest(p)
        if off > 150:
            return f"NOT FOUND {frm} is {off:.0f} m from {label}, not on it"
        start_name = frm.strip()
    elif frm:
        fw = norm(frm)
        hits = [n for n, lbs in others.items() if any(norm(x) == fw for x in lbs)]
        if not hits:
            cross = [p for lb, pts in ways if any(norm(x) == fw for x in lb) for p in pts]
            if not cross:
                return f"NOT FOUND {frm} is not in the shapes for {slug}"
            best = min(((nearest(c)[0], nearest(c)[1]) for c in cross), key=lambda t: t[1])
            if best[1] > 60:
                return f"NOT FOUND {label} and {frm} do not meet (closest {best[1]:.0f} m apart)"
            hits = [best[0]]
        if len({comp[h] for h in hits}) > 1 or (len(hits) > 1 and max(dist(a, b) for a in hits for b in hits) > 400):
            return "AMBIGUOUS " + f"{label} meets {frm} in more than one place; candidates: " + "; ".join(f"{h[0]:.5f},{h[1]:.5f}" for h in hits[:4])
        start, start_name = hits[0], frm
    else:
        ends = [n for n in adj if len(adj[n]) == 1]
        mouths = [n for n in ends if others.get(n)]
        if len(pieces) > 1:
            return f"AMBIGUOUS {label} is in {len(pieces)} separate pieces in {slug}; use --from with the road it comes off"
        if len(mouths) != 1:
            cand = mouths or ends
            return ("AMBIGUOUS " + (f"{label} meets other roads at {len(mouths)} ends" if mouths else f"{label} meets no other road at its ends")
                    + "; candidates: " + "; ".join(f"{sorted(others.get(n, {'(dead end)'}))[0]} at {n[0]:.5f},{n[1]:.5f}" for n in cand[:4]))
        start = mouths[0]
        start_name = sorted(others[start], key=str.lower)[0]
    # Shortest distance along the road from start to every point, then where the wanted distance falls.
    goal = miles * MILE
    best = {start: 0.0}
    heap = [(0.0, start)]
    while heap:
        d, n = heapq.heappop(heap)
        if d > best.get(n, 1e18):
            continue
        for m, w in adj[n].items():
            if d + w < best.get(m, 1e18):
                best[m] = d + w
                heapq.heappush(heap, (d + w, m))
    hits = []
    for a in best:
        for b, w in adj[a].items():
            da, db = best[a], best.get(b)
            if db is None or not (da <= goal < db) or abs(db - da - w) > 1:
                continue
            t = (goal - da) / (db - da)
            hits.append((a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])))
    clusters = []
    for h in hits:
        if all(dist(h, c) > 300 for c in clusters):
            clusters.append(h)
    if not clusters:
        far = max(best.values())
        return f"TOO FAR {label} is only {far / MILE:.1f} mi long from {start_name}"
    if len(clusters) > 1:
        return (f"AMBIGUOUS {label} branches before {miles:g} mi from {start_name}; candidates: "
                + "; ".join(f"{c[0]:.5f},{c[1]:.5f}" for c in clusters[:4]))
    c = clusters[0]
    return f"POINT {c[0]:.5f},{c[1]:.5f} ({miles:g} mi along {label} from {start_name})"


if __name__ == "__main__":
    print(main(sys.argv[1:]))

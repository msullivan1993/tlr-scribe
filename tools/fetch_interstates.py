"""
Interstate mile points measured along the real road, for the miles the state DOT layer (fetch_milepoints.py) lacks.

fetch_roads.py places a missing mile marker on a straight line between two exits, which can be miles off the highway
where it bends (2026-12-27: I-77 MM 34 in Raleigh County, WV, was drawn 2 miles west of the Turnpike). This tool walks
the interstate itself between the two nearest official mile points and writes

  local/roads/mp/interstates-<st>.txt
    I 77 MM 34 = 37.68285,-81.12463 (Raleigh)
    I 77 MM 34.5 = ...

one line for each half mile that no official point covers, with the county it is in. Runs find them with the same
search as the official points (map-image.md, interstate mile marker).

  pip install pyarrow fsspec aiohttp shapely
  python tools/fetch_interstates.py            (every state with files in local/roads/mp; run from the repository root)

Road shapes: Overture Maps Foundation, transportation theme (OpenStreetMap contributors, ODbL), newest release, read
straight from its public bucket: only the parts that cover the area are downloaded. A stretch is written only when its
measured length agrees with the mile numbers within 6%, so a wrong path or a number that restarts is left out.
"""
import heapq
import math
import re
import sys
import urllib.parse
import urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path

BUCKET = "https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/"
MILE = 1609.344
SLACK = 0.06      # measured length against the mile numbers
ON_ROAD = 120     # meters from an official point to the road it is on
LINE = re.compile(r"^(I \d+) MM (\d+) = (-?[\d.]+),(-?[\d.]+)\s*$")


def dist(a, b):
    k = math.cos(math.radians((a[0] + b[0]) / 2))
    return math.hypot((a[0] - b[0]) * 111000, (a[1] - b[1]) * 111320 * k)


def listing(prefix, folders):
    out, token = [], ""
    while True:
        q = {"list-type": "2", "prefix": prefix, **({"delimiter": "/"} if folders else {}), **({"continuation-token": token} if token else {})}
        x = urllib.request.urlopen(BUCKET + "?" + urllib.parse.urlencode(q), timeout=60).read().decode()
        out += re.findall(r"<CommonPrefixes><Prefix>([^<]+)</Prefix>" if folders else r"<Key>([^<]+)</Key>", x)
        m = re.search(r"<NextContinuationToken>([^<]+)", x)
        if not m:
            return out
        token = m.group(1)


def interstates(box):
    """[(set of "I 64" names, [(lat, lon), ...])] for every interstate piece in box (west, south, east, north)."""
    import fsspec
    import pyarrow.parquet as pq
    import shapely
    web = fsspec.filesystem("https")
    release = sorted(listing("release/", True))[-1]
    print(f"Overture {release}")
    keys = [k for k in listing(release + "theme=transportation/type=segment/", False) if k.endswith(".parquet")]

    def groups(key):
        f = pq.ParquetFile(web.open(BUCKET + key, block_size=2 ** 20))
        m = f.metadata
        col = {m.schema.column(i).path: i for i in range(m.num_columns)}
        hit = []
        for g in range(m.num_row_groups):
            s = {c: m.row_group(g).column(col["bbox." + c]).statistics for c in ("xmin", "xmax", "ymin", "ymax")}
            if s["xmin"].min <= box[2] and s["xmax"].max >= box[0] and s["ymin"].min <= box[3] and s["ymax"].max >= box[1]:
                hit.append(g)
        return key, hit

    with ThreadPoolExecutor(8) as ex:
        wanted = [r for r in ex.map(groups, keys) if r[1]]
    out = []
    for key, gs in wanted:
        f = pq.ParquetFile(web.open(BUCKET + key, block_size=2 ** 22))
        for g in gs:
            for r in f.read_row_group(g, columns=["class", "routes", "geometry"]).to_pylist():
                if r["class"] != "motorway" or not r["routes"]:
                    continue
                names = {f"I {x['ref']}" for x in r["routes"] if x.get("ref") and "I" in str(x.get("network") or "").split(":")}
                if names:
                    out.append((names, [(y, x) for x, y in shapely.from_wkb(r["geometry"]).coords]))
    return out


def walk(graph, a, b):
    """The shortest way along the road between two official points: from any piece at a to any piece at b."""
    starts = [n for n in graph if dist(n, a) <= ON_ROAD]
    ends = {n for n in graph if dist(n, b) <= ON_ROAD}
    best, prev, heap = {}, {}, []
    for n in starts:
        best[n] = dist(n, a)
        heap.append((best[n], n))
    heapq.heapify(heap)
    while heap:
        d, u = heapq.heappop(heap)
        if d > best[u]:
            continue
        if u in ends:
            path = [u]
            while path[-1] in prev:
                path.append(prev[path[-1]])
            return [a, *path[::-1], b]
        for v, w in graph[u].items():
            if d + w < best.get(v, 1e12):
                best[v], prev[v] = d + w, u
                heapq.heappush(heap, (d + w, v))
    return None


def at(path, meters):
    for a, b in zip(path, path[1:]):
        s = dist(a, b)
        if meters <= s:
            t = meters / s if s else 0
            return a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t
        meters -= s
    return path[-1]


def renumbered(path, m1, m2, total, posts):
    gone = 0
    for a, b in zip(path, path[1:]):
        gone += dist(a, b)
        here = m1 + gone / total * (m2 - m1)
        if any(abs(m - here) > 1.5 and dist(b, p) < 60 for m, p in posts):
            return True
    return False


def fill(route, posts, pieces):
    """[(mile, point)] for the half miles between official posts that no post covers. posts: [(mile, point)]."""
    graph = defaultdict(dict)
    for names, pts in pieces:
        if route not in names:
            continue
        # Points at most 50 m apart, so an official point always has one near it.
        fine = [pts[0]]
        for a, b in zip(pts, pts[1:]):
            n = max(1, math.ceil(dist(a, b) / 50))
            fine += [(a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n) for i in range(1, n)] + [b]
        for a, b in zip(fine, fine[1:]):
            graph[a][b] = graph[b][a] = dist(a, b)
    out = []
    posts = sorted(posts)
    for i, (m1, p1) in enumerate(posts):
        for m2, p2 in posts[i + 1:]:
            if m2 == m1 or dist(p1, p2) > (m2 - m1) * MILE * (1 + SLACK):
                continue  # farther apart than the miles allow: another stretch with the same numbers
            path = walk(graph, p1, p2)
            total = sum(dist(a, b) for a, b in zip(path, path[1:])) if path else 0
            if not path or abs(total / ((m2 - m1) * MILE) - 1) > SLACK + 0.1 / (m2 - m1):
                continue
            # The road between them carries other numbers (I-64 on the West Virginia Turnpike is signed with I-77's
            # miles), so counting straight through would give points nobody on the radio means.
            if m2 - m1 > 1 and renumbered(path, m1, m2, total, posts):
                continue
            if m2 - m1 > 1:
                print(f"  {route} MM {m1} to {m2}: {total / MILE:.2f} miles measured")
            for h in range(2 * m1 + 1, 2 * m2):
                out.append((h / 2, at(path, total * (h / 2 - m1) / (m2 - m1))))
            break
    return out


def main():
    base = Path("local/roads")
    posts, counties = defaultdict(lambda: defaultdict(list)), defaultdict(list)
    for f in sorted((base / "mp").glob("*-??.txt")):
        if f.stem.startswith("interstates-"):
            continue
        for line in f.read_text(encoding="utf-8").splitlines():
            m = LINE.match(line)
            if m and m.group(2) != "0":
                posts[f.stem[-2:]][m.group(1)].append((int(m.group(2)), (float(m.group(3)), float(m.group(4)))))
    for f in sorted(base.glob("*-??.txt")):
        name = f.stem[:-3].replace("-", " ").title()
        on = False
        for line in f.read_text(encoding="utf-8").splitlines():
            if line.startswith("## "):
                on = line.startswith("## ROAD POINTS")
            elif on and (m := re.search(r" = (-?[\d.]+),(-?[\d.]+)$", line)):
                counties[f.stem[-2:]].append((float(m.group(1)), float(m.group(2)), name))
    allp = [p for s in posts.values() for r in s.values() for _, p in r]
    if not allp:
        sys.exit("No interstate mile points in local/roads/mp: run tools/fetch_milepoints.py first")
    pieces = interstates((min(p[1] for p in allp) - .1, min(p[0] for p in allp) - .1, max(p[1] for p in allp) + .1, max(p[0] for p in allp) + .1))
    for st, routes in sorted(posts.items()):
        # Two interstates on one road share its mile numbers: a post of one is a post of the other there.
        shared = defaultdict(list)
        for r, ps in [(r, list(ps)) for r, ps in routes.items()]:
            for mile, p in ps:
                for names, pts in pieces:
                    if r in names and len(names) > 1 and min(dist(p, q) for q in pts) < 60:
                        for other in names - {r}:
                            if all(dist(p, q) > 1000 for m, q in routes[other] if m == mile):
                                routes[other].append((mile, p))
                                shared[other].append((mile, p))
        lines = []
        for r in sorted(routes, key=lambda x: int(x.split()[1])):
            for mile, p in sorted(shared[r] + fill(r, routes[r], pieces)):
                near = min(counties[st], key=lambda c: dist(c, p), default=None)
                lines.append(f"{r} MM {mile:g} = {p[0]:.5f},{p[1]:.5f}" + (f" ({near[2]})" if near else ""))
        out = base / "mp" / f"interstates-{st}.txt"
        out.write_text(f"# {st.upper()} interstate mile points measured along the road between the state DOT's own points, for the miles\n"
                       f"# and half miles it lacks. Road shapes: Overture Maps / OpenStreetMap contributors (ODbL). Built {date.today().isoformat()} by tools/fetch_interstates.py.\n"
                       + "\n".join(lines) + "\n", encoding="utf-8")
        print(f"{out}: {len(lines)} points")


if __name__ == "__main__":
    main()

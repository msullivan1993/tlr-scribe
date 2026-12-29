"""
Sound-alike road matcher for TLR Scribe.

Finds the county road a garbled transcript most likely means ("OPHRAH ROAD" -> Okera Road), tuned for
scanner radio and local accents:
  - vowels count very little (a drawl stretches and swaps them: "Pike" ~ "Pahk", "Okera" ~ "Okra")
  - consonants the radio smears together are near-misses: F/K/P/TH, T/D/K, S/F, M/N, L/R, B/P, G/K, J/K
  - "holler" = hollow, dropped final G ("Fishin" = Fishing), split words ("OAK ERA" = Okera)
  - when the transcript names a cross road ("STATE HIGHWAY 2 AND OPHRAH ROAD"), roads that really meet
    it (INTERSECTIONS section of the road file) are strongly preferred

Usage (from the repository root):
  python3 tools/roadmatch.py carter-ky "RESPOND TO STATE HIGHWAY 2 AND OPHRAH ROAD FOR A ROLLOVER"

Output: one block per road-like phrase not already in the county's road list, best candidates first:
  heard "OPHRAH ROAD" -> Okera Road  score 0.91  STRONG  (meets KY 2)
Words right after a house number with no road word ("597 NAPA CONCRETE") are checked too: they are
usually a garbled road name (Nauvoo-Pond Creek Road), and a D or T ending a word before a consonant is
swallowed ("POND CREEK" said "PON CREEK").
A listed name said with no road word ("3100 BLOCK OF LOUISA") that several roads share is printed with all of them.
"same sound" after a STRONG verdict = only the spelling differs (SIOUX TERRACE -> Sue Terrace).
Verdicts: STRONG = use it; POSSIBLE = use only if the department, area or other traffic agrees;
nothing listed = no good match, treat the road as unknown.
Standard library only.
"""
import re
import sys
from pathlib import Path

SUFFIX = {
    "ROAD": "ROAD", "RD": "ROAD", "LANE": "LANE", "LN": "LANE", "DRIVE": "DRIVE", "DR": "DRIVE",
    "STREET": "STREET", "ST": "STREET", "AVENUE": "AVENUE", "AVE": "AVENUE", "HOLLOW": "HOLLOW",
    "HOLLER": "HOLLOW", "HOLLAR": "HOLLOW", "HOLLA": "HOLLOW", "BRANCH": "BRANCH", "CREEK": "CREEK",
    "CRICK": "CREEK", "FORK": "FORK", "PIKE": "PIKE", "RIDGE": "RIDGE", "HILL": "HILL", "WAY": "WAY",
    "COURT": "COURT", "CT": "COURT", "CIRCLE": "CIRCLE", "LOOP": "LOOP", "TRAIL": "TRAIL",
    "BOTTOM": "BOTTOM", "RUN": "RUN", "HIGHWAY": "HIGHWAY", "BOULEVARD": "BOULEVARD", "PLACE": "PLACE",
    "GAP": "GAP", "MOUNTAIN": "MOUNTAIN", "FLATS": "FLATS", "HEIGHTS": "HEIGHTS", "ESTATES": "ESTATES",
    # 2026-12-11: "SIOUX TERRACE" (= Sue Terrace) was never checked because TERRACE was not a road word
    "TERRACE": "TERRACE", "TER": "TERRACE", "TERR": "TERRACE", "ALLEY": "ALLEY", "SPUR": "SPUR",
    "PARKWAY": "PARKWAY", "PKWY": "PARKWAY", "BLVD": "BOULEVARD", "HWY": "HIGHWAY", "CIR": "CIRCLE",
    "PL": "PLACE", "TRL": "TRAIL", "TURNPIKE": "TURNPIKE", "CONNECTOR": "CONNECTOR", "SQUARE": "SQUARE",
    "PLAZA": "PLAZA", "ROW": "ROW", "ADDITION": "ADDITION",
}
STOP = {"THE", "ON", "TO", "OF", "FOR", "AND", "A", "AN", "AT", "IN", "OFF", "NEAR", "BY", "HE", "SHE",
        "IS", "WAS", "UP", "DOWN", "OUT", "RESPOND", "RESPONDING", "UNITS", "UNIT", "AREA", "WITH",
        "FROM", "THAT", "THIS", "THERE", "ITS", "GOING", "BE", "WILL", "REFERENCE", "ADVISED", "CALLER",
        "OLD", "NEW", "NORTH", "SOUTH", "EAST", "WEST", "OR", "BLOCK", "MILE", "PAST", "BEFORE", "AFTER",
        "STATION", "ENGINE", "MEDIC", "RESCUE", "SQUAD", "SIGNAL", "CODE", "COPY", "CLEAR", "ROUTE"}
ROUTE_WORDS = r"(?:STATE HIGHWAY|STATE ROUTE|STATE ROAD|STATE RTE|HIGHWAY|HWY|ROUTE|RT|KY|SR|WV|US HIGHWAY|US ROUTE|US|INTERSTATE|I)"
CROSS_WORDS = {"AND", "AT", "&", "NEAR", "OFF", "BY", "PAST"}


# --- sound key -----------------------------------------------------------------------------------
def unsilent(text):
    """Spell out silent endings the transcriber may write for a plain sound: SIOUX = SUE, BEAUX = BO."""
    t = re.sub(r"OUX\b", "U", text.upper())
    return re.sub(r"EAUX?\b", "O", t)


def skeleton(word):
    """Consonant skeleton for radio + accent matching. 'OKERA' -> 'AKR', 'OPHRAH' -> 'AFR'."""
    s = re.sub(r"[^A-Z]", "", word.upper())
    if not s:
        return ""
    for a, b in (("PH", "F"), ("GH", ""), ("CK", "K"), ("QU", "KW"), ("Q", "K"), ("X", "KS"), ("TH", "F"),
                 ("DG", "J"), ("WR", "R"), ("KN", "N"), ("SCH", "SK"), ("SH", "S"), ("CH", "K")):
        s = s.replace(a, b)
    s = re.sub(r"C(?=[EIY])", "S", s).replace("C", "K")
    s = s.translate(str.maketrans("ZVBGD", "SFPKT"))
    s = re.sub(r"ING$", "IN", s)  # dropped final G
    first = "A" if s[0] in "AEIOU" else s[0]
    rest = re.sub(r"[AEIOUYWH]", "", s[1:])
    out = first
    for ch in rest:
        if ch != out[-1]:
            out += ch
    return out


NEAR = {}
for pair, cost in ((("K", "F"), .5), (("P", "F"), .5), (("K", "P"), .5), (("T", "K"), .6), (("T", "P"), .6),
                   (("M", "N"), .4), (("L", "R"), .6), (("S", "F"), .6), (("J", "K"), .5), (("S", "J"), .6),
                   (("T", "F"), .6), (("N", "L"), .7)):
    NEAR[pair] = NEAR[pair[::-1]] = cost


def wdist(a, b):
    """Weighted edit distance on skeletons: near-sounding swaps cost less; a leading vowel or a
    trailing R/L/N is cheap to add or drop (drawl)."""
    n, m = len(a), len(b)
    d = [[0.0] * (m + 1) for _ in range(n + 1)]

    def indel(ch, pos, length):
        if pos == 0 and ch == "A":
            return .5
        if pos == length - 1 and ch in "RLN":
            return .6
        return 1.0
    for i in range(1, n + 1):
        d[i][0] = d[i - 1][0] + indel(a[i - 1], i - 1, n)
    for j in range(1, m + 1):
        d[0][j] = d[0][j - 1] + indel(b[j - 1], j - 1, m)
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            x, y = a[i - 1], b[j - 1]
            sub = 0.0 if x == y else NEAR.get((x, y), 1.0)
            d[i][j] = min(d[i - 1][j] + indel(x, i - 1, n), d[i][j - 1] + indel(y, j - 1, m), d[i - 1][j - 1] + sub)
    return d[n][m]


def jaro_winkler(s1, s2):
    if s1 == s2:
        return 1.0
    l1, l2 = len(s1), len(s2)
    if not l1 or not l2:
        return 0.0
    rng = max(l1, l2) // 2 - 1
    m1, m2 = [False] * l1, [False] * l2
    matches = 0
    for i in range(l1):
        for j in range(max(0, i - rng), min(i + rng + 1, l2)):
            if not m2[j] and s1[i] == s2[j]:
                m1[i] = m2[j] = True
                matches += 1
                break
    if not matches:
        return 0.0
    t, k = 0, 0
    for i in range(l1):
        if m1[i]:
            while not m2[k]:
                k += 1
            if s1[i] != s2[k]:
                t += 1
            k += 1
    j = (matches / l1 + matches / l2 + (matches - t / 2) / matches) / 3
    p = 0
    for a, b in zip(s1[:4], s2[:4]):
        if a != b:
            break
        p += 1
    return j + p * 0.1 * (1 - j)


def elide(text):
    """A D (or T) ending a word before a consonant is swallowed in speech: "POND CREEK" is said "PON CREEK"
    (2026-12-11: Nauvoo-Pond Creek Road came through as "NAPA CONCRETE")."""
    return re.sub(r"N[DT](?=[ -]+[^AEIOU\W])", "N", text)


def similarity(heard, core):
    """0..1: mostly the sound skeleton, partly the spelling."""
    h, c = elide(unsilent(heard)).replace(" ", "").replace("-", ""), elide(unsilent(core)).replace(" ", "").replace("-", "")
    a, b = skeleton(h), skeleton(c)
    if not a or not b:
        return 0.0
    sk = max(0.0, 1 - wdist(a, b) / max(len(a), len(b), 2))
    jw = jaro_winkler(h, c)
    return 0.65 * sk + 0.35 * jw


# --- road file -----------------------------------------------------------------------------------
def split_name(name):
    w = name.upper().replace(".", "").split()
    suf = None
    if len(w) > 1 and w[-1] in SUFFIX:  # only the last road word: "Wicker Hollow Road" -> WICKER HOLLOW
        suf = SUFFIX[w.pop()]
    return " ".join(w), suf


def load(slug):
    path = Path("local/roads") / f"{slug}.txt"
    if not path.exists():
        path = Path("roads") / f"{slug}.txt"
    if not path.exists():
        sys.exit(f"no road file {path}")
    roads, routes, cross, route_of = [], set(), {}, {}
    section = None
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("## "):
            section = line[3:].split(" (")[0].strip()
            continue
        if not line.strip() or line.startswith("#"):
            continue
        if section == "ROADS":
            core, suf = split_name(line.strip())
            if len(core.replace(" ", "")) >= 3 and not re.match(r"^(KY|US|SR|WV|I|CR|TR) ?\d", core):
                roads.append((line.strip(), core, suf))
        elif section == "ROUTE NUMBERS":
            routes.add(line.strip().upper())
        elif section == "ROUTE NAMES" and " = " in line:
            # "KY 207 = Bellefonte Road; Greenbo Boulevard": names of one route; its pieces join end to end
            route, names = line.split(" = ", 1)
            for n in names.split(";"):
                if n.strip():
                    route_of.setdefault(n.strip().upper(), set()).add(route.strip())
        elif section == "INTERSECTIONS" and " & " in line and " = " in line:
            pair = line.split(" = ")[0]
            a, b = (x.strip().upper() for x in pair.split(" & ", 1))
            cross.setdefault(a, set()).add(b)
            cross.setdefault(b, set()).add(a)
    return roads, routes, cross, route_of


# --- transcript ----------------------------------------------------------------------------------
def route_in(text, st_prefix, routes):
    """Route numbers named in the text, as they appear in the road file (KY 2, US 60, SR 7, I 64)."""
    found = set()
    for m in re.finditer(ROUTE_WORDS + r"\s*(\d{1,4}[A-Z]?)\b", text):
        word, num = m.group(0).rsplit(None, 1)[0] if " " in m.group(0) else m.group(0), m.group(1)
        cands = []
        if word.startswith("US"):
            cands = [f"US {num}"]
        elif word in ("I", "INTERSTATE"):
            cands = [f"I {num}"]
        else:
            cands = [f"{st_prefix} {num}", f"US {num}"]
        for c in cands:
            if c in routes:
                found.add(c)
                break
    return found


# words before a number that make it a unit, time or count, not a house number
NOT_HOUSE = {"SQUAD", "ENGINE", "MEDIC", "RESCUE", "STATION", "CODE", "SIGNAL", "UNIT", "UNITS", "TIME", "NOW",
             "MILE", "MARKER", "EXIT", "ROUTE", "HIGHWAY", "COUNTY", "TOWNSHIP", "STATE", "US", "KY", "SR", "WV",
             "I", "INTERSTATE", "TRUCK", "TANKER", "BRUSH", "LADDER", "CAR", "BATTALION", "CHIEF", "TEN", "TONE",
             "AGE", "AGED", "YEAR", "YEARS", "CHANNEL", "TAC", "OPS", "FIRE", "EMS", "AMBULANCE", "BOX"}


def phrases(text):
    """(heard words, suffix, word index) for each road-like phrase: 1-3 words before a road word; also
    1-3 words after a house number with no road word ("597 NAPA CONCRETE" = 597 Nauvoo-Pond Creek Road)."""
    t = re.sub(r"[^A-Z0-9& ]", " ", text.upper()).split()
    out = []
    for i, w in enumerate(t):
        if not re.fullmatch(r"\d{2,5}", w) or (i and t[i - 1] in NOT_HOUSE):
            continue
        # "THE 3100 BLOCK OF LOUISA": the name comes after "block of"
        at = i + 1
        if t[at:at + 2] == ["BLOCK", "OF"]:
            at += 3 if t[at + 2:at + 3] == ["THE"] else 2
        run = []
        for x in t[at:at + 3]:
            if x.isdigit() or x in STOP or x in SUFFIX or x in CROSS_WORDS:
                break
            run.append(x)
        if run and (at + len(run) >= len(t) or t[at + len(run)] not in SUFFIX):
            # the whole run, and without its last word ("NAPA CONCRETE RECEIVED"); one anchor, longest first
            for n in ([len(run), len(run) - 1] if len(run) >= 3 else [len(run)]):
                out.append((" ".join(run[:n]), None, at, t, -1 - i))
    for i, w in enumerate(t):
        if w not in SUFFIX:
            continue
        if i + 1 < len(t) and re.match(r"^\d", t[i + 1]):
            continue  # "STATE HIGHWAY 2", "COUNTY ROAD 31": a route number, not a name
        for n in (3, 2, 1):
            if i - n < 0:
                continue
            win = t[i - n:i]
            if any(x.isdigit() or x in STOP or x in SUFFIX for x in win):
                continue
            if " ".join(win) in ("STATE", "US", "COUNTY", "TOWNSHIP", "STATE ROUTE", "STATE HIGHWAY"):
                continue
            out.append((" ".join(win), SUFFIX[w], i - n, t, i))
    return out


def _upper_lower(name):
    """"UPPER GRAGSTON CREEK" -> "GRAGSTON CREEK": the upper or lower stretch of one hollow road."""
    m = re.match(r"^(UPPER|LOWER) (.+)$", name)
    return m.group(2) if m else None


def _meets(name, crossing, cross, route_of):
    """Cross roads this road really meets: an INTERSECTIONS line, or both are names of one route."""
    u = name.upper()
    out = []
    for c in sorted(crossing):
        if c == u:
            continue
        # UPPER/LOWER STRETCH (2026-12-17, Prichard: dispatch said "Centerville Road and Upper Gragston Creek
        # Road", but the map names the stretch that meets Centerville-Prichard Road plain "Gragston Creek"):
        # the cross road's upper or lower stretch counts when it joins the road this one meets.
        base_c, base_u = _upper_lower(c), _upper_lower(u)
        via = None
        if base_c and base_c in cross.get(u, set()) and base_c in cross.get(c, set()):
            via = base_c
        elif base_u and base_u in cross.get(c, set()) and base_u in cross.get(u, set()):
            via = base_u
        if c in cross.get(u, set()):
            out.append(c.title() if not re.match(r"^(KY|US|SR|WV|I) ", c) else c)
        elif via:
            out.append(f"{c.title()} (at {via.title()}: one road, its upper or lower stretch)")
        else:
            shared = route_of.get(u, set()) & route_of.get(c, set())
            if shared:
                out.append(f"{c.title()} (same route {sorted(shared)[0]})")
    return out


def _score(heard, suf, crossing, has_cross_word, roads, cross, route_of, after=None):
    scored = []
    for name, core, csuf in roads:
        sc = similarity(heard, core)
        # the heard road word may be part of the name: "NAVOO POND CREEK" = Nauvoo-Pond Creek Road
        whole = similarity(f"{heard} {suf}", core) if suf and SUFFIX.get(core.split()[-1]) == suf else 0
        if sc < 0.55 and whole < 0.55:
            continue
        why = []
        if whole > sc:
            sc = whole
        elif suf and csuf and suf == csuf:
            sc += 0.04
        elif suf and csuf and suf != csuf:
            sc -= 0.03
        meets = _meets(name, crossing, cross, route_of)
        if meets and has_cross_word:
            sc += 0.15
            why.append("meets " + ", ".join(meets))
        scored.append((sc, name, why))  # uncapped, so the suffix bonus still separates Road from Street
    scored.sort(reverse=True)
    # SAME SOUND: the heard name is only spelled differently (SIOUX TERRACE = Sue Terrace): the same sound
    # key and road word, and no other listed road shares them. auto-post.md lets it stand without a cross road.
    if scored and suf:
        key = skeleton(unsilent(heard).replace(" ", ""))
        same = [n for n, c, cs in roads if cs == suf and skeleton(unsilent(c).replace(" ", "")) == key]
        if len(same) == 1 and same[0] == scored[0][1] and scored[0][0] >= 0.86:
            scored[0][2].append("same sound")
        # The heard road word can be part of the name (2026-12-23, Elkhorn City house fire: "1217 ELLSWICK FORK
        # ROAD" = Elswick Fork Road scored 0.99, but Elswick Avenue, matched on "ELLSWICK" alone, kept it POSSIBLE):
        # when the full words said share a sound key with exactly one listed name, only the spelling differs.
        elif scored[0][0] >= 0.86 and not scored[0][2].count("same sound"):
            full = skeleton(unsilent(f"{heard} {suf}").replace(" ", ""))
            same = [n for n, c, cs in roads if SUFFIX.get(c.split()[-1]) == suf and (not after or cs == after)
                    and skeleton(unsilent(c).replace(" ", "")) == full]
            if len(same) == 1 and same[0] == scored[0][1]:
                scored[0][2].append("same sound")
    return scored


def match(slug, text, top=3):
    st_prefix = {"ky": "KY", "oh": "SR", "wv": "WV"}.get(slug.rsplit("-", 1)[-1], "KY")
    roads, routes, cross, route_of = load(slug)
    known = {core for _, core, _ in roads}
    text_u = text.upper()
    bare = []
    named_routes = route_in(text_u, st_prefix, routes)
    seen = set()
    found = []
    for heard, suf, start, toks, anchor in phrases(text_u):
        if heard in known and heard not in seen and suf is None:
            # NO ROAD WORD SAID (2026-12-29, Catlettsburg: "3100 BLOCK OF LOUISA" was written Louisa Road; it is Louisa Street)
            same = sorted({n for n, c, _ in roads if c == heard})
            if len(same) > 1:
                bare.append((f'heard "{heard}" (no road word said)', [
                    f'  -> listed as {"; ".join(same)}: do not pick one. Ask map_address with the house number and the name as said; '
                    'if that does not settle it, write the name without a road word']))
                seen.add(heard)
        if heard in known or heard in seen:
            continue
        seen.add(heard)
        # cross roads: routes in the text, plus known road names right around the phrase
        ctx = " ".join(toks[max(0, start - 8):start + 10])
        crossing = set(r for r in named_routes)
        for name, core, _ in roads:
            if core != heard and re.search(r"\b" + re.escape(core) + r"\b", ctx):
                crossing.add(name.upper())
        has_cross_word = bool(set(toks[max(0, start - 8):start + 10]) & CROSS_WORDS)
        # the road word right after ("ELLSWICK FORK" + ROAD), if any
        after = SUFFIX.get(toks[anchor + 1]) if suf and anchor + 1 < len(toks) else None
        found.append([heard, suf, start, anchor, crossing, has_cross_word, None, after])
    # pass 1: each phrase on its own; pass 2: two misheard roads named together ("BELFONT ROAD AND
    # GREENBOW BOULEVARD") cross-check each other through their best candidates
    for f in found:
        f[6] = _score(f[0], f[1], f[4], f[5], roads, cross, route_of, f[7])
    # twice: a road that only turns STRONG in the first cross-check ("CENTERVILLE ROAD" -> Centerville-Prichard
    # Road, through Gragston Creek) is then offered back to the road it was named with
    for _ in range(2):
        tops = [(f[2], f[6][0][1].upper()) for f in found if f[6] and f[6][0][0] >= 0.86]
        for f in found:
            extra = {name for st, name in tops if st != f[2] and abs(st - f[2]) <= 10}
            if extra - f[4]:
                f[4] = f[4] | extra
                f[6] = _score(f[0], f[1], f[4], f[5], roads, cross, route_of, f[7])
    by_anchor = {}
    for heard, suf, start, anchor, crossing, has_cross_word, scored, _after in found:
        best = scored[:top]
        lines = []
        for k, (sc, name, why) in enumerate(best):
            margin = sc - (best[k + 1][0] if k + 1 < len(best) else 0)
            verdict = "STRONG" if (sc >= 0.86 and (k > 0 or margin >= 0.06)) or (why and sc >= 0.80 and k == 0) else ("POSSIBLE" if sc >= 0.72 else "")
            if not verdict:
                continue
            if k > 0 and verdict == "STRONG":
                verdict = "POSSIBLE"
            lines.append(f'  -> {name}  score {min(sc, 1.0):.2f}  {verdict}' + (f"  ({'; '.join(why)})" if why else ""))
        top_score = min(best[0][0], 1.0) if best else 0
        # UPPER/LOWER STRETCH of a listed road on its own (2026-12-27, Lincoln WV: "259 UPPER BIG CREEK", the map has only
        # Big Creek Road; the matcher offered Bear Creek and Upton Creek). The file's point can be miles off the stretch.
        base = _upper_lower(f"{heard} {suf}" if suf else heard)
        stretch = next((n for n, c, _ in roads if base and base in (c.replace("-", " "), n.upper().replace("-", " "))), None)
        if stretch:
            top_score = 1.0
            lines = [f'  -> {stretch}  score 1.00  STRONG  (its upper or lower stretch: write the name as it was said, '
                     'and place it with map_address, not with the road file\'s point)'] + [x for x in lines if f"-> {stretch} " not in x]
        if not suf and not lines:
            continue  # words after a house number that sound like no road: a business or a name, not news
        prev = by_anchor.get(anchor)
        if anchor < 0 and prev is not None:
            continue  # after a house number: the longer reading that matched wins
        # A longer reading that still sounds like a road wins: "NAPA POND CREEK ROAD" is Nauvoo-Pond Creek Road
        # (0.86), not Pine Creek Road from "POND CREEK" alone (0.94). A shorter one wins only over a weak longer one.
        longer_ok = prev is not None and len(heard) > prev[2] and top_score >= 0.80
        shorter_ok = prev is not None and len(heard) < prev[2] and prev[0] < 0.80 and top_score > prev[0] + 0.02
        if prev is None or longer_ok or shorter_ok or (abs(top_score - prev[0]) <= 0.02 and len(heard) > prev[2]):
            head = f'heard "{heard} {suf}"' if suf else f'heard "{heard}" (after a house number, no road word)'
            by_anchor[anchor] = (top_score, (head, lines), len(heard))
    return bare + [v[1] for _, v in sorted(by_anchor.items())]


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    slug = sys.argv[1].lower()
    if not re.fullmatch(r"[a-z][a-z-]*-[a-z]{2}", slug):
        sys.exit("county must look like carter-ky")
    # "-" reads the transcript from stdin, so transcript text never has to pass through the shell.
    text = sys.stdin.read() if sys.argv[2:] == ["-"] else " ".join(sys.argv[2:])
    res = match(slug, text)
    if not res:
        print("no unknown road names found")
    for head, lines in res:
        print(head)
        print("\n".join(lines) if lines else "  (no good match: treat as unknown)")


if __name__ == "__main__":
    main()

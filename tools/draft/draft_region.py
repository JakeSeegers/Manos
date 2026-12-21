#!/usr/bin/env python3
"""Draft a resource list for one area. No AI model is used.

Steps:
  1. Search the web (Brave Search API) for each topic in the area.
  2. Keep pages from official and nonprofit sites. Skip review and directory sites.
  3. Read the pages (Tavily Extract API).
  4. Pull out phone numbers, hours, cost words and addresses with simple rules.
  5. Compare phone numbers between sources. Flag anything that does not match.
  6. Write a JSON file. Every listing is a DRAFT. A person must review it.

Every phone number in a draft was found as written in a source page.
The draft keeps the quote and the link, so a reviewer can check it fast.

Usage:
  python3 draft_region.py "Washtenaw County, MI" --out washtenaw.json
  python3 draft_region.py "Garfield County, MT" --season winter

Optional: --samhsa-miles 15 with --lat and --lon adds nearby mental health facilities from
FindTreatment.gov (SAMHSA). If that site stops answering, the tool skips it and goes on.

Keys: set BRAVE_API_KEY and TAVILY_API_KEY in your shell. Standard library only.
"""
import argparse
import datetime
import csv
import io
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter, defaultdict

BRAVE_URL = "https://api.search.brave.com/res/v1/web/search"
TAVILY_EXTRACT_URL = "https://api.tavily.com/extract"
UA = "manos-draft-tool/0.1"

# Groups follow the MHFA Action Plan idea: how soon does the person need help?
GROUPS = ["Tonight", "This week", "This month"]

TOPICS = [
    {"key": "crisis", "category": "Tonight", "urgency": "tonight",
     "query": "{place} 24/7 mental health crisis line mobile crisis",
     "kw": r"crisis|hotline|helpline|suicide|mobile|access line|cares",
     "tags": ["crisis"]},
    {"key": "warmline", "category": "This week", "urgency": "this-week",
     "query": "{place} peer support warm line",
     "kw": r"warm ?line|peer|support line|talk",
     "tags": ["peer support", "warm line"]},
    {"key": "substance", "category": "This week", "urgency": "this-week",
     "query": "{place} substance use treatment helpline recovery services",
     "kw": r"substance|recovery|treatment|addiction|opioid|overdose|helpline",
     "tags": ["substance use"]},
    {"key": "counseling", "category": "This month", "urgency": "this-month",
     "query": "{place} low cost sliding scale counseling community mental health",
     "kw": r"counsel|therap|mental health|sliding|behavioral",
     "tags": ["counseling", "low cost"]},
]
SEASON_TOPICS = {
    "winter": {"key": "warming", "category": "Tonight", "urgency": "tonight",
               "query": "{place} warming center winter emergency shelter",
               "kw": r"warming|shelter|cold|winter",
               "tags": ["warming-center", "seasonal"]},
    "summer": {"key": "cooling", "category": "Tonight", "urgency": "tonight",
               "query": "{place} cooling center heat relief",
               "kw": r"cooling|heat|shelter|relief",
               "tags": ["cooling-center", "seasonal"]},
}

KW_ALL = "|".join([t["kw"] for t in TOPICS] + [t["kw"] for t in SEASON_TOPICS.values()])
CRISIS_RE = re.compile(r"crisis|hotline|suicide|24\s*/\s*7|mobile crisis", re.I)

# National lines are written by a person, not found by search.
NATIONAL = [
    {"id": "national-988", "name": "988 Suicide & Crisis Lifeline", "category": "Tonight",
     "description": "Call or text 988, any time, for suicide, mental health or substance use crisis. Free.",
     "phone": "988", "hours": "24/7", "cost": "Free", "website": "https://988lifeline.org",
     "tags": ["crisis", "national", "24-7"], "urgency": "tonight"},
    {"id": "national-crisis-text-line", "name": "Crisis Text Line", "category": "Tonight",
     "description": "Text HOME to 741741 to chat with a trained crisis counselor.",
     "phone": "Text HOME to 741741", "hours": "24/7", "cost": "Free",
     "website": "https://www.crisistextline.org",
     "tags": ["crisis", "national", "text", "24-7"], "urgency": "tonight"},
]

BLOCK = ["yelp.", "facebook.", "tripadvisor.", "hospitalsandclinics.", "eldervoice.",
         "mapquest.", "yellowpages.", "zocdoc.", "healthgrades.", "linkedin.",
         "instagram.", "youtube.", "reddit.", "nextdoor.", "indeed.", "glassdoor.",
         "caring.com", "seniorly", "aplaceformom"]

PHONE_RE = re.compile(r"(?<!\d)(?:\+?1[\s.\-]?)?\(?([2-9]\d{2})\)?[\s.\-]+([2-9]\d{2})[\s.\-]+(\d{4})(?!\d)")
DAY_RE = re.compile(r"\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b", re.I)
TIME_RE = re.compile(r"\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)", re.I)
ALLDAY_RE = re.compile(r"24\s*/\s*7|24\s*hours|around the clock|any time of the day|day or night", re.I)
ADDR_RE = re.compile(r"\b\d{1,5}\s+[A-Z][\w.' ]{2,40}?,?\s+[A-Z][a-zA-Z .]{2,30},?\s+[A-Z]{2}\s+\d{5}\b")
SLIDING_RE = re.compile(r"sliding[- ]?(?:fee|scale)", re.I)
FREE_RE = re.compile(r"\b(?:free of charge|no cost|at no charge|no charge|free and confidential)\b", re.I)
INSUR_RE = re.compile(r"\b(?:medicaid|medicare|insurance)\b", re.I)


NOISE_RE = re.compile(r"vaccin|immuniz|cookie|skip to main|iframe|&lt;|&gt;|newsletter|subscribe|copyright|googletagmanager", re.I)


def window(line, start, end, width=110):
    a, b = max(0, start - width), min(len(line), end + width)
    return ("..." if a else "") + line[a:b].strip() + ("..." if b < len(line) else "")


def log(*a):
    print(*a, file=sys.stderr)


def slug(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")[:48] or "item"


def http_json(req, tries=2):
    for i in range(tries):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.loads(r.read().decode("utf-8", "replace"))
        except urllib.error.HTTPError as e:
            if e.code == 429 and i + 1 < tries:
                time.sleep(2.5)
                continue
            log(f"  HTTP {e.code} from {req.full_url.split('?')[0]}")
            return None
        except Exception as e:  # network problem, bad JSON
            log(f"  request failed: {e}")
            return None
    return None


SAMHSA_URL = "https://findtreatment.gov/locator/exportsAsJson/v2"


def digits(ph):
    return re.sub(r"\D", "", ph or "")[-10:]


def samhsa_rows(center, miles, limit):
    """Mental health facilities near the center, from FindTreatment.gov.
    Optional: if the site is down or refuses us, we log it and carry on."""
    q = {"sAddr": '"%s,%s"' % (center["lat"], center["lon"]), "limitType": 2,
         "limitValue": int(miles * 1609.34), "sType": "mh", "pageSize": limit, "page": 1, "sort": 0}
    req = urllib.request.Request(SAMHSA_URL + "?" + urllib.parse.urlencode(q),
                                 headers={"Accept": "application/json", "User-Agent": UA})
    d = http_json(req)
    if not d or "rows" not in d:
        log("  FindTreatment.gov gave no data: skipped")
        return []
    return d["rows"]


def ext_merge(merged, items, today, label):
    """Add rows from an outside list. A phone already found on the web gets one more
    source. A new phone becomes a draft listing that is marked 'not verified'."""
    by_digits = {digits(k): v for k, v in merged.items()}
    added = matched = 0
    for it in items:
        ph = digits(it["phone"])
        if len(ph) != 10:
            continue
        src = {"url": it["url"], "tier": "official", "title": it["title"], "phoneQuote": it["quote"], "fetched": today}
        if ph in by_digits:
            item = by_digits[ph]
            item["sources"].append(src)
            for k in ("address", "cost", "insurance"):
                if it.get(k) and not item.get(k):
                    item[k] = it[k]
            matched += 1
            continue
        phone = "%s-%s-%s" % (ph[:3], ph[3:6], ph[6:])
        site = it.get("website") or ""
        if site and not site.startswith("http"):
            site = "https://" + site
        merged[phone] = {
            "id": "%s-%s" % (slug(it["name"]), ph[-4:]),
            "name": it["name"][:100],
            "category": it["category"],
            "urgency": it["urgency"],
            "description": it.get("description", ""),
            "phone": phone,
            "hours": it.get("hours", ""),
            "address": it.get("address", ""),
            "website": site,
            "cost": it.get("cost", ""),
            "insurance": it.get("insurance", ""),
            "tags": it["tags"],
            "sources": [src],
            "lastVerified": None,
            "review": {"status": "draft", "flags": [], "confidence": ""},
            "_tier": TIER_RANK["official"],
            "_place": True,
            "_ext": (label, it["flag"]),
        }
        added += 1
    log("  %s: %d rows, %d match web finds, %d new" % (label, len(items), matched, added))


def samhsa_items(rows):
    out = []
    for r in rows:
        svc = {s.get("f2"): s.get("f3", "") for s in r.get("services", [])}
        name = " - ".join(x for x in (r.get("name1"), r.get("name2")) if x)
        addr = ", ".join(x for x in (r.get("street1"), r.get("city"), r.get("state"), r.get("zip")) if x)
        crisis = "EMS" in svc
        out.append({
            "phone": r.get("phone") or r.get("intake1"), "name": name, "address": addr, "website": r.get("website"),
            "description": svc.get("TC", ""), "insurance": svc.get("PAY", ""),
            "cost": "Sliding fee scale (fee is based on income)" if "PYAS" in svc else "",
            "category": "This week" if crisis else "This month", "urgency": "this-week" if crisis else "this-month",
            "tags": ["samhsa"] + (["crisis-services"] if crisis else []),
            "url": "https://findtreatment.gov", "title": "SAMHSA FindTreatment.gov listing",
            "quote": "%s, %s (phone %s)" % (name, addr, r.get("phone")),
            "flag": "from SAMHSA FindTreatment.gov only: survey data, may be old. Call or check the website before you publish",
        })
    return out


HRSA_URL = "https://data.hrsa.gov/DataDownload/DD_Files/Health_Center_Service_Delivery_and_LookAlike_Sites.csv"


def miles_between(lat1, lon1, lat2, lon2):
    p = math.pi / 180
    h = 0.5 - math.cos((lat2 - lat1) * p) / 2 + math.cos(lat1 * p) * math.cos(lat2 * p) * (1 - math.cos((lon2 - lon1) * p)) / 2
    return 3958.8 * 2 * math.asin(math.sqrt(h))


def hrsa_items(center, miles, limit=25):
    """Federally funded health centers near the center (HRSA CSV). They must offer a sliding fee.
    The file does not say which sites offer counseling, so every row gets a check flag."""
    try:
        req = urllib.request.Request(HRSA_URL, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=120) as r:
            text = r.read().decode("utf-8-sig", "replace")
    except Exception as e:
        log("  HRSA download failed: %s: skipped" % e)
        return []
    found = []
    for row in csv.DictReader(io.StringIO(text)):
        if (row.get("Site Status Description") or "").strip() != "Active":
            continue
        try:
            lat, lon = float(row["Geocoding Artifact Address Primary Y Coordinate"]), float(row["Geocoding Artifact Address Primary X Coordinate"])
        except (KeyError, ValueError):
            continue
        d = miles_between(center["lat"], center["lon"], lat, lon)
        if d <= miles:
            found.append((d, row))
    found.sort(key=lambda x: x[0])
    out = []
    for d, row in found[:limit]:
        name = row.get("Site Name", "").strip().title()
        addr = ", ".join(x for x in (row.get("Site Address", "").title(), row.get("Site City", "").title(),
                                      row.get("Site State Abbreviation"), (row.get("Site Postal Code") or "")[:5]) if x)
        hrs = (row.get("Operating Hours per Week") or "").split(".")[0]
        out.append({
            "phone": row.get("Site Telephone Number"), "name": name, "address": addr, "website": row.get("Site Web Address"),
            "description": "Federally funded health center. Primary care; many offer counseling.",
            "cost": "Sliding fee scale based on income (required for federally funded health centers)",
            "category": "This month", "urgency": "this-month", "tags": ["health-center", "sliding-scale"],
            "url": "https://data.hrsa.gov/data/download", "title": "HRSA health center site list",
            "quote": "%s, %s (phone %s, open %s hours a week, %.1f miles from center)" % (name, addr, row.get("Site Telephone Number"), hrs or "?", d),
            "flag": "from the HRSA site list only: it does not say whether this site offers counseling. Check before you publish",
        })
    return out


NPI_URL = "https://npiregistry.cms.hhs.gov/api/"
NPI_SKIP = re.compile(r"speech|physical therapy|dental|chiropract|optom|pharmac", re.I)
NPI_KEEP = re.compile(r"counsel|psycholog|social work|mental health|behavior|substance|psychiatr|marriage|addiction", re.I)


def npi_items(zips, state, limit=25, min_year=2023):
    """Counseling organizations from the NPI Registry. It has name, phone, address and a
    last-updated date. It has no cost, no hours and no crisis information."""
    seen, out = set(), []
    for z in zips:
        q = {"version": "2.1", "postal_code": z, "enumeration_type": "NPI-2", "limit": 200}
        if state:
            q["state"] = state
        d = http_json(urllib.request.Request(NPI_URL + "?" + urllib.parse.urlencode(q), headers={"User-Agent": UA}))
        for r in (d or {}).get("results", []):
            b = r.get("basic", {})
            upd = (b.get("last_updated") or "")[:4]
            tax = " ".join((t.get("desc") or "") for t in r.get("taxonomies", []) if t.get("primary"))
            loc = next((a for a in r.get("addresses", []) if a.get("address_purpose") == "LOCATION"), None)
            if not loc or not NPI_KEEP.search(tax) or not upd.isdigit() or int(upd) < min_year:
                continue
            ph = digits(loc.get("telephone_number"))
            if len(ph) != 10 or ph in seen:
                continue
            seen.add(ph)
            name = re.sub(r"\b(Llc|Pllc|Pc|Md|Psyd|Inc|Llp)\b", lambda m: m.group(1).upper(), (b.get("organization_name") or "").title())
            if NPI_SKIP.search(name):
                continue
            addr = ", ".join(x for x in ((loc.get("address_1") or "").title(), (loc.get("city") or "").title(), loc.get("state"), (loc.get("postal_code") or "")[:5]) if x)
            out.append((b.get("last_updated") or "", {
                "phone": loc.get("telephone_number"), "name": name, "address": addr,
                "description": tax, "category": "This month", "urgency": "this-month", "tags": ["counseling", "npi"],
                "url": "https://npiregistry.cms.hhs.gov/provider-view/" + str(r.get("number")), "title": "NPI Registry record",
                "quote": "%s, %s (phone %s, record updated %s, type: %s)" % (name, addr, loc.get("telephone_number"), b.get("last_updated"), tax),
                "flag": "from the NPI Registry only: it shows the provider exists, not cost, hours or if they take new clients. Call before you publish",
            }))
    out.sort(key=lambda x: x[0], reverse=True)
    return [x[1] for x in out[:limit]]


def brave_search(query, count=10):
    url = BRAVE_URL + "?" + urllib.parse.urlencode({"q": query, "country": "us", "count": count})
    headers = {"Accept": "application/json", "User-Agent": UA}
    if os.environ.get("BRAVE_API_KEY"):
        headers["X-Subscription-Token"] = os.environ["BRAVE_API_KEY"]
    d = http_json(urllib.request.Request(url, headers=headers))
    return (d or {}).get("web", {}).get("results", [])


def tavily_extract(urls):
    out = {}
    for i in range(0, len(urls), 10):
        batch = urls[i:i + 10]
        headers = {"Content-Type": "application/json", "User-Agent": UA}
        if os.environ.get("TAVILY_API_KEY"):
            headers["Authorization"] = "Bearer " + os.environ["TAVILY_API_KEY"]
        body = json.dumps({"urls": batch}).encode()
        d = http_json(urllib.request.Request(TAVILY_EXTRACT_URL, data=body, headers=headers, method="POST"))
        for r in (d or {}).get("results", []):
            out[r["url"]] = r.get("raw_content") or ""
    return out


def tier(url):
    host = (urllib.parse.urlparse(url).hostname or "").lower()
    if any(b in host for b in BLOCK):
        return "blocked"
    if host.endswith((".gov", ".mil", ".edu")) or re.search(r"\.us$", host) or ".state." in host:
        return "official"
    if host.endswith(".org"):
        return "org"
    return "other"


TIER_RANK = {"official": 0, "org": 1, "other": 2}


def pick_pages(results, per_topic):
    cands = []
    for rank, r in enumerate(results):
        t = tier(r.get("url", ""))
        if t != "blocked":
            cands.append((TIER_RANK[t], rank, r, t))
    cands.sort(key=lambda x: (x[0], x[1]))
    good = [c for c in cands if c[3] in ("official", "org")][:per_topic]
    if len(good) < 2:  # not enough official pages: fall back, and say so
        good += [c for c in cands if c[3] == "other"][: 2 - len(good)]
    return [(c[2], c[3]) for c in good]


def cat_of(t, p):
    return "Tonight" if p["crisis_near"] else t["category"]


def urg_of(t, p):
    return "tonight" if p["crisis_near"] else t["urgency"]


def clean(text):
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text)  # markdown links
    text = re.sub(r"[*_`#>]+", " ", text)
    return re.sub(r"[ \t\u00a0]+", " ", text).strip()


def fmt_phone(m):
    return f"({m.group(1)}) {m.group(2)}-{m.group(3)}"


def parse_page(content, kw):
    kw_re = re.compile(kw, re.I)
    lines = [clean(l) for l in content[:30000].splitlines()]
    lines = [l for l in lines if l]
    heading = None
    for l in content.splitlines():
        if l.startswith("# "):
            heading = clean(l)
            break
    phones = []  # (formatted, quote, score)
    for l in lines:
        if NOISE_RE.search(l[:400]):
            continue
        for m in PHONE_RE.finditer(l):
            if "fax" in l[max(0, m.start() - 14):m.start()].lower():
                continue
            near = l[max(0, m.start() - 160):m.end() + 160]
            score = 2 if kw_re.search(near) else 0
            phones.append((fmt_phone(m), window(l, m.start(), m.end()), score))
    counts = Counter(p for p, _, _ in phones)
    score_sum = Counter()
    best_quote = {}
    best_q_score = {}
    for p, q, sc in phones:
        score_sum[p] += sc
        if sc > best_q_score.get(p, -1):
            best_q_score[p] = sc
            best_quote[p] = q
    first_quote = best_quote
    primary = None
    if counts:
        ranked = sorted(counts, key=lambda x: (-score_sum[x], -counts[x]))
        if score_sum[ranked[0]] > 0:
            primary = ranked[0]
    hours = hours_quote = None
    allday = None
    for l in lines:
        if allday is None and ALLDAY_RE.search(l):
            allday = l[:240]
        if hours is None and DAY_RE.search(l) and TIME_RE.search(l):
            hours = l[:160]
    addr = ADDR_RE.search(" ".join(lines[:200]))
    cost = []
    cost_quote = None
    for l in lines:
        for rx, label in ((SLIDING_RE, "Sliding fee scale"), (FREE_RE, "Free"), (INSUR_RE, "Insurance or Medicaid mentioned")):
            if rx.search(l) and label not in cost:
                cost.append(label)
                cost_quote = cost_quote or l[:240]
    desc = None
    for l in lines:
        if len(l) >= 60 and kw_re.search(l) and not NOISE_RE.search(l) and not PHONE_RE.fullmatch(l):
            desc = l[:300]
            break
    crisis_near = bool(primary and CRISIS_RE.search(best_quote.get(primary, "")))
    return {"heading": heading, "phones": counts, "primary": primary, "crisis_near": crisis_near, "first_quote": first_quote,
            "hours": hours, "allday": allday, "address": addr.group(0) if addr else None,
            "cost": cost, "cost_quote": cost_quote, "desc": desc}


def site_name(title, url):
    host = (urllib.parse.urlparse(url).hostname or "").replace("www.", "")
    return host


def build(place, topics, per_topic, pause, zips=None, center=None, email=None, samhsa_miles=0, hrsa_miles=0, npi_state=None, use_npi=False):
    today = datetime.date.today().isoformat()
    place_key = re.sub(r"\s+(county|parish|borough)\b.*", "", place.split(",")[0].strip(), flags=re.I)
    search_log = []
    picked = {}  # topic key -> [(result, tier)]
    for t in topics:
        q = t["query"].format(place=place)
        log(f"Searching: {q}")
        res = brave_search(q)
        search_log.append({"topic": t["key"], "query": q, "results": len(res)})
        picked[t["key"]] = pick_pages(res, per_topic)
        time.sleep(pause)
    urls = sorted({r["url"] for lst in picked.values() for r, _ in lst})
    log(f"Reading {len(urls)} pages")
    pages = tavily_extract(urls)

    # phone -> domains that show it, per topic (for cross-checking)
    drafts_by_topic = defaultdict(list)
    leads = []
    for t in topics:
        for r, tr in picked[t["key"]]:
            url = r["url"]
            content = pages.get(url)
            if not content:
                leads.append({"url": url, "topic": t["key"], "tier": tr, "why": "page could not be read"})
                continue
            p = parse_page(content, KW_ALL)
            p["place_ok"] = bool(re.search(re.escape(place_key), content, re.I))
            n = len(p["phones"])
            title = p["heading"] or r.get("title") or url
            if n == 0 or n > 4 or not p["primary"]:
                why = ("no phone number found" if n == 0 else
                       "list page: many services on one page, read by hand" if n > 4 else
                       "phone numbers found, but none next to words about this topic")
                leads.append({"url": url, "topic": t["key"], "tier": tr, "title": title[:120],
                              "phones_found": [x for x, _ in p["phones"].most_common(12)], "why": why})
                continue
            drafts_by_topic[t["key"]].append((t, r, tr, p, title))

    seen_urls = set()
    leads = [l for l in leads if not (l["url"] in seen_urls or seen_urls.add(l["url"]))]

    # One listing per phone number, across all topics.
    global_hosts = defaultdict(set)
    for group in drafts_by_topic.values():
        for _, r, _, p, _ in group:
            host = urllib.parse.urlparse(r["url"]).hostname or ""
            for ph in p["phones"]:
                global_hosts[ph].add(host)
    topic_consensus = {}
    for key, group in drafts_by_topic.items():
        seen = defaultdict(set)
        for _, r, _, p, _ in group:
            host = urllib.parse.urlparse(r["url"]).hostname or ""
            for ph in p["phones"]:
                seen[ph].add(host)
        if seen:
            best = max(seen.items(), key=lambda kv: len(kv[1]))
            if len(best[1]) >= 2:
                topic_consensus[key] = best[0]
    group_rank = {g: i for i, g in enumerate(GROUPS)}
    merged = {}
    for t in topics:
        for _, r, tr, p, title in drafts_by_topic.get(t["key"], []):
            primary = p["primary"]
            src = {"url": r["url"], "tier": tr, "title": (r.get("title") or "")[:120],
                   "phoneQuote": p["first_quote"][primary], "fetched": today}
            if p["cost_quote"]:
                src["costQuote"] = p["cost_quote"]
            if p["hours"]:
                src["hoursQuote"] = p["hours"]
            tags = list(t["tags"]) + (["24-7"] if p["allday"] else [])
            alt = [x for x, _ in p["phones"].most_common(3) if x != primary][:1]
            if primary in merged:
                item = merged[primary]
                item["sources"].append(src)
                item["_place"] = item["_place"] or p["place_ok"]
                item["tags"] = sorted(set(item["tags"]) | set(tags))
                if group_rank[cat_of(t, p)] < group_rank[item["category"]]:
                    item["category"], item["urgency"] = cat_of(t, p), urg_of(t, p)
                for k, v in (("hours", p["hours"] or ("24/7" if p["allday"] else "")),
                             ("address", p["address"]), ("altPhone", alt[0] if alt else None),
                             ("cost", "; ".join(p["cost"]))):
                    if v and not item.get(k):
                        item[k] = v
                if TIER_RANK[tr] < item["_tier"]:  # better source: use its name and text
                    item.update({"name": title[:100], "website": r["url"], "_tier": TIER_RANK[tr]})
                    if p["desc"]:
                        item["description"] = p["desc"]
                continue
            cat, urg = (("Tonight", "tonight") if p["crisis_near"] else (t["category"], t["urgency"]))
            item = {
                "id": f"{slug(title)}-{primary[-4:]}",
                "name": title[:100],
                "category": cat,
                "urgency": urg,
                "description": p["desc"] or "",
                "phone": primary,
                "hours": p["hours"] or ("24/7" if p["allday"] else ""),
                "website": r["url"],
                "cost": "; ".join(p["cost"]),
                "tags": tags,
                "sources": [src],
                "lastVerified": None,
                "review": {"status": "draft", "flags": [], "confidence": ""},
                "_tier": TIER_RANK[tr],
                "_place": p["place_ok"],
            }
            if alt:
                item["altPhone"] = alt[0]
            if p["address"]:
                item["address"] = p["address"]
            merged[primary] = item
    if samhsa_miles and center:
        ext_merge(merged, samhsa_items(samhsa_rows(center, samhsa_miles, 25)), today, "FindTreatment.gov")
    if hrsa_miles and center:
        ext_merge(merged, hrsa_items(center, hrsa_miles), today, "HRSA health centers")
    if use_npi and zips:
        ext_merge(merged, npi_items(zips, npi_state), today, "NPI Registry")
    resources = []
    for primary, item in merged.items():
        hosts = {urllib.parse.urlparse(s["url"]).hostname for s in item["sources"]} | global_hosts.get(primary, set())
        flags = ["name comes from the page heading: replace with the provider name"]
        ext = item.pop("_ext", None)
        if ext:
            flags = [ext[1]]
            item["review"]["confidence"] = ext[0] + " only"
        elif len(hosts) >= 2:
            item["review"]["confidence"] = "phone seen on %d sites" % len(hosts)
        else:
            item["review"]["confidence"] = "phone seen on 1 site only"
            flags.append("single source: call to confirm the number")
        for key, cons in topic_consensus.items():
            if primary != cons and any(s["url"] == x[1]["url"] for x in drafts_by_topic[key] for s in item["sources"]):
                flags.append(f"differs from {cons}, which more sites list for the '{key}' topic")
                break
        if min(TIER_RANK[s["tier"]] for s in item["sources"]) == TIER_RANK["other"]:
            flags.append("not an official or nonprofit site")
        if not item.pop("_place", True):
            flags.append(f"no source page mentions '{place_key}': it may be for another area")
        if not ext:
            flags.append("check the quote: this tool does not understand sentences, so the phone may belong to a different service")
        if not item["hours"]:
            flags.append("hours not found")
        if not item["cost"]:
            flags.append("cost not found")
        item["review"]["flags"] = flags
        item.pop("_tier", None)
        resources.append(item)
    resources.sort(key=lambda r: (group_rank[r["category"]], -len(r["sources"])))
    national = []
    for n in NATIONAL:
        n = dict(n)
        n["sources"] = []
        n["lastVerified"] = None
        n["review"] = {"status": "hard-coded", "flags": ["written by the tool author, not found by search: confirm before you publish"],
                       "confidence": "national line"}
        national.append(n)
    all_res = national + resources
    return {
        "area": place,
        "updated": today,
        "sourceNote": "DRAFT made by a tool. Not reviewed. Do not give this list to learners until a person has checked every entry.",
        "categoryOrder": GROUPS,
        **({"zips": zips} if zips else {}),
        **({"center": center} if center else {}),
        **({"reportEmail": email} if email else {}),
        "resources": all_res,
        "leads": leads,
        "run": {"searches": search_log, "pagesRead": len(pages), "date": today},
    }


def report(d):
    print(f"\nDraft for: {d['area']}")
    print(f"Listings: {len(d['resources'])}   Pages to read by hand (leads): {len(d['leads'])}\n")
    for r in d["resources"]:
        print(f"[{r['category']}] {r['name'][:60]}")
        print(f"    phone: {r['phone']}   {r['review']['confidence']}   sources: {len(r['sources'])}")
        for f in r["review"]["flags"][1:] if r["review"]["status"] == "draft" else r["review"]["flags"]:
            print(f"    ! {f}")
    if d["leads"]:
        print("\nLeads (not turned into listings):")
        for l in d["leads"]:
            print(f"  - {l['url'][:90]}  ({l['why']})")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("place", help='Place name. Use the full state name and the main town, for example "Garfield County, Montana (Jordan)"')
    ap.add_argument("--out", default="draft.json")
    ap.add_argument("--season", choices=sorted(SEASON_TOPICS), help="add warming or cooling centers")
    ap.add_argument("--per-topic", type=int, default=3, help="pages to read for each topic")
    ap.add_argument("--zips", help="comma list of ZIP codes this area covers, for the app's ZIP box")
    ap.add_argument("--lat", type=float, help="latitude of the area center, for weather alerts")
    ap.add_argument("--lon", type=float, help="longitude of the area center, for weather alerts")
    ap.add_argument("--email", help="address for the app's 'Report a problem' button (it will be public)")
    ap.add_argument("--samhsa-miles", type=float, default=0, metavar="MILES",
                    help="also add mental health facilities from FindTreatment.gov within this many miles of --lat/--lon (optional, may stop working)")
    ap.add_argument("--hrsa-miles", type=float, default=0, metavar="MILES",
                    help="also add federally funded health centers (HRSA, sliding fee) within this many miles of --lat/--lon")
    ap.add_argument("--npi", action="store_true", help="also add counseling organizations from the NPI Registry for the --zips")
    ap.add_argument("--state", help="two-letter state for the NPI search, for example MI")
    ap.add_argument("--pause", type=float, default=1.2, help="seconds between searches (free plan limit)")
    a = ap.parse_args()
    topics = list(TOPICS)
    if a.season:
        topics.append(SEASON_TOPICS[a.season])
    zips = [z.strip() for z in a.zips.split(",") if re.fullmatch(r"\d{5}", z.strip())] if a.zips else None
    center = {"lat": a.lat, "lon": a.lon} if a.lat is not None and a.lon is not None else None
    d = build(a.place, topics, a.per_topic, a.pause, zips, center, a.email, a.samhsa_miles, a.hrsa_miles, (a.state or '').upper() or None, a.npi)
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(d, f, indent=2, ensure_ascii=False)
    report(d)
    print(f"\nSaved: {a.out}")


if __name__ == "__main__":
    main()

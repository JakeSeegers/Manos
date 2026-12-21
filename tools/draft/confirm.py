#!/usr/bin/env python3
"""Record that a person checked a listing. Standard library only.

  python3 confirm.py washtenaw-mi delonis-center --by "Jane Doe (MHFA instructor)" --method called
  python3 confirm.py washtenaw-mi --list-unverified

It sets `confirmedBy` and `lastVerified` (today, or --date) on the listing in regions/<region>.json,
and adds one line to regions/confirmations.jsonl so there is a history.
Only run this after a person really called, visited or checked the listing's own website.
"""
import argparse
import datetime
import json
import os
import re
import sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "regions")
METHODS = ("called", "visited", "website", "other")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("region")
    ap.add_argument("listing", nargs="?")
    ap.add_argument("--by", help='Name and role, for example "Jane Doe (MHFA instructor)"')
    ap.add_argument("--method", choices=METHODS)
    ap.add_argument("--date", help="YYYY-MM-DD (default: today)")
    ap.add_argument("--note", default="")
    ap.add_argument("--list-unverified", action="store_true")
    a = ap.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9._-]+", a.region):
        sys.exit("Bad region name.")
    path = os.path.join(ROOT, a.region + ".json")
    with open(path, encoding="utf-8") as f:
        d = json.load(f)
    if a.list_unverified:
        for r in d["resources"]:
            print(("[confirmed] " if r.get("confirmedBy") else "[no person yet] ") + r["id"] + "  " + r["name"][:60])
        return
    if not (a.listing and a.by and a.method):
        sys.exit("Give a listing id, --by and --method.")
    date = a.date or datetime.date.today().isoformat()
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", date):
        sys.exit("Date must look like 2026-12-21.")
    r = next((x for x in d["resources"] if x["id"] == a.listing), None)
    if not r:
        sys.exit("No listing with that id. Use --list-unverified to see the ids.")
    r["confirmedBy"] = a.by.strip()[:80]
    r["lastVerified"] = date
    with open(path, "w", encoding="utf-8") as f:
        json.dump(d, f, indent=2, ensure_ascii=False)
        f.write("\n")
    with open(os.path.join(ROOT, "confirmations.jsonl"), "a", encoding="utf-8") as f:
        f.write(json.dumps({"region": a.region, "listing": a.listing, "by": r["confirmedBy"], "method": a.method,
                            "date": date, "note": a.note[:300]}, ensure_ascii=False) + "\n")
    print(f"Recorded: {r['name']} confirmed by {r['confirmedBy']} on {date} ({a.method}).")


if __name__ == "__main__":
    main()

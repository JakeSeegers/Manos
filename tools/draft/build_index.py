#!/usr/bin/env python3
"""Build regions/index.json from the region files in regions/.

A region file can carry "zips" (a list of 5-digit ZIP codes) and "zipPrefixes"
(a list of short ZIP starts, such as "481"). The app matches an exact ZIP first,
then the longest prefix.

Usage: python3 tools/draft/build_index.py
"""
import datetime
import glob
import json
import os

root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "regions")
regions = []
for path in sorted(glob.glob(os.path.join(root, "*.json"))):
    name = os.path.basename(path)
    if name == "index.json":
        continue
    with open(path, encoding="utf-8") as f:
        d = json.load(f)
    regions.append({
        "id": name[:-5],
        "name": d.get("area", name[:-5]),
        "file": "regions/" + name,
        "zips": d.get("zips", []),
        "zipPrefixes": d.get("zipPrefixes", []),
    })
with open(os.path.join(root, "index.json"), "w", encoding="utf-8") as f:
    json.dump({"updated": datetime.date.today().isoformat(), "regions": regions}, f, indent=2)
    f.write("\n")
print("Wrote regions/index.json with %d region(s)" % len(regions))

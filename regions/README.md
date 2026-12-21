# Region files

Each file here is a resource list for one area. The ZIP box in the app uses `index.json` to pick a file.

- `index.json` lists the regions and which ZIP codes (or ZIP prefixes) each one covers.
- If a ZIP has no region, the app shows the national lines (988, Crisis Text Line, 211).
- `sample-county.json` is demo data. Enter ZIP `00000` to see it.

## Add a real region
1. Make a draft: `python3 tools/draft/draft_region.py "Garfield County, Montana (Jordan)" --zips 59337 --lat 47.33 --lon -106.9 --out regions/garfield-mt.json`
2. A person checks every entry and sets `lastVerified` to the date they confirmed it.
3. Rebuild the index: `python3 tools/draft/build_index.py`
4. Commit the files.

Do not publish a draft that no one has reviewed.

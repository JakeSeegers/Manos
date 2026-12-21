# Draft tool for area resource lists

This tool makes a **draft** resource list for one area. It uses no AI model.
A person must review every entry before learners see it.

## What it does
1. Searches the web with Brave Search for four topics: crisis, peer support, substance use, counseling. Add `--season winter` for warming centers, or `--season summer` for cooling centers.
2. Keeps pages from `.gov`, `.org`, `.edu` and `.us` sites. It skips review and directory sites.
3. Reads the pages with Tavily Extract.
4. Pulls out phone numbers, hours, cost words and addresses with simple rules.
5. Groups the results as **Tonight**, **This week** and **This month**.
6. Merges listings that share a phone number, and counts how many sites show it.
7. Writes a JSON file. The file loads into the app, which ignores the extra fields.

## How to run
You need Python 3. You need no other packages.

```bash
export BRAVE_API_KEY="your key"
export TAVILY_API_KEY="your key"
python3 tools/draft/draft_region.py "Garfield County, Montana (Jordan)" --season winter --out draft.json
```

To make a region file for the app's ZIP box, add the ZIP codes and the area's center point (for weather alerts). Add `--email` only if you want the "Report a problem" button to open an email to you. That address is public.

```bash
python3 tools/draft/draft_region.py "Garfield County, Montana (Jordan)" --zips 59337 --lat 47.33 --lon -106.9 --out regions/garfield-mt.json
python3 tools/draft/build_index.py
```

See `regions/README.md` for the full steps.

Use the full state name and the main town. A short name such as "Garfield County, MT" can find pages for other places.

## What every listing carries
- `sources`: the page link and a short quote around each phone number. Read the quote first.
- `review.flags`: things to check. Examples: only one site shows this number, no page mentions the place, hours not found.
- `lastVerified`: empty until a person confirms the entry.
- `review.status`: `draft`, or `hard-coded` for 988 and the Crisis Text Line.

## Leads
`leads` lists pages the tool did not turn into listings. Most are list pages with many services, such as a county guide. These are often the best sources. Read them by hand.

## Known limits (tested on two areas)
- The tool does not understand sentences. In one test it took a child advocacy referral number as a counseling number. The quote made this easy to see.
- Names come from page headings. Replace them with the provider name.
- Pages with many phone numbers go to leads, so the best local guides are not turned into listings.
- A rural area gives less. Garfield County, MT gave no local listings, only leads.
- Nothing here checks that a number still works. Call it.

## Rules for use
- Never publish a draft without review.
- Keep the source link for every entry.
- Do not put API keys in files in this repository.

## Optional: FindTreatment.gov (SAMHSA)

Add `--samhsa-miles 15 --lat 42.28 --lon -83.74` to also pull mental health facilities near the area center.
- A phone that the web search also found gets one more source. A new phone becomes a draft marked "SAMHSA listing only".
- Facilities with the crisis-services code go to "This week". The rest go to "This month". Sliding fee and insurance are filled in when listed.
- It has no hours and no verified date. Some phones are central or telehealth lines, so call before you publish.
- It is an open export with no key. Nothing says we may rely on it. If it stops working, the tool skips it and the rest still runs.

## Optional: HRSA health centers and NPI Registry

- `--hrsa-miles 10` (needs `--lat` and `--lon`): federally funded health centers from the HRSA site list. They must offer a sliding fee. The file does not say if a site offers counseling, so each row is flagged "check before you publish". The quote shows the hours per week and the distance.
- `--npi --zips 48103,48104 --state MI`: counseling organizations from the NPI Registry for those ZIPs. It keeps records updated since 2023 and drops speech, dental and similar. It has no cost, hours or crisis information. Phones can be a billing office or another state (check the area code), so call before you publish.
- Both go to "This month" and are marked "not verified". A phone that web search also found gets one more source.
- If a site is down, the tool skips it.

## Optional: fill fields with Claude (`enrich_llm.py`)

Run it on your own computer after `draft_region.py`. It reads each listing's page, asks Claude for hours, cost,
intake, languages and tags (only tags from `taxonomy.json`), and checks every answer in code.

```bash
export ANTHROPIC_API_KEY=...   # never commit it
export TAVILY_API_KEY=...
python3 enrich_llm.py draft.json --limit 3 --out enriched.json
```

- A field with no quote that matches the page text is dropped. Times must appear in their quote.
- The phone, `lastVerified` and urgency are not set by the model. Urgency comes from the tags by rule.
- The checks catch invented facts. They cannot catch a page that says something wrong, so a person confirms.
- Cloud sessions cannot save an Anthropic key as a network secret, so run this step locally.

## Recording a confirmation (no login needed)

After a person calls, visits or checks a listing's own website:

```bash
python3 tools/draft/confirm.py washtenaw-mi delonis-center --by "Jane Doe (MHFA instructor)" --method called
python3 tools/draft/confirm.py washtenaw-mi --list-unverified    # see which listings no person has confirmed
```

It sets `confirmedBy` and `lastVerified` on the listing and adds a line to `regions/confirmations.jsonl`.
The app then shows "Confirmed by Jane Doe (MHFA instructor), Dec 21, 2026". Merge the change to publish it.

### Using Gemini instead of Claude

```bash
python3 enrich_llm.py draft.json --provider gemini --limit 3
```

- Default model: `gemini-3.1-flash-lite` (fast). `gemini-3.5-flash` often answered "high demand" (503) when tested.
- On your own computer set `GEMINI_API_KEY`. In a cloud session, save the key with the secure form and the proxy adds it.
- Tested on four Washtenaw pages: it matched my hand-made results for the warmline (hours 10am to 2am) and SafeHouse (24/7).
  It sometimes writes cost as a short word like "free" or "sliding-scale" instead of a sentence, so a reviewer should reword it.
- The same code checks apply: a field with no matching quote is dropped.

## Run it from GitHub (no command line)

One time: in the repo go to Settings, Secrets and variables, Actions, and add three secrets:
`BRAVE_API_KEY`, `TAVILY_API_KEY` and `GEMINI_API_KEY`.

Each time: Actions tab, "Draft a region", Run workflow. Fill in the place, state, ZIP codes and center point.
When it finishes, download the `draft-region` file. It holds `draft.json` and `enriched.json`.
Every listing is a draft. A person must check each one before it goes in a region file.

# Fields the draft tool would fill from a source page

Edit this file and `taxonomy.json` first. Nothing calls an LLM yet.

For every field the tool must give a **quote**: the exact words from the page that support it.
If there is no quote, the field stays empty. Tags may only come from `taxonomy.json`.

| Field | Shape | Notes |
|---|---|---|
| `description` | one plain sentence | What it is and who it helps. No diagnosis words. |
| `hours` | text, as written on the page | Keep this for display. |
| `hoursData` | list of `{days, open, close}` | `days` = mon..sun. Times are 24 hour, like `17:00`. `allDay: true` for 24/7. |
| `hoursFlags` | list | `seasonal`, `varies`, `call-first`. A warming center is always `varies`. |
| `cost` | text | For example "Free" or "Sliding fee, about $10 to $40". |
| `insurance` | text | Plans the page names. |
| `intake` | text | How to get started: walk in, call, referral. |
| `eligibility` | text | Ages, residency, who it serves. |
| `languages` | list | From the page only. |
| `tags` | list of ids | From `taxonomy.json` only. |
| `category` / `urgency` | Tonight, This week or This month | Decided by rules from the tags and hours, not by the LLM. |

## Checks in code (the LLM cannot skip these)

1. Each quote must appear in the page text.
2. Times in `hoursData` must appear in the quote.
3. A tag with no supporting quote is dropped.
4. `lastVerified` is never set by the tool. A person sets it.
5. A field the page does not mention is `null`, not a guess.

## Focus rule

The app is about mental health and substance use. Each service tag in `taxonomy.json` has a tier:
`core` (mental health and substance use help) or `support` (housing, jobs, food, family, money).
A listing with only `support` tags is allowed, but it sorts below core listings in its group.

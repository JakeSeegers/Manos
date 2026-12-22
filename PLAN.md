# Resource Handoff: plan

Last updated: 2026-12-21. Written in plain English on purpose.

## Done
- ZIP lookup for any US ZIP: government results at once, web results fill in over 1 to 2 minutes.
- Three search levels: 1 mental health and crisis, 2 a safe place to stay, 3 other needs.
- Urgency groups (Tonight / This week / This month), 988 bar, risk popup, weather banner, report a problem.
- National help panel, "Your MHFA manual" link, app version, "new version ready" message.
- Live search status bar (searching, finished, slow, failed).
- Search version 5: better Level 1 terms, official sites first, toll-free numbers only from official sites.
- "Call first" cue on cards no person has confirmed. Self-care line after sharing.
- Add your own resources with tags (stay on the device).
- State backup list: Michigan and New York.
- Big bright design (1.8.0): big green Call button on every card, Add button with a word, bottom bar with Call 988 and Package, colored urgency tabs, strong contrast, one-hand reach.
- Access fixes from the first audit (1.7.1): darker faint text, text at least 14 px, no outside font (no request to another company), system font.
- Type a town or city and state (for example "Chelsea, MI") instead of a ZIP. The town is turned into its county. Results are still saved per county.

## Next: design and access (added 2026-12-21)
Source: ideas taken from Neukrug, human services text, through Gemini. Not built yet.

1. **Collaboration, not authority.**
   - The package link the other person opens should not look like a prescription.
   - Header about choice, for example: "A few local options. Pick whichever feels easiest to start with."
   - The helper can add one short, warm, optional note on each card, for example: "They have walk-ins until 8 PM." The note travels inside the link.
2. **Access for everyone, including silent access.**
   - High contrast text, large tap targets, screen reader labels. Check all pages.
   - A clear badge on cards that offer Text or Chat. This matters for people who are deaf or hard of hearing, or who are not safe to speak out loud.
   - Check the Text/Chat fields we already have (for example "Text HOME to 741741") and show the badge from them.
3. **What happens when I call.**
   - A short, honest line on crisis cards, for example: "Free and confidential. You can hang up at any time. They only involve emergency services if someone is in immediate danger."
   - Write it only where it is true. Wording must be checked for each line before it is shown (988 first).

## Next: data and trust
- Save results per town, and search one need on demand in a town (asked about 2026-12-22, not chosen yet).
- Instructor confirmation in the app: one code per instructor (not one shared code), checklist (called the number, hours right), stamp "Confirmed by name, date". After 6 months it fades to "re-check recommended".
- More state backup lists. Each entry must be read from an official state site and dated.
- Rerun the Level 1 test on more counties. Keep general fixes only, no tuning for one town.
- Show per-level counts to find why a level finds little.
- Test the status bar on a real county on a phone.

## Later
- Report a problem by email (needs a reports table and a safe address).
- Run the Gemini check on the other Washtenaw listings (4 of 17 done).
- "Draft a region" setup for the GitHub tool.

## Rules we keep
- No accounts. No tracking of people who use the app. Nothing about a search is stored with a person.
- Nothing is called "confirmed" unless a person confirmed it. Never set a verified date from a script or a model.
- Keep paid services capped (Brave prepaid, auto-reload off; Tavily limit; Gemini free tier).
- Only touch `manos_` tables in Supabase. Do not tune results for one test town.

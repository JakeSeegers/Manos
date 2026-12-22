# Product

<!-- impeccable:product-schema 1 -->

Written 2026-12-22 from what the owner said in the build sessions. Items marked (to confirm) are my reading, not a statement from the owner.

## Platform

web

## Stack
Existing codebase: plain HTML, CSS and JavaScript (no build step), an offline-first PWA on GitHub Pages. A Supabase edge function does the live lookup.

## Users
- **First aiders and instructors** (Mental Health First Aid). They make, keep and share a local resource list. They use the app on a phone, often during or right after a hard conversation. Some teach online, with learners in many regions.
- **The person being helped.** They open a shared package link. They may be in distress, may not be safe to speak out loud, and may be deaf or hard of hearing. They are a partner in the choice, not a patient being told what to do.

## Product Purpose
Help a first aider hand a person a short list of real, local help, fast. It covers crisis lines, mental health and substance use care, a safe place to stay, and other needs. Success is a person who gets a number or link they can actually use, and a helper who knows how sure the list is.

## Positioning
Honest about what is confirmed. Every automatic result says "Not confirmed by a person" until a person confirms it. No accounts and no tracking. Works for any US ZIP or town and keeps working offline.

## Operating Context
- Phone first. Often offline or on a weak connection.
- A hand-made list (Washtenaw County, MI) is used where one exists. Elsewhere the app searches live. Government results come first, then web results fill in over 1 to 2 minutes.
- Lists are shared as a private link or a printout. No server stores them.
- Helpers can add their own resources (a group, a Discord server) with tags. These stay on the device.

## Capabilities and Constraints
- Urgency groups: Tonight, This week, This month.
- National help panel and a 988 bar are always one tap away. A risk notice must be accepted before a list shows.
- Unconfirmed results carry a "call first" cue. State backup lists exist for Michigan and New York only.
- No accounts. Nothing about a search is stored with a person. Do not ask for or store private details about people.
- Never set a "verified" date from a script or a model. Only a person confirms.
- Paid services are capped (Brave, Tavily, Gemini free tier).
- Undecided: instructor confirmation in the app, results saved per town, search for one need on demand.

## Brand Commitments
- Plain, simple English. Short sentences. No developer words in anything a user reads.
- Calm, honest and kind. Never clinical, never a prescription.

## Evidence on Hand
- The hand-made Washtenaw County list (`regions/washtenaw-mi.json`), with sources.
- Live search results for tested counties. No one has called the numbers the web search found.
- No user research, testimonials or call-outcome data exist. Do not invent any.

## Product Principles
1. **Collaboration, not authority.** The recipient is an active partner. A shared list should read as a few options to choose from ("A few local options. Pick whichever feels easiest to start with."), not as a prescription. The helper can add one short, warm, optional note on each card, such as "They have walk-ins until 8 PM." (Adopted 2026-12-22 from the owner. Not built yet.)
2. **Silent access is a first-class path.** Many people cannot speak out loud or cannot hear a call. Cards that take text or chat get a clear badge. Text and chat options are never buried. (Adopted 2026-12-22. Not built yet.)
3. **Say what happens when you call.** Fear of judgment or forced hospital care stops people from calling. Crisis cards give a short, true line, for example: free, confidential, you can hang up at any time, emergency services only if someone is in immediate danger. Each line must be checked against that service's own rules before it shows. (Adopted 2026-12-22. Not built yet.)
4. **Honest about certainty.** Show how sure we are on every card. Confirmed by a person beats found by a script. Say so in the words the person reads.
5. **Safe by default.** No tracking, no accounts, no private details in the app. The helper's wellbeing counts too: a quiet self-care line after a handoff.

## Accessibility & Inclusion
- Target: WCAG 2.2 AA at minimum for every screen, in light and dark.
- High contrast text. Tap targets of at least 44 by 44 px. Real labels for screen readers on every control.
- People who are deaf or hard of hearing, blind or low vision, or not safe to speak must be able to use the app and the shared link.
- Text must stay readable when the phone's text size is larger.
- Reduced motion must keep the meaning of every change.

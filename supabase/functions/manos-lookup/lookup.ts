// Live lookup for any US ZIP. Plain fetch only, so it runs in Supabase (Deno) and in Node 22.
// Rule: nothing here is "confirmed". Every listing is marked unconfirmed. Only a person confirms.
export type Env = { BRAVE?: string; TAVILY?: string; GEMINI?: string; model?: string };
export type Listing = Record<string, unknown> & { id: string; name: string; phone: string };
const UA = "manos-resource-finder/1.0";
const digits = (s: unknown) => String(s ?? "").replace(/\D/g, "").replace(/^1(\d{10})$/, "$1");
const fmtPhone = (d: string) => (d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}` : d);
export const norm = (s: string) => s.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, " ").trim();

async function getJson(url: string, init: RequestInit = {}, ms = 25000): Promise<any> {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  try {
    const r = await fetch(url, { ...init, signal: c.signal, headers: { "User-Agent": UA, Accept: "application/json", ...(init.headers || {}) } });
    if (!r.ok) throw new Error(`${r.status} ${url.split("?")[0]}`);
    return await r.json();
  } finally { clearTimeout(t); }
}

export type Place = { lat: number; lon: number; areaId: string; name: string; state: string; town: string };
async function zipCenter(zip: string): Promise<{ lat: number; lon: number; town: string } | null> {
  try {
    const n = await getJson(`https://nominatim.openstreetmap.org/search?postalcode=${zip}&country=us&format=json&limit=1&addressdetails=1`);
    if (n[0]) { const a = n[0].address || {}; return { lat: Number(n[0].lat), lon: Number(n[0].lon), town: String(a.city || a.town || a.village || a.hamlet || "") }; }
  } catch { /* try the backup */ }
  try {
    const z = await getJson(`https://api.zippopotam.us/us/${zip}`);
    const pl = z?.places?.[0];
    if (pl) return { lat: Number(pl.latitude), lon: Number(pl.longitude), town: String(pl["place name"] || "") };
  } catch { /* give up */ }
  return null;
}
export async function placeForZip(zip: string): Promise<Place | null> {
  const c = await zipCenter(zip);
  if (!c) return null;
  const { lat, lon } = c;
  const g = await getJson(`https://geocoding.geo.census.gov/geocoder/geographies/coordinates?x=${lon}&y=${lat}&benchmark=Public_AR_Current&vintage=Current_Current&format=json`);
  const geo = g?.result?.geographies || {};
  const co = (geo.Counties || [])[0], st = (geo.States || [])[0];
  if (!co || !st) return null;
  return { lat, lon, areaId: `${st.STUSAB}-${co.STATE}${co.COUNTY}`, name: `${co.NAME}, ${st.STUSAB}`, state: st.STUSAB, town: c.town.replace(/[^\p{L}\p{N} .'-]/gu, "").slice(0, 60) };
}


// "Chelsea, MI", "Chelsea MI" or "Chelsea, Michigan" -> { town, st }. Returns null if it does not look like a town and state.
const STATE_NAMES: Record<string, string> = {"AL": "Alabama", "AK": "Alaska", "AZ": "Arizona", "AR": "Arkansas", "CA": "California", "CO": "Colorado", "CT": "Connecticut", "DE": "Delaware", "DC": "District of Columbia", "FL": "Florida", "GA": "Georgia", "HI": "Hawaii", "ID": "Idaho", "IL": "Illinois", "IN": "Indiana", "IA": "Iowa", "KS": "Kansas", "KY": "Kentucky", "LA": "Louisiana", "ME": "Maine", "MD": "Maryland", "MA": "Massachusetts", "MI": "Michigan", "MN": "Minnesota", "MS": "Mississippi", "MO": "Missouri", "MT": "Montana", "NE": "Nebraska", "NV": "Nevada", "NH": "New Hampshire", "NJ": "New Jersey", "NM": "New Mexico", "NY": "New York", "NC": "North Carolina", "ND": "North Dakota", "OH": "Ohio", "OK": "Oklahoma", "OR": "Oregon", "PA": "Pennsylvania", "RI": "Rhode Island", "SC": "South Carolina", "SD": "South Dakota", "TN": "Tennessee", "TX": "Texas", "UT": "Utah", "VT": "Vermont", "VA": "Virginia", "WA": "Washington", "WV": "West Virginia", "WI": "Wisconsin", "WY": "Wyoming"};
export function parseTown(text: string): { town: string; st: string } | null {
  const words = String(text || "").trim().replace(/[,]+/g, " ").replace(/\s+/g, " ").slice(0, 80).split(" ").filter(Boolean);
  for (let k = Math.min(3, words.length - 1); k >= 1; k--) {
    const tail = words.slice(-k).join(" ").toLowerCase().replace(/\./g, "");
    const st = Object.keys(STATE_NAMES).find((s) => s.toLowerCase() === tail || STATE_NAMES[s].toLowerCase() === tail);
    if (!st) continue;
    const town = words.slice(0, -k).join(" ").replace(/[^\p{L}\p{N} .'-]/gu, "").trim().slice(0, 60);
    if (town.length >= 2) return { town: town.replace(/(^|[ -])(\p{L})/gu, (_m, a, c) => a + c.toUpperCase()), st };
  }
  return null;
}
export type PlaceT = Place & { postcode: string };
async function censusCounty(lat: number, lon: number): Promise<{ areaId: string; name: string; state: string } | null> {
  const g = await getJson(`https://geocoding.geo.census.gov/geocoder/geographies/coordinates?x=${lon}&y=${lat}&benchmark=Public_AR_Current&vintage=Current_Current&format=json`);
  const geo = g?.result?.geographies || {};
  const co = (geo.Counties || [])[0], s = (geo.States || [])[0];
  return co && s ? { areaId: `${s.STUSAB}-${co.STATE}${co.COUNTY}`, name: `${co.NAME}, ${s.STUSAB}`, state: s.STUSAB } : null;
}
export async function placeForTown(town: string, st: string): Promise<PlaceT | null> {
  // First choice: a place-name list with ZIP codes and map points (works from the server).
  try {
    const z = await getJson(`https://api.zippopotam.us/us/${st.toLowerCase()}/${encodeURIComponent(town.toLowerCase())}`);
    const pl = (z?.places || []).filter((x: any) => isFinite(Number(x.latitude)) && isFinite(Number(x.longitude))).slice(0, 12);
    if (pl.length) {
      const lat = pl.reduce((a: number, x: any) => a + Number(x.latitude), 0) / pl.length;
      const lon = pl.reduce((a: number, x: any) => a + Number(x.longitude), 0) / pl.length;
      const pc = String(pl[0]["post code"] || "").slice(0, 5);
      // Use the ZIP's own center point, so a town gets the same government results as its ZIP code would.
      const zc = /^\d{5}$/.test(pc) ? await zipCenter(pc) : null;
      const c0 = zc ? await censusCounty(zc.lat, zc.lon) : null;
      if (zc && c0 && c0.state === st) return { lat: zc.lat, lon: zc.lon, ...c0, town, postcode: pc };
      const c = await censusCounty(lat, lon);
      if (c && c.state === st) return { lat, lon, ...c, town, postcode: pc };
    }
  } catch { /* try the next way */ }
  let found: any[] = [];
  try { found = await getJson(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(town + ", " + st + ", USA")}&format=json&limit=4&addressdetails=1&countrycodes=us`); } catch { return null; }
  for (const h of found) {
    if (!["place", "boundary"].includes(h.class) || !isFinite(Number(h.lat)) || !isFinite(Number(h.lon))) continue;
    const lat = Number(h.lat), lon = Number(h.lon);
    try {
      const g = await getJson(`https://geocoding.geo.census.gov/geocoder/geographies/coordinates?x=${lon}&y=${lat}&benchmark=Public_AR_Current&vintage=Current_Current&format=json`);
      const geo = g?.result?.geographies || {};
      const co = (geo.Counties || [])[0], s = (geo.States || [])[0];
      if (!co || !s || s.STUSAB !== st) continue; // must be in the state that was typed
      let pc = String(h.address?.postcode || "").slice(0, 5);
      if (!/^\d{5}$/.test(pc)) {
        try { const rv = await getJson(`https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&zoom=18&format=json&addressdetails=1`); pc = String(rv?.address?.postcode || "").slice(0, 5); } catch { /* no ZIP is fine */ }
      }
      return { lat, lon, areaId: `${s.STUSAB}-${co.STATE}${co.COUNTY}`, name: `${co.NAME}, ${s.STUSAB}`, state: s.STUSAB, town, postcode: /^\d{5}$/.test(pc) ? pc : "" };
    } catch { /* try the next candidate */ }
  }
  return null;
}

const miles = (a1: number, o1: number, a2: number, o2: number) => {
  const p = Math.PI / 180;
  const h = 0.5 - Math.cos((a2 - a1) * p) / 2 + Math.cos(a1 * p) * Math.cos(a2 * p) * (1 - Math.cos((o2 - o1) * p)) / 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(h));
};

const FLAG = "Not confirmed by a person. Call to check before you rely on it.";
function base(o: Partial<Listing> & { name: string; phone: string }, source: string, extra: Record<string, unknown>): Listing {
  const d = digits(o.phone);
  return { id: `${source}-${d}`, category: "This month", urgency: "this-month", ...o, phone: fmtPhone(d), source, notes: FLAG, ...extra } as Listing;
}

export async function samhsa(p: Place, mi = 15, limit = 40): Promise<Listing[]> {
  const q = new URLSearchParams({ sAddr: `"${p.lat},${p.lon}"`, limitType: "2", limitValue: String(Math.round(mi * 1609.34)), sType: "mh", pageSize: String(limit), page: "1", sort: "0" });
  const d = await getJson("https://findtreatment.gov/locator/exportsAsJson/v2?" + q);
  const out: Listing[] = [];
  for (const r of d?.rows || []) {
    const ph = digits(r.phone || r.intake1);
    if (ph.length !== 10) continue;
    const svc: Record<string, string> = {};
    for (const s of r.services || []) svc[s.f2] = s.f3 || "";
    const crisis = "EMS" in svc;
    out.push(base({
      name: [r.name1, r.name2].filter(Boolean).join(" - "), phone: ph,
      address: [r.street1, r.city, r.state, r.zip].filter(Boolean).join(", "), website: r.website || undefined,
      description: svc.TC || "Mental health treatment facility (SAMHSA FindTreatment.gov).",
      insurance: svc.PAY || undefined, cost: "PYAS" in svc ? "Sliding fee scale (fee is based on income)" : undefined,
      category: crisis ? "This week" : "This month", urgency: crisis ? "this-week" : "this-month",
      tags: ["samhsa"].concat(crisis ? ["crisis-services"] : []),
    }, "samhsa", { sourceNote: "SAMHSA FindTreatment.gov (survey data, may be old)" }));
  }
  return out;
}

export async function hrsa(p: Place, mi = 15, limit = 15): Promise<Listing[]> {
  const r = await fetch("https://data.hrsa.gov/DataDownload/DD_Files/Health_Center_Service_Delivery_and_LookAlike_Sites.csv", { headers: { "User-Agent": UA } });
  if (!r.ok) throw new Error("hrsa " + r.status);
  const text = await r.text();
  const rows = parseCsv(text);
  const h = rows[0].map((x) => x.replace(/^\uFEFF/, ""));
  const ix = (n: string) => h.indexOf(n);
  const I = { st: ix("Site Status Description"), y: ix("Geocoding Artifact Address Primary Y Coordinate"), x: ix("Geocoding Artifact Address Primary X Coordinate"),
    name: ix("Site Name"), addr: ix("Site Address"), city: ix("Site City"), stt: ix("Site State Abbreviation"), zip: ix("Site Postal Code"), tel: ix("Site Telephone Number"), web: ix("Site Web Address") };
  const found: [number, string[]][] = [];
  for (const row of rows.slice(1)) {
    if ((row[I.st] || "").trim() !== "Active") continue;
    const lat = parseFloat(row[I.y]), lon = parseFloat(row[I.x]);
    if (!isFinite(lat) || !isFinite(lon)) continue;
    const d = miles(p.lat, p.lon, lat, lon);
    if (d <= mi) found.push([d, row]);
  }
  found.sort((a, b) => a[0] - b[0]);
  const title = (s: string) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
  const out: Listing[] = [];
  for (const [, row] of found.slice(0, limit)) {
    const ph = digits(row[I.tel]);
    if (ph.length !== 10) continue;
    out.push(base({
      name: title((row[I.name] || "").trim()), phone: ph,
      address: [title(row[I.addr] || ""), title(row[I.city] || ""), row[I.stt], (row[I.zip] || "").slice(0, 5)].filter(Boolean).join(", "),
      website: row[I.web] || undefined,
      description: "Federally funded health center. Primary care. Many offer counseling: ask when you call.",
      cost: "Sliding fee scale based on income (required for federally funded health centers)",
      tags: ["health-center", "sliding-scale"],
    }, "hrsa", { sourceNote: "HRSA health center site list" }));
  }
  return out;
}

function parseCsv(t: string): string[][] {
  const out: string[][] = []; let row: string[] = [], f = "", q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n") { row.push(f); out.push(row); row = []; f = ""; }
    else if (c !== "\r") f += c;
  }
  if (f || row.length) { row.push(f); out.push(row); }
  return out;
}

// ---- Web search + Gemini (slow part, runs in the background) ----
// Referral and lead-generation sites: they often sell patient referrals to paid rehabs.
const BLOCK_HOSTS = /facebook|yelp|reddit|youtube|psychologytoday|rehab|treatment(center|division|finder|\.com|\.org)|addiction(center|treat|help|resource)|recovery(\.org|\.com)|mentalhealthclinics|therapyden|goodtherapy|healthgrades|findatreatment|drugabuse\.com|americanaddictioncenters/i;
// Three levels. Level 1 is the focus (mental health, substance use, crisis). Levels 2 and 3 are other needs.
export const LEVELS: { level: number; pages: number; topics: string[]; townTopics?: string[] }[] = [
  { level: 1, pages: 16, townTopics: ["mental health crisis counseling", "substance use treatment recovery"], topics: [
    "community mental health 24/7 crisis line access", "mobile crisis team crisis stabilization unit walk-in",
    "certified community behavioral health clinic CCBHC", "emergency room psychiatric crisis center inpatient detox",
    "peer support warmline", "counseling therapy sliding scale community mental health", "substance use treatment opioid recovery services" ] },
  { level: 2, pages: 9, townTopics: ["emergency shelter homeless services"], topics: [
    "emergency shelter homeless services", "warming center cooling center", "transitional housing housing assistance",
    "domestic violence shelter sexual assault youth runaway services" ] },
  { level: 3, pages: 8, topics: [
    "food pantry free meals", "veterans mental health services", "NAMI support groups",
    "employment help family support financial assistance", "older adults senior services LGBTQ support" ] },
];
const SYSTEM = `You read ONE web page and list the support services it describes for the given area. Focus on the kinds of help named on the LOOKING FOR line.
Rules: Use only what the page says. Never guess. Each service needs a phone number copied from the page, and a short exact quote from the page that holds that phone number.
"hours" means when that PHONE can be reached, only if the page says so, else empty. Cost/eligibility/languages only if the page says so.
Skip services that are far away from the area, dental, or that are not a service a person can call for help. Return JSON: {"services":[{"name","phone","description","hours","cost","eligibility","address","quote","category"}]}
category is one of: "Tonight" (24/7 crisis, shelter now), "This week" (counseling, treatment, intake), "This month" (long-term, housing programs).`;

export async function geminiExtract(env: Env, pageText: string, where: string, looking = "", stats?: Stats): Promise<any[]> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (env.GEMINI) h.Authorization = "Bearer " + env.GEMINI;
  for (let a = 0; a < 4; a++) {
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", {
      method: "POST", headers: h,
      body: JSON.stringify({ model: env.model || "gemini-3.1-flash-lite", response_format: { type: "json_object" },
        messages: [{ role: "system", content: SYSTEM }, { role: "user", content: `Area: ${where}\nLOOKING FOR: ${looking}\n\nPAGE TEXT:\n${pageText.slice(0, 14000)}` }] }),
    });
    if (r.status === 429 || r.status === 503) { if (stats) stats.limited++; await new Promise((s) => setTimeout(s, 2500 * (a + 1))); continue; }
    if (!r.ok) throw new Error("gemini " + r.status);
    const j = await r.json();
    try { return JSON.parse(j.choices[0].message.content).services || []; } catch { return []; }
  }
  return [];
}

// Government, school and county sites change their numbers less often than directory sites.
export const isOfficial = (url: string) => { try { return /(^|\.)(gov|mil|edu|us)$/i.test(new URL(url).hostname); } catch { return false; } };
// National help lines. They are not local services, so they are never added as local results.
const NATIONAL_NUMBERS = new Set(["8002738255", "8006624357", "8007997233", "8009506264", "8009855990", "8006564673", "8664887386", "8007994889", "8774843642", "8887922378", "8009854000", "8559733577"]);

// Keep a service only if its phone and its quote are really on the page.
export function dropReason(s: any, pageText: string): string {
  const ph = digits(s?.phone);
  if (ph.length !== 10 || !s?.name || !s?.quote) return "nophone";
  // Compare letters and digits only, so markdown, punctuation and line breaks do not matter.
  const flat = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const quote = flat(String(s.quote));
  if (quote.length < 8 || !flat(pageText.replace(/\]\([^)]*\)/g, "]")).includes(quote)) return "quote";
  if (!digits(pageText).includes(ph) || !digits(String(s.quote)).includes(ph)) return "phone";
  return "";
}
export function checkService(s: any, pageText: string): boolean { return dropReason(s, pageText) === ""; }

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) await fn(items[i++]); }));
}

export type Stats = { searches: number; failed: number; urls: number; read: number; proposed: number; kept: number; limited: number; dQuote: number; dPhone: number; dNoPhone: number; dToll: number; dDup: number; err: string };
export const newStats = (): Stats => ({ searches: 0, failed: 0, urls: 0, read: 0, proposed: 0, kept: 0, limited: 0, dQuote: 0, dPhone: 0, dNoPhone: 0, dToll: 0, dDup: 0, err: "" });
export async function webSearch(env: Env, p: Place, stats: Stats = newStats(), onLevel: (level: number, found: Listing[]) => Promise<void> = async () => {}): Promise<Listing[]> {
  const where = p.town ? `${p.town} (${p.name})` : p.name;
  const found = new Map<string, Listing>();
  const seen = new Set<string>();
  const t0 = Date.now();
  for (const lv of LEVELS) {
    // The function can run for about 150 seconds. Stop starting new levels near the end, so what we have is saved.
    if (lv.level > 1 && Date.now() - t0 > 105000) { stats.err ||= "stopped early (time)"; break; }
    const urls = new Map<string, string>();
    const queries = lv.topics.map((t) => t + " " + p.name).concat(p.town ? (lv.townTopics || []).map((t) => `${t} ${p.town} ${p.state}`) : []);
    for (const q of queries) {
      stats.searches++;
      try {
        const h: Record<string, string> = {};
        if (env.BRAVE) h["X-Subscription-Token"] = env.BRAVE;
        const d = await getJson(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=6`, { headers: h });
        for (const r of d?.web?.results || []) {
          if (!/\.(pdf|jpg|png)$/i.test(r.url) && !BLOCK_HOSTS.test(r.url) && !seen.has(r.url)) urls.set(r.url, r.title || "");
        }
      } catch (e) { stats.failed++; stats.err ||= "brave: " + String(e).slice(0, 60); }
      await new Promise((s) => setTimeout(s, 700));
    }
    const ordered = [...urls.keys()];
    const list = ordered.filter(isOfficial).concat(ordered.filter((u) => !isOfficial(u))).slice(0, lv.pages);
    list.forEach((u) => seen.add(u));
    stats.urls += list.length;
    const looking = lv.topics.join("; ");
    for (let i = 0; i < list.length; i += 6) {
      const batch = list.slice(i, i + 6);
      let pages: any[] = [];
      try {
        const h: Record<string, string> = { "Content-Type": "application/json" };
        if (env.TAVILY) h.Authorization = "Bearer " + env.TAVILY;
        const d = await getJson("https://api.tavily.com/extract", { method: "POST", headers: h, body: JSON.stringify({ urls: batch }) }, 40000);
        pages = d?.results || [];
      } catch (e) { stats.err ||= "tavily: " + String(e).slice(0, 60); continue; }
      await pool(pages, 3, async (pg) => {
        try {
          const text: string = pg.raw_content || "";
          if (text.length < 200) return;
          stats.read++;
          for (const s of await geminiExtract(env, text, where, looking, stats)) {
            stats.proposed++;
            const why = dropReason(s, text);
            if (why) { if (why === "quote") stats.dQuote++; else if (why === "phone") stats.dPhone++; else stats.dNoPhone++; continue; }
            const d = digits(s.phone);
            if (found.has(d)) { stats.dDup++; continue; }
            // Toll-free numbers on ordinary web pages are mostly referral lines. Keep them only from official sites, and never national lines.
            if (/^(800|833|844|855|866|877|888)/.test(d) && (!isOfficial(pg.url) || NATIONAL_NUMBERS.has(d))) { stats.dToll++; continue; }
            let cat = ["Tonight", "This week", "This month"].includes(s.category) ? s.category : (lv.level === 3 ? "This month" : "This week");
            if (cat === "Tonight" && !/24\s*\/\s*7|24 hours|around the clock/i.test(String(s.hours || ""))) cat = "This week";
            stats.kept++;
            found.set(d, base({
              name: String(s.name).slice(0, 120), phone: d, description: String(s.description || "").slice(0, 400),
              address: s.address ? String(s.address).slice(0, 160) : undefined, hours: s.hours ? String(s.hours).slice(0, 120) : undefined,
              cost: s.cost ? String(s.cost).slice(0, 120) : undefined, eligibility: s.eligibility ? String(s.eligibility).slice(0, 160) : undefined,
              website: pg.url, category: cat, urgency: cat === "Tonight" ? "tonight" : cat === "This week" ? "this-week" : "this-month",
              tags: lv.level === 3 ? ["other-support"] : undefined,
            }, "web", { sourceNote: "Found on the web: " + pg.url, level: lv.level }));
          }
        } catch (e) { stats.err ||= "gemini: " + String(e).slice(0, 60); }
      });
    }
    await onLevel(lv.level, [...found.values()]);
  }
  return [...found.values()];
}

// Merge by phone number: the government record wins for the address, the web record adds hours and details.
export function mergeByPhone(lists: Listing[][]): Listing[] {
  const by = new Map<string, Listing>();
  for (const l of lists.flat()) {
    const d = digits(l.phone), cur = by.get(d);
    if (!cur) { by.set(d, { ...l }); continue; }
    for (const [k, v] of Object.entries(l)) if (v && !cur[k] && k !== "id") cur[k] = v;
    cur.source = "multiple";
    if (l.category === "Tonight" || (l.category === "This week" && cur.category === "This month")) { cur.category = l.category; cur.urgency = l.urgency; }
  }
  return [...by.values()];
}

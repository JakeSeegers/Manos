import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { Env, Listing, Stats, hrsa, newStats, mergeByPhone, parseTown, placeForTown, placeForZip, samhsa, webSearch } from "./lookup.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const SEARCH_VERSION = 5; // raise this when the search changes: older saved areas are searched again
const DAILY_NEW_AREAS = 10;
const MONTHLY_NEW_AREAS = 45; // 19 Brave searches each, about 855, inside the $5 free monthly credit
const FRESH_DAYS = 30;
const URL_ = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const env: Env = { BRAVE: Deno.env.get("BRAVE_API_KEY") || undefined, TAVILY: Deno.env.get("TAVILY_API_KEY") || undefined, GEMINI: Deno.env.get("GEMINI_API_KEY") || undefined };

const db = async (path: string, init: RequestInit = {}) => {
  const r = await fetch(`${URL_}/rest/v1/${path}`, { ...init, headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", ...(init.headers || {}) } });
  if (!r.ok) throw new Error(`db ${r.status} ${path.split("?")[0]}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify({ version: SEARCH_VERSION, ...(o as object) }), { status, headers: { ...CORS, "Content-Type": "application/json" } });

async function listings(areaId: string) {
  const rows = await db(`manos_area_listings?area_id=eq.${encodeURIComponent(areaId)}&select=data`);
  return (rows || []).map((r: any) => r.data);
}
async function saveListings(areaId: string, items: Listing[]) {
  await db(`manos_area_listings?area_id=eq.${encodeURIComponent(areaId)}`, { method: "DELETE" });
  if (items.length) await db("manos_area_listings", { method: "POST", body: JSON.stringify(items.map((d) => ({ area_id: areaId, id: d.id, source: String(d.source), data: d }))) });
}
async function takeBudget(): Promise<boolean> {
  const day = new Date().toISOString().slice(0, 10);
  const rows = await db(`manos_daily_budget?day=gte.${day.slice(0, 8)}01&select=day,new_areas,searches`);
  const today = (rows || []).find((r: any) => r.day === day);
  const month = (rows || []).reduce((n: number, r: any) => n + r.new_areas, 0);
  const n = today?.new_areas ?? 0;
  if (n >= DAILY_NEW_AREAS || month >= MONTHLY_NEW_AREAS) return false;
  await db("manos_daily_budget", { method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ day, new_areas: n + 1, searches: today?.searches ?? 0 }) });
  return true;
}
async function countSearches(n: number) {
  const day = new Date().toISOString().slice(0, 10);
  const rows = await db(`manos_daily_budget?day=eq.${day}&select=new_areas,searches`);
  await db("manos_daily_budget", { method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ day, new_areas: rows?.[0]?.new_areas ?? 0, searches: (rows?.[0]?.searches ?? 0) + n }) });
}

async function background(areaId: string, place: Awaited<ReturnType<typeof placeForZip>> & {}, instant: Listing[]) {
  try {
    const stats: Stats = newStats();
    const web = await webSearch(env, place, stats, async (_lv, found) => { await saveListings(areaId, mergeByPhone([instant, found])); });
    await countSearches(stats.searches);
    await saveListings(areaId, mergeByPhone([instant, web]));
    // If most searches failed (no key, no credit), keep the government results but retry in 12 hours.
    const weak = stats.failed * 2 > stats.searches || (stats.urls > 0 && stats.read === 0);
    const summary = `searches ${stats.searches} (failed ${stats.failed}), pages ${stats.urls}, read ${stats.read}, services proposed ${stats.proposed}, kept ${stats.kept}, dropped: quote ${stats.dQuote}, phone ${stats.dPhone}, no phone ${stats.dNoPhone}, toll-free ${stats.dToll}, duplicate ${stats.dDup}; gemini slowed ${stats.limited}${stats.err ? ", first error: " + stats.err : ""}`;
    await db(`manos_areas?id=eq.${encodeURIComponent(areaId)}`, { method: "PATCH", body: JSON.stringify({ status: weak ? "error" : "ready", note: summary, updated_at: new Date().toISOString() }) });
  } catch (e) {
    await db(`manos_areas?id=eq.${encodeURIComponent(areaId)}`, { method: "PATCH", body: JSON.stringify({ status: "error", note: String(e).slice(0, 200), updated_at: new Date().toISOString() }) });
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return json({ status: "error", message: "Use POST." }, 405);
  let zip = "", placeText = "", resolveOnly = false;
  try { const b = await req.json(); zip = String(b.zip || ""); placeText = String(b.place || ""); resolveOnly = b.resolve === true; } catch { /* fall through */ }
  const typed = /^\d{5}$/.test(zip) ? null : parseTown(placeText);
  if (!typed && !/^\d{5}$/.test(zip)) return json({ status: "error", message: "Enter a 5-digit ZIP code, or a town and state like Chelsea, MI." }, 400);
  try {
    let areaId: string | null = null;
    let place = null as Awaited<ReturnType<typeof placeForZip>>;
    if (typed) {
      // A typed town is turned into its county. Saved results are kept per county, as for a ZIP.
      const t = await placeForTown(typed.town, typed.st);
      if (!t) return json({ status: "error", message: `We could not find ${typed.town}, ${typed.st}. Check the spelling, or use a ZIP code.` });
      if (resolveOnly) return json({ status: "resolved", area: t.name, town: t.town, postcode: t.postcode });
      place = t; areaId = t.areaId;
    } else {
      const known = await db(`manos_zip_areas?zip=eq.${zip}&select=area_id,manos_areas(status,updated_at,name)`);
      areaId = known?.[0]?.area_id ?? null;
      if (!areaId) {
        place = await placeForZip(zip);
        if (!place) return json({ status: "error", message: "We could not find that ZIP code." });
        areaId = place.areaId;
        const ex = await db(`manos_areas?id=eq.${encodeURIComponent(areaId)}&select=id`);
        if (ex?.length) await db("manos_zip_areas", { method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ zip, area_id: areaId, lat: place.lat, lon: place.lon }) });
      }
    }
    const tw = typed && place ? { town: place.town } : {};
    const area = (await db(`manos_areas?id=eq.${encodeURIComponent(areaId)}&select=*`))?.[0];
    if (area) {
      const age = (Date.now() - new Date(area.updated_at).getTime()) / 86400000;
      const current = (area.version ?? 1) >= SEARCH_VERSION;
      if (area.status === "ready" && age < FRESH_DAYS && current) return json({ status: "ready", area: area.name, ...tw, listings: await listings(areaId) });
      if (area.status === "error" && age < 0.5 && current) return json({ status: "ready", area: area.name, ...tw, listings: await listings(areaId) });
      if (area.status === "pending" && age * 1440 < 5) return json({ status: "pending", area: area.name, ...tw, listings: await listings(areaId) });
    }
    if (!place) place = await placeForZip(zip);
    if (!place) return json({ status: "error", message: "We could not find that ZIP code." });
    const tw2 = typed ? { town: place.town } : {};
    if (!(await takeBudget())) return json({ status: "busy", message: "Too many new areas today. Try again tomorrow, or call 211." });
    await db("manos_areas", { method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ id: areaId, name: place.name, state: place.state, lat: place.lat, lon: place.lon, status: "pending", version: SEARCH_VERSION, note: null, started_at: new Date().toISOString(), updated_at: new Date().toISOString() }) });
    if (!typed) await db("manos_zip_areas", { method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ zip, area_id: areaId, lat: place.lat, lon: place.lon }) });
    const [a, b] = await Promise.allSettled([samhsa(place), hrsa(place)]);
    const instant = mergeByPhone([a.status === "fulfilled" ? a.value : [], b.status === "fulfilled" ? b.value : []]);
    await saveListings(areaId, instant);
    // @ts-ignore EdgeRuntime exists in Supabase
    EdgeRuntime.waitUntil(background(areaId, place, instant));
    return json({ status: "pending", area: place.name, ...tw2, listings: instant });
  } catch (e) {
    return json({ status: "error", message: "Lookup failed. Call 211 for local help.", detail: String(e).slice(0, 200) }, 200);
  }
});

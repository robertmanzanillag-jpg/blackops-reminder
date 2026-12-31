// Reads the lists of a few cities and a few of their images, one after another and with pauses, like any visitor: public GET
// requests only, no session. Rules in shared/kong-watch-areas.ts. Bodies are never kept.
import { createHash } from "node:crypto";
import { applyKongAreas, KONG_IMAGE_MAX_BYTES, KONG_IMAGE_SLOW_MS, KONG_LISTS, kongAreasStateSchema, kongEventEnd, kongEventImage, kongPeakHour, nextKongCities, nextKongImages, parseKongAreasState, readKongEvents, type KongAreaRead, type KongAreasState, type KongImageRead, type KongList } from "@shared/kong-watch-areas";
import { CheckError, checkKongData, KONG_TECH_ORIGIN, readBody } from "./kong-tech-watch";
import type { RepairStore } from "./kong-repair-bridge";

export const kongAreasNamespace = (owner: string) => JSON.stringify(["kong-watch-areas-v1", owner]);
/** Needs the second watch: its nightly report is where this is told. */
export const kongWatchAreas = (env: Readonly<Record<string, string | undefined>>) => env.KONG_WATCH_AREAS === "true" && env.KONG_TECH_WATCH_V2 === "true";
const TIMEOUT_MS = 15_000, PAUSE_MS = 1_500, ROUND_MS = 75_000, SILENT_LIMIT = 4, AGAIN_MS = 15_000, HOPS = 2;
const PATHS: Record<KongList, (city: string) => string> = { events: city => `/api/events?market=${city}&limit=100`, venues: city => `/api/venues?market=${city}`, restaurants: city => `/api/restaurants?market=${city}`, tables: city => `/api/promo-tables/active?market=${city}` };
const hash = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 12);

/** Image addresses come inside KONG's data: only ordinary public https names are asked, never a number or an internal name. */
export function publicImageUrl(value: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(value, KONG_TECH_ORIGIN), host = url.hostname.toLowerCase();
    return url.protocol === "https:" && !url.port && !url.username && !url.password && /^(?:[a-z0-9_-]+\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(host) && !/(?:^|\.)(?:localhost|local|internal|intranet|lan|home|corp|test|invalid|arpa)$/.test(host) && url.href.length <= 1000 ? url.href : null;
  } catch { return null; }
}

export type KongAreasDeps = { owner: string; store: RepairStore; now: () => number; fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; /** Nothing new is asked after this moment. */ until?: number };
export async function runKongAreas(deps: KongAreasDeps): Promise<KongAreasState> {
  const request = deps.fetch ?? fetch, sleep = deps.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms))), namespace = kongAreasNamespace(deps.owner);
  const started = deps.now(), before = parseKongAreasState(await deps.store.read(namespace)), reads: KongAreaRead[] = [], fresh: Array<{ url: string; city: string; hash: string; until: number }> = [], until = Math.min(started + ROUND_MS, deps.until ?? Infinity);
  let asked = 0, silent = 0; const late = () => silent >= SILENT_LIMIT || deps.now() > until;
  const ask = async <T>(url: string, accept: string, read: (response: Response) => Promise<T>): Promise<T> => {
    if (asked++) await sleep(PAUSE_MS);
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), TIMEOUT_MS); let response: Response | undefined;
    try { response = await request(url, { method: "GET", redirect: "manual", cache: "no-store", credentials: "omit", signal: controller.signal, headers: { Accept: accept } }); return await read(response); }
    catch (error) { if (error instanceof CheckError) throw error; throw new CheckError(controller.signal.aborted ? "TIMEOUT" : "CONNECTION"); }
    finally { clearTimeout(timer); if (response?.body && !response.body.locked) await response.body.cancel().catch(() => undefined); }
  };
  const readList = async (city: string, list: KongList): Promise<KongAreaRead> => {
    try {
      const rows = await ask(KONG_TECH_ORIGIN + PATHS[list](city), "application/json", async response => {
        silent = 0; if (response.status !== 200) throw new CheckError(`HTTP_${response.status}`);
        const { text } = await readBody(response);
        try { checkKongData(list, text); } catch (error) { if (error instanceof CheckError && error.code === "EMPTY") return []; throw error; }
        return JSON.parse(text) as Array<Record<string, unknown>>;
      });
      if (list !== "events") return { city, list, code: null, count: rows.length };
      for (const row of rows) { const url = publicImageUrl(kongEventImage(row)); if (!url) continue; const end = kongEventEnd(row) || 0, same = fresh.find(item => item.url === url); if (same) same.until = Math.max(same.until, end); else fresh.push({ url, city, hash: hash(url), until: end }); }
      return { city, list, code: null, count: rows.length, events: { quality: readKongEvents(rows, city, started), ids: rows.map(row => ({ id: String(row.id), start: Date.parse(String(row.startDate)) })) } };
    } catch (error) { const code = error instanceof CheckError ? error.code : "UNKNOWN"; if (code === "TIMEOUT" || code === "CONNECTION") silent++; return { city, list, code, count: 0 }; }
  };
  for (const city of nextKongCities(before)) {
    const own: KongAreaRead[] = [];
    for (const list of Object.keys(KONG_LISTS) as KongList[]) { if (late()) break; own.push(await readList(city, list)); }
    // Peak nights are when a moment of load looks like an outage: a city where nothing answers is asked again before it counts.
    if (kongPeakHour(started) && own.length === 4 && own.every(row => row.code) && deps.now() + AGAIN_MS <= until) { await sleep(AGAIN_MS); const again = await readList(city, "events"); if (!again.code) { reads.push(again); continue; } }
    reads.push(...own);
  }
  const images: KongImageRead[] = [];
  for (const { url, city, until: end } of nextKongImages(before, fresh, started)) { if (late()) break; images.push({ url, city, until: end, code: await readImage(url, ask, deps.now) }); }
  // Nothing at all was read: it stays "no medido" instead of looking like a round.
  if (!reads.length) return before;
  return parseKongAreasState(await deps.store.transact(namespace, async raw => JSON.stringify(kongAreasStateSchema.parse(applyKongAreas(parseKongAreasState(raw), { now: started, reads, images, hash })))));
}

type Ask = <T>(url: string, accept: string, read: (response: Response) => Promise<T>) => Promise<T>;
async function readImage(first: string, ask: Ask, clock: () => number): Promise<KongImageRead["code"]> {
  let url: string | null = first;
  try {
    for (let hop = 0; hop <= HOPS && url; hop++) {
      const at = clock();
      const seen: { next: string | null } | KongImageRead["code"] = await ask(url, "image/avif,image/webp,image/*,*/*;q=0.8", async response => {
        if (response.status >= 300 && response.status < 400) { const to = response.headers.get("location"); return { next: to ? publicImageUrl(new URL(to, url!).href) : null }; }
        // Refused to a machine is not the same as broken for a person.
        if ([401, 403, 405, 429].includes(response.status)) return "UNKNOWN";
        if (response.status !== 200 || /text\/html|application\/json/.test(response.headers.get("content-type") || "")) return "BROKEN";
        if (Number(response.headers.get("content-length")) > KONG_IMAGE_MAX_BYTES) return "HEAVY";
        const reader = response.body?.getReader(); let bytes = 0; if (!reader) return "BROKEN";
        while (true) { const part = await reader.read(); if (part.done) break; bytes += part.value.length; if (bytes > KONG_IMAGE_MAX_BYTES) { await reader.cancel().catch(() => undefined); return "HEAVY"; } }
        // The pause before asking is not the image's fault, so only what is over it counts.
        return !bytes ? "BROKEN" : clock() - at - PAUSE_MS > KONG_IMAGE_SLOW_MS ? "SLOW" : "OK";
      });
      if (typeof seen === "string") return seen; url = seen.next;
    }
  } catch (error) { return error instanceof CheckError && error.code === "TIMEOUT" ? "SLOW" : "UNKNOWN"; }
  return "UNKNOWN";
}

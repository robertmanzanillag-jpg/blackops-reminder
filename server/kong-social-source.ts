// Reads KONG's own public agenda. Only its two open doors, never another site. What it does not say stays unknown, and a
// reading that is not whole is a failure: a plan is never made from half an agenda.
import { kongArtists, kongClub, kongTitleUsable, type KongEvent, type KongGuestlist } from "@shared/kong-social";

export const KONG_ORIGIN = "https://kongnightlife.com";
export const KONG_EVENTS_URL = `${KONG_ORIGIN}/api/events?market=miami`, KONG_DEALS_URL = `${KONG_ORIGIN}/api/home/deals?market=miami`;
const PAGES = 100, MAX_BYTES = 5 * 1024 * 1024;
export class KongSourceError extends Error { constructor(readonly code: "KONG_UNREACHABLE" | "KONG_ANSWER_INVALID") { super(code); } }

const text = (value: unknown, max: number) => typeof value === "string" && value.trim() && value.length <= max ? value.replace(/\s+/g, " ").trim() : null;
const FOR: Record<string, KongGuestlist> = { female: "ladies", male: "men", unisex: "everyone" };
/** The event's own flyer, whole. Null = it has none: a photo of the club or a logo that many events share is not a flyer. */
export function kongFlyer(row: Record<string, unknown>, shared: ReadonlySet<string> = new Set()): string | null {
  const raw = text(row.coverImage, 3000); if (!raw || row.hasEventSpecificImage === false || raw === row.venueImage || shared.has(raw)) return null;
  let url: URL; try { url = new URL(raw, KONG_ORIGIN); } catch { return null; }
  const seen = `${url.pathname} ${decodeURIComponent(url.search)}`; if (url.protocol !== "https:" || url.username || url.password || url.port || /\/venues?\/|\/venue-|\/assets\/assets\/|empty-events|favicon|\blogo\b/i.test(seen)) return null;
  // KONG cuts the picture with this; the owner wants the flyer whole.
  url.searchParams.delete("rect"); return url.href;
}
const cityOf = (value: unknown) => { const city = text(value, 40); return city && /^\p{L}[\p{L} .'-]*$/u.test(city) && kongTitleUsable(city) ? city : null; };
/** One event, or null when something that a post needs is missing or cannot be trusted. */
export function parseKongEvent(row: unknown, shared?: ReadonlySet<string>): KongEvent | null {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null; const r = row as Record<string, unknown>;
  const id = text(r.id, 80), title = text(r.title, 140), venue = text(r.venueName, 80), start = typeof r.startDate === "string" ? Date.parse(r.startDate) : NaN;
  if (!id || !/^[\w:-]+$/.test(id) || !title || !venue || !Number.isFinite(start) || r.status !== "upcoming" || r.isHiddenFromFeed === true || r.mergedInto || (r.privacy != null && r.privacy !== "public") || !kongTitleUsable(title) || !kongTitleUsable(venue)) return null;
  // "date" = a day written as if it were midnight in London: nobody can tell which night it is.
  if (r.startDatePrecision === "date") return null;
  const notes = typeof r.guestlistNotes === "string" ? r.guestlistNotes : "", tables = kongClub(venue).tables;
  let guestlistFor: KongGuestlist = r.guestlistEnabled === true && !tables ? FOR[String(r.guestlistGenderTarget)] ?? null : null; if (guestlistFor === "everyone" && /\b(?:ladies|women|females?) only\b|\bonly (?:ladies|women|females?)\b/i.test(notes)) guestlistFor = "ladies";
  return { id, title, venue, startsAt: new Date(start).toISOString(), hourKnown: r.startDatePrecision === "instant" && typeof r.sourceLocalTime === "string", guestlistFor, flyerUrl: kongFlyer(r, shared), artists: kongArtists(title, venue), soldOut: r.isSoldOut === true, city: cityOf(r.venueCity) };
}
const ORDER: KongGuestlist[] = ["ladies", "everyone", "men"];
/** Both doors together. The same event comes in both and sometimes under two numbers; the one with a guestlist is kept. */
export function parseKongAgenda(events: unknown, deals: unknown): KongEvent[] {
  if (!Array.isArray(events) || !Array.isArray(deals)) throw new KongSourceError("KONG_ANSWER_INVALID");
  const rows = [...deals, ...events].filter((row): row is Record<string, unknown> => !!row && typeof row === "object"), covers = new Map<string, Set<unknown>>();
  for (const row of rows) if (typeof row.coverImage === "string") covers.set(row.coverImage, (covers.get(row.coverImage) ?? new Set()).add(row.id));
  const shared = new Set([...covers].filter(([, ids]) => ids.size > 2).map(([cover]) => cover)), out = new Map<string, KongEvent>();
  for (const event of rows.map(row => parseKongEvent(row, shared))) { if (!event) continue;
    const twin = out.get(event.id) ?? [...out.values()].find(other => other.venue === event.venue && other.startsAt === event.startsAt && other.title.toLowerCase() === event.title.toLowerCase());
    if (!twin) { out.set(event.id, event); continue; }
    // For women before for everyone and for men; between equals, the first that KONG gives, as it always was.
    const weight = (one: KongEvent) => one.guestlistFor ? ORDER.indexOf(one.guestlistFor) : ORDER.length, [kept, other] = weight(event) < weight(twin) ? [event, twin] : [twin, event], both = <T>(all: (T | null | undefined)[], not: T | null) => [...new Set(all)].filter((one): one is T => !!one && one !== not);
    const flyerUrl = kept.flyerUrl ?? other.flyerUrl, also = both([...twin.alsoFor ?? [], ...event.alsoFor ?? [], other.guestlistFor], kept.guestlistFor), ids = both([...twin.sameIds ?? [], twin.id, event.id], kept.id), flyers = both([...twin.sameFlyers ?? [], twin.flyerUrl, event.flyerUrl], flyerUrl), { alsoFor: _a, sameIds: _b, sameFlyers: _c, ...rest } = kept;
    out.delete(twin.id); out.set(kept.id, { ...rest, flyerUrl, hourKnown: kept.hourKnown || other.hourKnown, soldOut: kept.soldOut && other.soldOut, ...(also.length ? { alsoFor: also } : {}), ...(ids.length ? { sameIds: ids } : {}), ...(flyers.length ? { sameFlyers: flyers } : {}) }); }
  return [...out.values()].sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id));
}
type Wait = (ms: number) => Promise<void>; const pause: Wait = ms => new Promise(resolve => { setTimeout(resolve, ms); });
async function once(request: typeof fetch, url: string): Promise<unknown[]> {
  let response: Response, body: string; try { response = await request(url, { redirect: "error", signal: AbortSignal.timeout(20_000), headers: { Accept: "application/json" } }); body = await response.text(); } catch { throw new KongSourceError("KONG_UNREACHABLE"); }
  if (!response.ok) throw new KongSourceError("KONG_UNREACHABLE"); if (body.length > MAX_BYTES) throw new KongSourceError("KONG_ANSWER_INVALID");
  let rows: unknown; try { rows = JSON.parse(body); } catch { throw new KongSourceError("KONG_ANSWER_INVALID"); } if (!Array.isArray(rows)) throw new KongSourceError("KONG_ANSWER_INVALID"); return rows;
}
/** Only the nights with an open guestlist: one small answer. It is used to notice a new one; what is planned comes from the whole agenda. */
export const readKongOpen = async (request: typeof fetch = fetch): Promise<KongEvent[]> => (await once(request, KONG_DEALS_URL)).map(row => parseKongEvent(row)).filter((event): event is KongEvent => !!event?.guestlistFor);
/** After a publication KONG answers 503 for some minutes: that is not "no events". It is asked again twice, and then the reading failed. */
export async function readKongAgenda(request: typeof fetch = fetch, wait: Wait = pause): Promise<KongEvent[]> {
  const get = async (url: string) => { for (let turn = 0; ; turn++) try { return await once(request, url); } catch (error) { if (turn === 2 || !(error instanceof KongSourceError) || error.code !== "KONG_UNREACHABLE") throw error; await wait(2_000 * (turn + 1)); } };
  const deals = await get(KONG_DEALS_URL), events: unknown[] = [];
  // Forty at a time, club by club and not by date, so the only end is an empty page.
  for (let page = 0; ; page++) { if (page >= PAGES) throw new KongSourceError("KONG_ANSWER_INVALID"); const rows = await get(events.length ? `${KONG_EVENTS_URL}&offset=${events.length}` : KONG_EVENTS_URL); if (!rows.length) break; events.push(...rows); await wait(150); }
  return parseKongAgenda(events, deals);
}

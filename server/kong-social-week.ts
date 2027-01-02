// The agenda of the week over the owner's general videos, in a week that is already filled. Pure rules, no AI. A week planned
// after the videos are there takes them by itself (kong-social-plan.ts); this is for the places that are still free in one that was
// planned before. What is in the Social Hub's queue, what he approved, changed or scheduled, guestlists and real videos stay.
import { kongAddDays, kongFormatOf, kongTime, kongTooEarly, type KongEvent, type KongNetwork, type KongVariant } from "@shared/kong-social";
import type { KongLeads } from "./kong-social-formats";
import { KONG_REMAKE_MS, kongRemakeable, type KongRemake } from "./kong-social-guestlists";
import { isKongWeek, KONG_DAILY_MAX, KONG_FAMILIES, KONG_WEEK_TARGET, kongFacebookFull, kongGeneralClip, kongSameNights, kongScore, kongVacant, kongWeekCount, kongWeekNights, kongWeekTold, kongWords, type KongClip, type KongDraft, type KongRow, type KongWorn } from "./kong-social-plan";

/** Facebook's own extra place, for when YouTube and Facebook's three are already in the queue. */
export const KONG_EXTRA_HOUR = "19:00";
/** A plain piece of the team that has not left: it waits without a yes, or with the standing one and only for somebody to put it in the app by hand. */
export const kongWeekPlace = (row: KongRow, now: number) => kongRemakeable(row, now) && !kongTooEarly(row) && row.state !== "queued" && (row.state !== "approved" || row.byHand === "pending") && row.kind === "flyer_video" && kongFormatOf(row) !== "list" && row.events.length === 1 && !row.guestlistFor && !row.events[0].guestlistFor && !row.news && Date.parse(row.slotAt) >= now + KONG_REMAKE_MS;
export type KongWeekVideosInput = { now: number; weeks: readonly string[]; agenda: readonly KongEvent[]; rows: readonly KongRow[]; clips: readonly KongClip[]; worn: readonly KongWorn[]; variant: KongVariant; leads: KongLeads };
export function planKongWeekVideos(input: KongWeekVideosInput): { moves: { id: string; revision: number; to: KongRemake }[]; fresh: KongDraft[] } {
  const { now, agenda } = input, moves: { id: string; revision: number; to: KongRemake }[] = [], fresh: KongDraft[] = []; let live: (KongRow | KongDraft)[] = kongSameNights(input.rows, agenda);
  const made = (slot: number, lane: string, networks: readonly KongNetwork[]) => { const clip = kongGeneralClip(input.clips, lane, live, input.worn), nights = clip && kongWeekNights(agenda, slot, lane, live), words = nights && kongWords(nights, null, networks.includes("youtube"), input.variant, "week"); return clip && words ? { ...words, kind: "real_video" as const, format: "week" as const, clipId: clip.id, experiment: { variable: "format" as const, variant: "week" } } : null; };
  for (const weekOf of input.weeks) for (const { lane, networks } of KONG_FAMILIES) {
    // Where some kind already won, the rest take turns in the places that are left: nothing is forced.
    if (lane === "p" || networks.some(network => input.leads[network])) continue; const days = Array.from({ length: 7 }, (_, i) => kongAddDays(weekOf, i)), there = () => live.filter(row => row.weekOf === weekOf && isKongWeek(row) && row.networks.some(network => networks.includes(network)) && (!("state" in row) || !kongVacant(row)));
    // Far from the ones that the week already has; then the earliest day, while there is more to tell.
    const order = (open: readonly string[]) => { const taken = there().map(row => days.indexOf(row.day)), far = (day: string) => Math.min(7, ...taken.map(at => Math.abs(at - days.indexOf(day)))); return [...open].sort((a, b) => far(b) - far(a) || a.localeCompare(b)); };
    const free = (day: string) => live.filter((row): row is KongRow => "id" in row && row.day === day && row.lane.startsWith(lane) && kongWeekPlace(row, now)).sort((a, b) => kongScore(b.events[0], Date.parse(b.slotAt)) - kongScore(a.events[0], Date.parse(a.slotAt)) || a.slotAt.localeCompare(b.slotAt));
    const untold = () => days.filter(day => !kongWeekTold(live, day, networks));
    place: while (kongWeekCount(live, weekOf, networks) < KONG_WEEK_TARGET) {
      for (const day of order(untold())) for (const row of free(day)) { const made1 = made(Date.parse(row.slotAt), row.lane, row.networks); if (!made1) continue; const to: KongRemake = { ...made1, look: row.look, sound: row.sound, news: undefined }; moves.push({ id: row.id, revision: row.revision, to }); live = live.map(old => old === row ? { ...row, ...to, state: "needs_media", approvedHash: undefined } as KongRow : old); continue place; }
      if (lane !== "v") break;
      for (const day of order(untold())) { const slot = kongTime(day, KONG_EXTRA_HOUR), today = live.filter(row => row.day === day && row.networks.includes("facebook") && row.kind !== "flyer_photo" && (!("state" in row) || !kongVacant(row)));
        // Only where the three videos are taken (an empty place is filled by the plan itself) and Facebook has room for a fifth post.
        if (slot < now + KONG_REMAKE_MS || today.length !== KONG_DAILY_MAX || kongFacebookFull(live, day) || today.some(row => Date.parse(row.slotAt) === slot)) continue; const extra = made(slot, "x0", ["facebook"]); if (!extra) continue;
        const draft: KongDraft = { weekOf, day, lane: "x0", slotAt: new Date(slot).toISOString(), networks: ["facebook"], ...extra, look: days.indexOf(day) }; fresh.push(draft); live.push(draft); continue place; }
      break;
    }
  }
  return { moves, fresh };
}

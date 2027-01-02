// "Redes KONG", the factory's team for KONG's own pages. Each visit: read KONG's agenda, fill the week, have the files made,
// give what the owner approved to the Social Hub's queue, see what came out and measure it. It uses no AI and it never
// publishes by itself: the queue, the accounts and the calls to the networks are the Social Hub's. Off without KONG_SOCIAL_ENABLED.
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isKongDay, KONG_NETWORK_NAME, KONG_SOCIAL_NETWORKS, kongAddDays, kongCaption, kongCaptionProblems, kongClub, kongDay, kongFacts, kongGroupKey, kongMonday, KONG_FORMAT_NAME, kongFormatOf, kongKindName, KONG_OWN_MUSIC, kongTitle, kongPostLink, kongPublishedText, kongTime, KONG_STARTS, kongTooEarly, kongWeekend, kongYoutubeTitleProblems, KONG_WEEK_DESIGN, type KongDesignStanding, type KongAccount, type KongAuto, type KongEvent, type KongFormat, type KongMedia, type KongMetrics, type KongNetwork, type KongReport, type KongWeek, type KongWorking } from "@shared/kong-social";
import { KONG_DESIGN_DAYS, kongDesignStanding, KONG_STANDING_DAYS, kongSoundStanding, kongStanding, mixKongFormats, type KongSample } from "./kong-social-formats";
import { KONG_STANDING_YES, KONG_TEAM } from "@shared/social-hub";
import { countKongGuestlists, KONG_REMAKE_MS, kongOpenings, kongRemakeable, planKongGuestlists } from "./kong-social-guestlists";
import type { SocialMetricSnapshot, SocialPost, SocialPostInput, SocialPostTarget } from "@shared/social-hub";
import { buildKongVideoBrief, measuredPosts } from "@shared/kong-video-brief.mjs";
import { KONG_TIKTOK_MAX_BYTES, kongFileFor, kongFileProblem, kongStoredProblem } from "./kong-social-files";
import { isKongWeek, judgeKongTest, kongWeekTold, KONG_DAILY_MAX, kongByHand, kongChanged, kongDefaults, kongFromTemplate, kongOtherText, kongHash, kongLeads, kongListKind, KONG_NOTICE_MS, kongStandingProblem, kongYesHolds, kongSameNights, kongSongFor, kongSongName, kongTesting, kongUntil, kongVacant, kongWeeks, planKongWeek, type KongRow } from "./kong-social-plan";
import { kongWeekPlace, planKongWeekVideos } from "./kong-social-week";
import type { KongRendered, KongRenderer, KongRenderInput } from "./kong-social-render";
import { KongSourceError, readKongAgenda, readKongOpen } from "./kong-social-source";
import { kongItem, KongSocialError, type KongHandoff, type KongHandoffState, type KongLocked, type KongStore } from "./kong-social-store";
import { MEDIA_MAX_BYTES, readMedia, saveUpload, type MediaStore } from "./social-hub/media";
import type { SocialHub } from "./social-hub/scheduler";

type Env = Readonly<Record<string, string | undefined>>;
export const KONG_CREATED_BY = KONG_TEAM;
/** The Social Hub as this team uses it. `accounts`: the ones connected by signing in, never a number typed by hand. */
export type KongHub = { ready(): Promise<unknown>; refresh(): Promise<void>; flush(): Promise<void>; hub(): SocialHub; accounts(): { rows: { network: string; accountId: string; label: string; connectedAt?: string }[]; problem: string | null } };
export type KongDeps = { owner: string; env: Env; store: KongStore; now: () => number; request: typeof fetch; hub: KongHub; media: MediaStore; render: KongRenderer | null; /** Programs that the server needs to make the files and does not have. */ lacks?: () => Promise<string[]>; /** Tells the owner, once, that it stopped: no causes = everything is fine again. */ tell?: (causes: string[]) => Promise<unknown>; /** The hub sends what is due. It goes before a video starts to be made, which can take minutes. */ publish?: () => Promise<unknown> };
export const kongSocialEnabled = (env: Env) => env.KONG_SOCIAL_ENABLED === "true";
const HOUR = 3_600_000, DAY = 24 * HOUR, RENDER_BUDGET_MS = 90_000;
const list = (words: string[]) => words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} y ${words.at(-1)}`, names = (networks: KongNetwork[]) => list(networks.map(network => KONG_NETWORK_NAME[network]));
const automatic = (row: Pick<KongRow, "networks">) => row.networks.filter(network => network !== "tiktok");

// ---- Accounts ----
/** As the network itself names the account when it is connected. Exact: a page of another brand never matches. */
const NAMES: Record<KongNetwork, { label: string; is: RegExp }> = { facebook: { label: "Página Kong", is: /^kong$/i }, instagram: { label: "@kong.app", is: /^@?kong\.app$/i }, tiktok: { label: "@kongnightlife", is: /^@?kongnightlife$/i }, youtube: { label: "@kongnightlife", is: /^(?:.*\()?@kongnightlife\)?$/i } };
type Found = Record<KongNetwork, { accountId: string | null; why: string | null; connectedAt: string | null }>;
export function kongAccounts(hub: Pick<KongHub, "accounts">): Found {
  const { rows, problem } = hub.accounts();
  return Object.fromEntries(KONG_SOCIAL_NETWORKS.map(network => { const mine = rows.filter(row => row.network === network && NAMES[network].is.test(row.label.trim())), name = KONG_NETWORK_NAME[network];
    return [network, mine.length === 1 ? { accountId: mine[0].accountId, why: null, connectedAt: mine[0].connectedAt ?? null } : { accountId: null, connectedAt: null, why: problem ?? (mine.length ? `Hay ${mine.length} cuentas de ${name} con el nombre de KONG: deja solo una en el Social Hub.` : `Falta conectar ${name} (${NAMES[network].label}) en el Social Hub, entrando con la cuenta.`) }]; })) as Found;
}
const hubOn = (env: Env) => env.SOCIAL_HUB_PUBLISHING_ENABLED === "true" && env.SOCIAL_HUB_SCHEDULER === "on";
const publicUrl = (env: Env) => { try { const url = new URL(env.SOCIAL_HUB_PUBLIC_URL?.trim().replace(/^(?!https?:)/, "https://") ?? ""); return url.protocol === "https:" ? url.origin : null; } catch { return null; } };
const filesProblem = (row: Pick<KongRow, "kind" | "media" | "media4k">, networks: KongNetwork[]) => networks.map(network => { const file = kongFileFor(row, network); return file && kongFileProblem(network, row.kind, file); }).find(Boolean) ?? null;

// ---- What the owner does ----
export async function approveKongItems(deps: KongDeps, ids: string[], hashes: string[]) {
  if (ids.length !== hashes.length) throw new KongSocialError(400, "Cada pieza necesita su huella."); const approved: string[] = [], changed: string[] = [], rows: KongRow[] = [];
  for (const [index, id] of ids.entries()) rows.push(await deps.store.locked(id, async item => {
    const { row } = item, same = kongHash(row) === hashes[index]; if (same && row.approvedHash === hashes[index] && row.state !== "rejected" && kongYesHolds(row, item.auto)) { approved.push(id); return row; }
    if (!same || row.state !== "waiting_owner" || !row.media || Date.parse(row.slotAt) <= deps.now() || kongCaptionProblems(row.caption, row.hashtags, kongFacts(row.events, row.guestlistFor, isKongWeek(row))).length) { changed.push(id); return row; }
    await item.set({ state: "approved", approvedHash: hashes[index], approvedBy: "owner", heldReason: null, ...(kongByHand(row) ? { byHand: "pending" as const } : {}) }); approved.push(id); return row;
  }));
  // He sees it in the queue at once. If this fails, the next visit does the same.
  for (const [index, row] of rows.entries()) if (row.state === "approved" && !row.byHand) { await handOffKongItem(deps, row.id).catch(() => undefined); rows[index] = await deps.store.locked(row.id, async item => item.row); }
  return { rows, approved, changed };
}
/** A piece that already started in some network is not changed: it would be one thing there and another here. */
async function takeBack(deps: KongDeps, item: KongLocked) {
  const open = item.handoffs.filter(row => row.state !== "cancelled"); if (!open.length) return; await deps.hub.ready(); await deps.hub.refresh(); const hub = deps.hub.hub();
  const out = open.filter(row => { const post = hub.get(row.hubId); return row.state === "published" || row.state === "unconfirmed" || ["published", "publishing"].includes(post?.status ?? "") || post?.results.some(result => result.unconfirmed); });
  if (out.length) throw new KongSocialError(409, `Ya salió o está saliendo en ${names(out.map(row => row.network))}: no se puede cambiar.`);
  for (const row of open) { const post = hub.get(row.hubId); if (post?.status === "failed") hub.cancel(row.hubId); else if (!await hub.withdraw(row.hubId, { publishAt: row.publishAt, targets: [{ network: row.network, accountId: row.accountId }] })) throw new KongSocialError(409, `Ya está saliendo en ${KONG_NETWORK_NAME[row.network]}: no se puede cambiar.`); }
  await deps.hub.flush();
}
export type KongEdit = { hash: string; caption: string; hashtags: string[]; slotAt: string; networks: KongNetwork[]; youtubeTitle?: string | null };
export async function editKongItem(deps: KongDeps, id: string, edit: KongEdit): Promise<KongRow> {
  // What is stopped comes back only if KONG says now that it is true. The rest is looked at with what was read last.
  const before = await deps.store.locked(id, async item => item.row), stopped = before.state === "held" || before.state === "failed", agenda = stopped ? await freshAgenda(deps) : (await deps.store.reading()).agenda, usable = new Set((await deps.store.clips()).map(clip => clip.id));
  await deps.hub.ready(); const onChannelOf = othersOnChannel(deps);
  return deps.store.locked(id, async item => {
  const { row } = item; if (kongHash(row) !== edit.hash) throw new KongSocialError(409, "La pieza cambió desde que la viste."); if (row.state === "published" || row.state === "rejected") throw new KongSocialError(409, "Esa pieza ya no se puede cambiar.");
  if (!agenda || (!stopped && ["held", "failed"].includes(row.state))) throw new KongSocialError(409, "No pude comprobar en KONG si ese evento sigue en pie. Prueba en unos minutos.");
  const untrue = kongChanged(row, agenda); if (untrue) throw new KongSocialError(409, `${untrue} Esa pieza ya no se puede usar.`); if (row.clipId && !usable.has(row.clipId)) throw new KongSocialError(409, "Dijiste que ese video no se use.");
  const slot = Date.parse(edit.slotAt), networks = KONG_SOCIAL_NETWORKS.filter(network => edit.networks.includes(network)), facts = kongFacts(row.events, row.guestlistFor, isKongWeek(row)), problems = kongCaptionProblems(edit.caption, edit.hashtags, facts), youtubeTitle = edit.youtubeTitle === undefined ? row.youtubeTitle : edit.youtubeTitle?.trim() || null;
  if (networks.includes("youtube")) problems.push(...youtubeTitle ? kongYoutubeTitleProblems(youtubeTitle, facts) : ["Falta el título de YouTube."]);
  if (!networks.length) problems.push("Elige al menos una red."); else if (Number.isFinite(slot) && kongTooEarly({ networks, slotAt: new Date(slot).toISOString() })) problems.push("Instagram empieza el lunes 4 de enero: elige ese día o uno después."); const allowed = row.kind === "flyer_photo" ? ["facebook"] : row.networks.includes("tiktok") ? ["tiktok"] : row.networks.includes("instagram") ? ["instagram"] : ["facebook", "youtube"];
  if (networks.some(network => !allowed.includes(network))) problems.push(row.kind === "flyer_photo" ? "Las fotos van solo a Facebook." : "Instagram y TikTok van cada uno en su propia pieza, y los de YouTube y Facebook en la suya.");
  if (!(slot > deps.now())) problems.push("Esa hora ya pasó."); if (!(slot < Math.min(...row.events.map(event => Date.parse(event.startsAt))))) problems.push("Tiene que salir antes de que empiece el evento.");
  if (Number.isFinite(slot) && kongFormatOf(row) === "list" && kongWeekend(row.events, row.weekOf) && kongMonday(kongDay(slot)) !== row.weekOf) problems.push("Ese video dice «this weekend»: tiene que salir en esa misma semana.");
  if (Number.isFinite(slot) && isKongWeek(row)) { if (kongMonday(kongDay(slot)) !== row.weekOf) problems.push("Ese video dice «this week»: tiene que salir en esa misma semana."); if (kongWeekTold(item.siblings.filter(other => other.state !== "rejected"), kongDay(slot), networks)) problems.push("Ese día ya hay una agenda sobre video real en esa red."); }
  const onChannel = Number.isFinite(slot) ? onChannelOf({ slotAt: new Date(slot).toISOString() }, "youtube") : 0, day = Number.isFinite(slot) ? kongDay(slot) : row.day, others = item.siblings.filter(other => other.day === day && !kongVacant(other) && other.kind !== "flyer_photo");
  if (row.kind !== "flyer_photo") for (const network of networks) { const there = others.filter(other => other.networks.includes(network)); if (network !== "facebook" && there.length + (network === "youtube" ? onChannel : 0) >= KONG_DAILY_MAX) problems.push(`Ese día ya hay ${KONG_DAILY_MAX} en ${KONG_NETWORK_NAME[network]}.`); else if (there.some(other => Date.parse(other.slotAt) === slot)) problems.push(`A esa hora ya sale otra en ${KONG_NETWORK_NAME[network]}.`); }
  const file = filesProblem(row, networks); if (file) problems.push(file); if (problems.length) throw new KongSocialError(400, problems[0], problems);
  await takeBack(deps, item); const moved = day !== row.day || kongVacant(row);
  await item.set({ caption: edit.caption, hashtags: edit.hashtags, youtubeTitle, slotAt: new Date(slot).toISOString(), networks, day, weekOf: kongMonday(day), ...(moved ? { lane: `${row.lane[0]}-${row.id}` } : {}), revision: row.revision + 1, touched: true, approvedHash: null, byHand: null, heldReason: null, state: row.media ? "waiting_owner" : "needs_media" }); return row;
  });
}
export const rejectKongItem = (deps: KongDeps, id: string, hash: string) => deps.store.locked(id, async item => {
  if (item.row.state === "rejected") return item.row; if (kongHash(item.row) !== hash) throw new KongSocialError(409, "La pieza cambió desde que la viste."); if (item.row.state === "published") throw new KongSocialError(409, "Esa pieza ya salió.");
  await takeBack(deps, item); await item.set({ state: "rejected", approvedHash: null, byHand: null, heldReason: null }); return item.row;
});
/**
 * What he posts himself. TikTok does not accept an app that only posts to its owner's accounts, so nothing of KONG is given to
 * its API; and on Instagram the song is added inside the app. He programs it there and says so here.
 */
export const markKongByHand = (deps: KongDeps, id: string, network: "tiktok" | "instagram", hash: string, scheduled: boolean) => deps.store.locked(id, async item => {
  const { row } = item; if (kongHash(row) !== hash) throw new KongSocialError(409, "La pieza cambió desde que la viste."); if (!row.networks.includes(network) || !kongByHand(row)) throw new KongSocialError(400, `Esa pieza no se programa a mano en ${KONG_NETWORK_NAME[network]}.`); if (!row.byHand || row.approvedHash !== hash) throw new KongSocialError(400, "Primero aprueba la pieza."); if ((row.byHand === "scheduled") === scheduled) return row;
  if (!scheduled && Date.parse(row.slotAt) <= deps.now()) throw new KongSocialError(400, "Su hora ya pasó."); await item.set(scheduled ? { state: "queued", byHand: "scheduled", heldReason: null } : { state: "approved", byHand: "pending", posted: null, heldReason: null }); return row;
});

/** The link of what he posted in the app. It says that it is out, also if nobody marked it in time, and lets its numbers be read. Null takes the link away. */
export const linkKongByHand = (deps: KongDeps, id: string, network: "tiktok" | "instagram", hash: string, text: string | null) => deps.store.locked(id, async item => {
  const { row } = item, now = deps.now(); if (kongHash(row) !== hash) throw new KongSocialError(409, "La pieza cambió desde que la viste."); if (!row.networks.includes(network) || !kongByHand(row)) throw new KongSocialError(400, `Esa pieza no se publica a mano en ${KONG_NETWORK_NAME[network]}.`);
  if (text === null) { await item.set({ posted: null }); return row; } const link = kongPostLink(network, text); if (!link) throw new KongSocialError(400, network === "tiktok" ? "Ese enlace no es de un video de @kongnightlife en TikTok." : "Ese enlace no es de un Reel de @kong.app en Instagram.");
  if (item.siblings.some(other => other.posted?.url === link.url)) throw new KongSocialError(400, "Ese enlace ya está en otra pieza.");
  // His yes, or that he posted it himself after its hour went by: one that is waiting, or that stopped for another reason, is not said to be out.
  const late = row.state === "held" && !row.byHand && !!row.media && Date.parse(row.slotAt) <= now && /nadie la marcó/.test(row.heldReason ?? ""); if (!late && !row.byHand) throw new KongSocialError(400, "Primero aprueba la pieza.");
  await item.set({ posted: { ...link, at: null }, byHand: "scheduled", heldReason: null, state: "published" }); return row;
});
/** Another kind of video for pieces that still wait for him, because he asked for it. What he approved is never touched. The new file has to be seen and approved. */
export async function changeKongFormats(deps: KongDeps, changes: { id: string; hash: string; format: KongFormat }[]): Promise<{ rows: KongRow[]; changed: string[] }> {
  const rows: KongRow[] = [], changed: string[] = [];
  for (const { id, hash, format } of changes) { let old: string | null = null;
    rows.push(await deps.store.locked(id, async item => { const { row } = item; if (!canChangeFormat(row, deps.now()) || kongHash(row) !== hash || !["animated", "still", "short", "hook"].includes(format) || kongFormatOf(row) === format) { changed.push(id); return row; }
      old = row.media!.url.split("/").at(-1)!; await item.set({ format, media: null, state: "needs_media", heldReason: null, revision: row.revision + 1, touched: true }); return row; }));
    if (old) await deps.store.releaseFile(old, file => deps.media.remove(file)).catch(() => undefined); }
  return { rows, changed };
}
/** Only the ones that he posts by hand, with time to make the new file and look at it. */
const canChangeFormat = (row: KongRow, now: number) => row.state === "waiting_owner" && !!row.media && row.kind === "flyer_video" && row.events.length === 1 && kongByHand(row) && Date.parse(row.slotAt) > now + 2 * HOUR;
function proposal(rows: readonly KongRow[], now: number): NonNullable<KongWeek["proposal"]> {
  return ["t", "i"].flatMap(lane => { const mine = rows.filter(row => row.lane.startsWith(lane) && !kongVacant(row)), free = mine.filter(row => canChangeFormat(row, now) && kongFormatOf(row) === "animated"); return mixKongFormats(free, mine.filter(row => !free.includes(row)).map(kongFormatOf)).map(({ piece, format }) => ({ id: piece.id, hash: kongHash(piece), format })); });
}

// ---- "Publicar solo": the owner's standing yes ----
/** Takes the yes away from what it no longer covers: his standing one ended, or he stopped everything. It goes back to wait for him. Returns how many were already going out. */
async function recall(deps: KongDeps): Promise<{ back: number; late: number }> {
  const now = deps.now(), auto = await deps.store.auto(); let back = 0, late = 0; if (!auto.off) return { back, late };
  for (const old of await deps.store.between(now - 7 * HOUR, now + 15 * DAY)) { if (!["approved", "queued"].includes(old.state) || old.byHand === "scheduled" || kongYesHolds(old, auto)) continue;
    try { if (await deps.store.locked(old.id, async item => { const { row } = item; if (!["approved", "queued"].includes(row.state) || row.byHand === "scheduled" || kongYesHolds(row, item.auto)) return false; await takeBack(deps, item); await item.set({ state: "waiting_owner", approvedHash: null, byHand: null, heldReason: null, revision: row.revision + 1 }); return true; })) back++; }
    catch (error) { if (!(error instanceof KongSocialError)) throw error; late++; } }
  return { back, late };
}
/** Only from his own session: the door looks at who he is. From this moment the guard already stops what is in the queue; taking it out is the next step, and a visit ends it if this is cut. */
export async function orderKongAuto(deps: KongDeps, action: "on" | "off" | "stop", by: string): Promise<{ auto: KongAuto; back: number; late: number; inApp: number }> {
  const auto = await deps.store.orderAuto(action, by), done = action === "on" ? { back: 0, late: 0 } : await recall(deps).catch(() => ({ back: 0, late: 0 })); // What he already scheduled inside TikTok cannot be stopped from here: he is told how many there are.
  const now = deps.now(), inApp = action === "stop" ? (await deps.store.between(now, now + 15 * DAY)).filter(row => row.state === "queued" && row.byHand === "scheduled").length : 0; return { auto: { on: auto.on, at: auto.at }, ...done, inApp };
}
/** With "Publicar solo" on, the team's own pieces that meet every condition get their yes by it, and it is written down like that. The rest waits for him. */
async function approveAlone(deps: KongDeps): Promise<number | undefined> {
  if (!(await deps.store.auto()).on) return undefined; const now = deps.now(), rows = (await deps.store.between(now + KONG_NOTICE_MS, now + 15 * DAY)).filter(row => row.state === "waiting_owner" && !row.touched); if (!rows.length) return 0;
  const agenda = await freshAgenda(deps); if (!agenda) return 0; const clips = new Set((await deps.store.clips()).map(clip => clip.id)), accounts = kongAccounts(deps.hub), connected = (network: KongNetwork) => !!accounts[network].accountId; let done = 0;
  const others = othersOnChannel(deps);
  for (const old of rows) { const look = { now, agenda, clips, connected, others }; if (kongStandingProblem(old, { ...look, siblings: [] }) || filesProblem(old, automatic(old)) || await kongStoredProblem(deps.media, old.media!)) continue;
    const yes = await deps.store.locked(old.id, async item => { const { row } = item; if (!item.auto.on || row.revision !== old.revision || kongHash(row) !== kongHash(old) || kongStandingProblem(row, { ...look, siblings: item.siblings })) return false; await item.set({ state: "approved", approvedHash: kongHash(row), approvedBy: "standing", heldReason: null, ...(kongByHand(row) ? { byHand: "pending" as const } : {}) }); return true; }, true);
    if (yes) { done++; if (!kongByHand(old)) await handOffKongItem(deps, old.id).catch(() => undefined); } }
  return done;
}
/** What has to be scheduled in TikTok by hand, with everything that it needs. Only what has its yes. */
export async function kongTiktokList(deps: KongDeps) {
  const now = deps.now(), auto = await deps.store.auto(), base = publicUrl(deps.env), rows = (await deps.store.between(now - HOUR, now + 15 * DAY)).filter(row => row.networks.includes("tiktok") && row.byHand && !row.posted && ["approved", "queued"].includes(row.state) && !!row.media && (row.byHand === "scheduled" || (row.approvedHash === kongHash(row) && kongYesHolds(row, auto))));
  return { items: rows.map(row => ({ id: row.id, hash: kongHash(row), slotAt: row.slotAt, venue: row.venue, format: kongKindName(row), file: { url: base ? new URL(row.media!.url, base).href : row.media!.url, sha256: row.media!.sha256, bytes: row.media!.bytes ?? null, seconds: row.media!.seconds ?? null }, text: kongPublishedText(row.caption, row.hashtags), song: row.media!.sound === "own" ? null : row.song ?? null, ...(row.media!.sound === "own" ? { music: KONG_OWN_MUSIC } : {}), scheduled: row.byHand === "scheduled" })) };
}

// ---- To the Social Hub's queue, once ----
export function kongTarget(row: Pick<KongRow, "kind" | "youtubeTitle">, network: KongNetwork, accountId: string): SocialPostTarget {
  if (network === "tiktok") throw new Error("KONG_TIKTOK_BY_HAND"); if (network === "youtube" && !row.youtubeTitle) throw new Error("KONG_YOUTUBE_TITLE_MISSING");
  // A Reel out of the feed on Instagram; a Reel on Facebook; on YouTube always with the piece's own title.
  const options: SocialPostTarget["options"] = row.kind === "flyer_photo" ? undefined : network === "instagram" ? { shareToFeed: false } : network === "facebook" ? { format: "reel" } : { title: row.youtubeTitle! };
  return { network, accountId, ...(options ? { options } : {}) };
}
/** Each network has one place in the queue with a number made from the piece, so asking again (after a cut, or from two servers) is the same one. */
export async function handOffKongItem(deps: KongDeps, id: string): Promise<number> {
  const base = publicUrl(deps.env); if (!hubOn(deps.env) || !base) return 0; await deps.hub.ready(); await deps.hub.refresh(); const accounts = kongAccounts(deps.hub), now = deps.now();
  const auto = await deps.store.auto(), fits = (row: KongRow) => kongYesHolds(row, auto) && !kongTooEarly(row) && ["approved", "queued"].includes(row.state) && !row.byHand && !kongByHand(row) && !!row.media && row.approvedHash === kongHash(row) && kongUntil(row) > now;
  const look = await deps.store.locked(id, async item => ({ row: item.row, next: fits(item.row) ? automatic(item.row).filter(network => { const there = item.handoffs.find(handoff => handoff.network === network); return there ? there.state === "sending" : !!accounts[network].accountId; }) : [] })); if (!look.next.length) return 0;
  // The file that goes is the one that he approved, and it fits in each network. Otherwise it waits, whole.
  const files = [...new Set(look.next.map(network => kongFileFor(look.row, network)!))]; let bad = filesProblem(look.row, look.next); for (const file of files) bad ??= await kongStoredProblem(deps.media, file);
  // First it is written down that it will go in the queue: if this server dies now, whoever changes the piece knows what to take back.
  const waiting = await deps.store.locked(id, async item => { if (!fits(item.row) || !kongYesHolds(item.row, item.auto) || item.row.revision !== look.row.revision) return false; if (bad) { if (!item.handoffs.length) await item.set({ state: "held", approvedHash: null, heldReason: bad }); return false; } for (const network of look.next) if (!item.handoffs.some(row => row.network === network)) await item.handOff(network, accounts[network].accountId!); return true; }); if (!waiting) return 0;
  return deps.store.locked(id, async item => {
    const { row } = item, mine = item.handoffs.filter(handoff => handoff.state === "sending"); if (!mine.length || !fits(row) || !kongYesHolds(row, item.auto)) return 0;
    for (const handoff of mine) { const input: SocialPostInput = { brand: "kong", caption: kongPublishedText(row.caption, row.hashtags), mediaKind: row.kind === "flyer_photo" ? "image" : "video", mediaUrls: [new URL(kongFileFor(row, handoff.network)!.url, base).href], targets: [kongTarget(row, handoff.network, handoff.accountId)], publishAt: row.slotAt, expiresAt: new Date(kongUntil(row)).toISOString(), createdBy: KONG_CREATED_BY };
      const post = deps.hub.hub().create(input, handoff.hubId); if (post.status === "pending_approval") deps.hub.hub().approve(post.id, row.approvedBy === "standing" ? KONG_STANDING_YES : "robert"); }
    await deps.hub.flush(); for (const handoff of mine) await item.mark(handoff.network, "queued"); await item.set({ state: "queued", heldReason: null }); return mine.length;
  });
}
/** What the queue says of one place of a piece. */
function seen(post: SocialPost | undefined): { state: KongHandoffState; url?: string; reason?: string; publishedAt?: string } | null {
  if (!post) return null; const result = post.results[0];
  if (post.status === "published") return { state: "published", url: result.url, publishedAt: result.publishedAt ?? post.publishAt };
  if (post.status === "cancelled") return { state: "cancelled", reason: result.error === "expired" ? `pasó su hora y no salió tarde${post.held ? ` (${post.held.replace(/\.$/, "")})` : ""}` : "se canceló en el Social Hub" };
  if (post.status === "failed") return { state: result.unconfirmed ? "unconfirmed" : "failed", reason: result.unconfirmed ? "no se pudo comprobar si salió; no se repite sola" : (result.error ?? "la red no la aceptó").slice(0, 200) };
  return { state: "queued", reason: post.held };
}
/** The state of the whole piece, from each network. It is "published" only if it is out and nothing failed. */
export function kongOutcome(row: KongRow, handoffs: readonly KongHandoff[], now: number): { state: "approved" | "queued" | "published" | "failed"; heldReason: string | null } {
  const networks = automatic(row), of = (network: KongNetwork) => handoffs.find(item => item.network === network), late = kongUntil(row) <= now, are = (...states: KongHandoffState[]) => networks.filter(network => states.includes(of(network)?.state as KongHandoffState));
  const out = are("published"), absent = networks.filter(network => !of(network)), open = are("queued", "sending"), bad = are("failed", "unconfirmed", "cancelled"), /* it is out, and the network says something of its music */ told = out.filter(network => of(network)!.reason);
  const notes = [...[...bad, ...told].map(network => `${KONG_NETWORK_NAME[network]}: ${of(network)!.reason ?? "no salió"}.`), ...(absent.length && late ? [`${names(absent)}: no estaba conectada la cuenta.`] : []), ...open.flatMap(network => of(network)!.reason ? [`${KONG_NETWORK_NAME[network]}: ${of(network)!.reason}`] : [])], said = notes.length ? `${out.length ? `Salió en ${names(out)}. ` : ""}${notes.join(" ")}`.slice(0, 600) : null;
  if (open.length && !(late && open.every(network => of(network)!.state === "sending"))) return { state: "queued", heldReason: said }; if (absent.length && !late) return { state: handoffs.length ? "queued" : "approved", heldReason: said };
  return out.length && !bad.length && !told.length ? { state: "published", heldReason: said } : { state: "failed", heldReason: said ?? "No llegó a la cola." };
}
/** Reads what happened in the queue. Safe to ask for at any moment: it sends nothing. */
export async function syncKongSocial(deps: KongDeps): Promise<void> {
  await deps.hub.ready(); await deps.hub.refresh(); const now = deps.now(), notices = new Map(deps.hub.hub().metricsHistory(KONG_CREATED_BY, 10).flatMap(row => { const said = row.snapshots.findLast(shot => shot.musicNotice)?.musicNotice; return said ? [[`${row.hubPostId}|${row.network}`, said] as const] : []; }));
  for (const old of await deps.store.between(now - 9 * DAY, now + 15 * DAY)) if (["queued", "published", "failed"].includes(old.state) && !old.byHand) await deps.store.locked(old.id, async item => {
    if (!["queued", "published", "failed"].includes(item.row.state) || item.row.byHand) return;
    for (const handoff of item.handoffs) { const is = seen(deps.hub.hub().get(handoff.hubId)); if (is?.state === "published") is.reason = notices.get(`${handoff.hubId}|${handoff.network}`) ?? (handoff.state === "published" ? handoff.reason ?? undefined : undefined); if (is && handoff.state !== "sending" && (is.state !== handoff.state || (is.url ?? handoff.url) !== handoff.url || (is.reason ?? null) !== handoff.reason)) { await item.mark(handoff.network, is.state, is); Object.assign(handoff, { state: is.state, reason: is.reason ?? null }); } }
    const whole = kongOutcome(item.row, item.handoffs, deps.now()); if (whole.state !== item.row.state || whole.heldReason !== (item.row.heldReason ?? null)) await item.set(whole);
  });
}

// ---- Steps of a visit ----
/** Stops a piece that should not go out any more, also if it had his yes. False: it changed meanwhile, or it is already going out. */
async function stopItem(deps: KongDeps, old: KongRow, why: string): Promise<boolean> {
  try { return await deps.store.locked(old.id, async item => { if (item.row.revision !== old.revision || ["published", "rejected"].includes(item.row.state)) return false; await takeBack(deps, item); await item.set({ state: "held", byHand: null, approvedHash: null, revision: item.row.revision + 1, heldReason: item.row.byHand === "scheduled" ? `${why} Quítala también de ${names(item.row.networks)}.` : why }); return true; }); }
  catch (error) { if (!(error instanceof KongSocialError)) throw error; return false; }
}
const OPEN = ["needs_media", "waiting_owner", "approved", "queued"];
/** Right before something goes out, KONG has to have said that it is true less than half an hour ago. */
const FRESH_MS = 30 * 60_000;
/** `soon`: something is about to go out, so KONG is asked again after twenty minutes, or after three if it did not answer. */
async function readAgenda(deps: KongDeps, soon = false, opened = false): Promise<string> {
  if (!await deps.store.claimReading(...(opened ? [60_000, 60_000] as const : soon ? [20 * 60_000, 3 * 60_000] as const : []))) return "not_due"; const now = deps.now();
  try { const all = await readKongAgenda(deps.request), before = await deps.store.reading();
    // A city that had nights yesterday does not have none today: that answer is not believed.
    if (!all.some(event => Date.parse(event.startsAt) > now) && before.agenda.some(event => Date.parse(event.startsAt) > now)) throw new KongSourceError("KONG_ANSWER_INVALID"); await deps.store.saveReading({ agenda: all.filter(event => { const at = Date.parse(event.startsAt); return at > now - DAY && at < now + 22 * DAY; }) }); await deps.store.noteOpenings((await deps.store.reading()).agenda.flatMap(kongOpenings)); }
  catch (error) { await deps.store.saveReading({ error: error instanceof KongSourceError ? error.code : "KONG_UNREACHABLE" }); return "failed"; }
  const { agenda } = await deps.store.reading(); let held = 0;
  // Whatever is no longer true stops, also if it had his yes and was in the queue.
  // Also what should have gone out a while ago and is still waiting. Once its night began, KONG takes it off its list and that says nothing.
  for (const old of await deps.store.between(now - 7 * HOUR, now + 15 * DAY)) { if (!OPEN.includes(old.state) || old.events.some(event => Date.parse(event.startsAt) <= now)) continue; const why = kongChanged(old, agenda); if (why && await stopItem(deps, old, why)) held++; }
  return held ? `held_${held}` : "read";
}
/** A guestlist that opened since the last whole reading. KONG is asked only for the open ones, every quarter of an hour; when there is a new one, the whole agenda is read at once. */
const DEALS_MS = 12 * 60_000;
async function guestlistOpened(deps: KongDeps): Promise<boolean> {
  const { okAt, agenda } = await deps.store.reading(), now = deps.now(); if (!okAt || !await deps.store.claimDeals(DEALS_MS)) return false; let open: KongEvent[]; try { open = await readKongOpen(deps.request); } catch { return false; }
  return open.some(event => { const at = Date.parse(event.startsAt); return at > now && at < now + 21 * DAY && !agenda.some(is => (is.guestlistFor === event.guestlistFor || is.alsoFor?.includes(event.guestlistFor!)) && (is.id === event.id || (is.venue === event.venue && is.startsAt === event.startsAt))); });
}
/** What KONG says now, or null: it does not answer, or what it said is older than half an hour. */
async function freshAgenda(deps: KongDeps) { await readAgenda(deps, true); const { okAt, agenda } = await deps.store.reading(); return okAt && deps.now() - Date.parse(okAt) <= FRESH_MS ? agenda : null; }
const dueSoon = async (deps: KongDeps) => (await deps.store.between(deps.now() - HOUR, deps.now() + 25 * 60_000)).some(row => ["approved", "queued"].includes(row.state));
/**
 * The hub asks this right before it sends one of our pieces, whoever woke it. Null = it may go. A reason = it waits, and it is asked
 * again a minute later; it never goes out more than an hour late.
 */
export async function kongMayGo(deps: KongDeps, hubId: string): Promise<string | null> {
  if (!kongSocialEnabled(deps.env)) return "Redes KONG está apagado: lo que estaba en cola espera."; if (!await deps.store.byHub(hubId)) return "No encuentro la pieza que aprobaste.";
  const agenda = await freshAgenda(deps); if (!agenda) return "No pude comprobar en KONG si el evento sigue en pie.";
  const found = await deps.store.byHub(hubId), row = found?.row; if (!row || found.revision !== row.revision || !["approved", "queued"].includes(row.state) || row.approvedHash !== kongHash(row)) return row?.heldReason ?? "Esa versión ya no tiene tu sí.";
  if (!kongYesHolds(row, await deps.store.auto())) return row.approvedBy === "standing" ? "«Publicar solo» está apagado: espera tu sí." : "Pulsaste «Parar todo»: espera tu sí.";
  if (kongTooEarly(row)) return STARTS; const why = kongChanged(row, agenda) ?? (row.clipId && !(await deps.store.clips()).some(clip => clip.id === row.clipId) ? "Dijiste que ese video no se use." : null); if (why) await stopItem(deps, row, why); return why;
}
const STARTS = "Instagram empieza la semana que viene, el lunes 4 de enero.";
/** What is there for a network that has not started is not asked for, counted or told as a failure. What really went out is. */
const resting = (row: KongRow) => kongTooEarly(row) && row.state !== "published" && row.byHand !== "scheduled";
/** Lets go of a piece that has not gone out, to make it again in the same place. False: it changed meanwhile, he put his hand in it, or it is already going out. */
async function again(deps: KongDeps, id: string, revision: number, work: (item: KongLocked) => Promise<boolean>, free: (row: KongRow) => boolean = row => kongRemakeable(row, deps.now())): Promise<boolean> {
  let old: string | null = null; try { if (!await deps.store.locked(id, async item => { if (item.row.revision !== revision || !free(item.row)) return false; old = item.row.media?.url.split("/").at(-1) ?? null; await takeBack(deps, item); return work(item); })) return false; } catch (error) { if (!(error instanceof KongSocialError)) throw error; return false; }
  if (old) await deps.store.releaseFile(old, file => deps.media.remove(file)).catch(() => undefined); return true;
}
/** A guestlist that opened is told: in the pieces of that night, and in the next good place of each network. And Instagram is shared out in its two halves. */
async function announce(deps: KongDeps): Promise<number | undefined> {
  const { okAt, agenda } = await deps.store.reading(), now = deps.now(); if (!okAt || now - Date.parse(okAt) > DAY) return undefined;
  const decisions = await deps.store.decisions(), base = { now, agenda, clips: await deps.store.clips(), defaults: kongDefaults(decisions), testing: kongTesting(decisions), ...kongLeads(decisions), history: await deps.store.between(now - 29 * DAY, now - 9 * DAY), songs: await deps.store.songs(), opened: await deps.store.openings() }, from = now - 9 * DAY, to = now + 15 * DAY; let done = 0;
  const first = planKongGuestlists({ ...base, rows: await deps.store.between(from, to) });
  for (const { id, revision, to: made } of first.moves) if (await again(deps, id, revision, item => item.remake(made))) done++;
  // Only the way it goes out changes: what had the standing yes gets it again, now as the other half.
  for (const { id, revision, sound } of first.sounds) await deps.store.locked(id, async item => { const { row } = item; if (row.revision !== revision || row.sound || !kongRemakeable(row, deps.now())) return; const back = sound === "none" && ["approved", "queued"].includes(row.state); if (back) await takeBack(deps, item); await item.set({ sound, ...(back ? { state: "waiting_owner" as const, approvedHash: null, byHand: null, revision: row.revision + 1 } : {}) }); });
  // With the places as they are now: another server may have done it first.
  if (first.fresh.length) done += await deps.store.plan(from, to, rows => planKongGuestlists({ ...base, rows }).fresh); return done || undefined;
}
/** The agenda of the week over his general videos also enters a week that is already filled: in places that are still free, and never in what is approved by him or in the queue. */
async function mixWeeks(deps: KongDeps): Promise<number | undefined> {
  const clips = await deps.store.clips(); if (!clips.some(clip => clip.general)) return undefined; const { okAt, agenda } = await deps.store.reading(), now = deps.now(); if (!okAt || now - Date.parse(okAt) > DAY) return undefined;
  const decisions = await deps.store.decisions(), from = now - 9 * DAY, to = now + 15 * DAY, base = { now, agenda, clips, weeks: kongWeeks(now), variant: kongDefaults(decisions).caption, leads: kongLeads(decisions).leads, worn: await deps.store.worn(from) }; let done = 0;
  for (const { id, revision, to: made } of planKongWeekVideos({ ...base, rows: await deps.store.between(from, to) }).moves) if (await again(deps, id, revision, item => item.remake(made), row => kongWeekPlace(row, deps.now()))) done++;
  done += await deps.store.plan(from, to, rows => planKongWeekVideos({ ...base, rows }).fresh); return done || undefined;
}
async function plan(deps: KongDeps): Promise<number> {
  const { okAt, agenda } = await deps.store.reading(), now = deps.now(); if (!okAt || now - Date.parse(okAt) > DAY) return 0; // an old agenda is not today's
  const decisions = await deps.store.decisions(), clips = await deps.store.clips(), songs = await deps.store.songs(); let made = 0;
  for (const weekOf of kongWeeks(now)) { const from = kongTime(weekOf, "00:00"), history = await deps.store.between(from - 29 * DAY, from - 8 * DAY), worn = await deps.store.worn(from - 8 * DAY); made += await deps.store.plan(from - 8 * DAY, from + 15 * DAY, rows => planKongWeek({ now, weekOf, agenda, rows, clips, defaults: kongDefaults(decisions), testing: kongTesting(decisions), ...kongLeads(decisions), history, songs, worn })); }
  return made;
}
const TYPES: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".mp4": "video/mp4" };
type Taken = { media: KongMedia; media4k?: KongMedia; withSong: boolean } | { heldReason: string; machine?: boolean };
/** Takes the files as they were made: same bytes, or nothing. */
async function takeFiles(deps: KongDeps, row: KongRow, files: Exclude<KongRendered, { heldReason: string }>[], withSong: boolean): Promise<Taken> { const video = row.kind !== "flyer_photo", read: { media: KongMedia; path: string; type: string; ext: string }[] = [];
  for (const file of files) { const bytes = (await stat(file.path)).size, hash = createHash("sha256"), ext = path.extname(file.path).toLowerCase(), type = TYPES[ext];
    if (row.networks.includes("tiktok") && bytes > KONG_TIKTOK_MAX_BYTES) return { heldReason: `El video de TikTok pesa ${(bytes / 1e6).toFixed(1)} MB y para subirlo desde el navegador caben ${KONG_TIKTOK_MAX_BYTES / 1e6}.` };
    if (bytes > MEDIA_MAX_BYTES) return { heldReason: `El archivo pesa ${Math.round(bytes / 1048576)} MB y nuestro guardado admite ${Math.round(MEDIA_MAX_BYTES / 1048576)} (SOCIAL_HUB_MEDIA_MAX_MB). No se reduce sin avisarte.` };
    for await (const part of createReadStream(file.path)) hash.update(part);
    if (!type || type.startsWith("video/") !== video || hash.digest("hex") !== file.sha256 || !(file.width > 0 && file.height > 0)) return { heldReason: "El archivo que se hizo no es el esperado." };
    read.push({ path: file.path, type, ext, media: { url: "", sha256: file.sha256, width: file.width, height: file.height, ...(file.seconds !== undefined ? { seconds: file.seconds } : {}), bytes, ...(file.audio === "clip" ? { sound: "own" as const } : {}) } }); }
  const bad = filesProblem({ kind: row.kind, media: read[0].media, media4k: read[1]?.media }, automatic(row)); if (bad) return { heldReason: bad };
  for (const file of read) file.media.url = `/social-hub-media/${(await saveUpload(deps.media, createReadStream(file.path), file.type, `redes-kong${file.ext}`)).id}`; return { withSong, media: read[0].media, ...(read[1] ? { media4k: read[1].media } : {}) };
}
async function makeFiles(deps: KongDeps): Promise<number> {
  const songs = await deps.store.songs(), known = await deps.store.songNames(), now = deps.now(), nameOf = (row: KongRow, withSong: boolean, media = row.media) => media?.sound === "own" ? null : kongByHand({ networks: row.networks, withSong, sound: row.sound }) ? kongSongName(row, known) : null;
  for (const row of await deps.store.between(now, now + 15 * DAY)) if (row.state === "waiting_owner" && JSON.stringify(nameOf(row, row.withSong)) !== JSON.stringify(row.song ?? null)) await deps.store.nameSong(row.id, nameOf(row, row.withSong));
  if (!deps.render) return 0; const started = Date.now(); let made = 0, broken = false;
  do {
    const taken = await deps.store.claimRender(); if (!taken) break; const { row, until } = taken, folder = await mkdtemp(path.join(os.tmpdir(), "redes-kong-")), files: string[] = []; let result: Taken;
    try {
      // YouTube, Facebook and Instagram take the same file when it is the same piece: it is made once.
      const twin = row.networks.includes("tiktok") || row.kind === "flyer_photo" ? undefined : (await deps.store.between(Date.parse(row.slotAt) - DAY, Date.parse(row.slotAt) + DAY)).find(other => other.media && other.kind === row.kind && kongFormatOf(other) === kongFormatOf(row) && !other.networks.includes("tiktok") && other.look === row.look && other.clipId === row.clipId && other.eventIds.join() === row.eventIds.join() && other.design === row.design && (isKongWeek(row) || other.withSong === (row.sound !== "none" && !isKongWeek(row) && !!kongSongFor(row, songs))));
      if (twin) { if (await deps.store.saveMedia(row.id, until, { media: twin.media!, ...(twin.media4k ? { media4k: twin.media4k } : {}), withSong: twin.withSong, song: nameOf(row, twin.withSong, twin.media) }, twin.id)) made++; else await deps.store.endRender(row.id, until); continue; }
      let clipPath: string | undefined, songPath: string | undefined; const song = row.kind === "flyer_photo" || row.sound === "none" || isKongWeek(row) /* the song of one night is not the song of five */ ? null : kongSongFor(row, songs);
      if (row.clipId) { const clip = (await deps.store.clips()).find(item => item.id === row.clipId), stored = clip && await deps.media.head(clip.mediaId); if (stored) { clipPath = path.join(folder, clip.mediaId); await pipeline(Readable.from(readMedia(deps.media, stored)), createWriteStream(clipPath)); } }
      if (song) { const stored = await deps.store.songFile(song.id); if (stored) { songPath = path.join(folder, `song.${stored.extension}`); await writeFile(songPath, stored.data); } }
      const format = kongFormatOf(row), kindOf = format === "still" || format === "short" || format === "hook" || format === "list" || format === "week" ? format : undefined;
      const input: KongRenderInput = { kind: row.kind, events: row.events.map(event => ({ title: kongTitle(event), venue: event.venue, startsAt: event.hourKnown ? event.startsAt : kongDay(event.startsAt), timeConfirmed: event.hourKnown, flyerUrl: event.flyerUrl!, artists: event.artists, guestlistFor: event.guestlistFor })), variant: row.look, ...(kindOf ? { format: kindOf } : {}), ...(isKongWeek(row) ? { look: row.design ?? "list", weekend: row.events.every(event => kongDay(event.startsAt) >= kongAddDays(row.weekOf, 4)) } : {}), ...(kongListKind(row) === "weekend" ? { weekend: true } : kongListKind(row) === "open" ? { open: true } : {}), ...(row.networks.includes("tiktok") ? { webAddress: false, maxBytes: KONG_TIKTOK_MAX_BYTES } : {}), ...(clipPath ? { clipPath } : {}), ...(songPath ? { songPath, songStartSeconds: song!.startSeconds } : {}) };
      const first: KongRendered = row.clipId && !clipPath ? { heldReason: "Falta el video real que subiste." } : format === "still" && !songPath && !kongByHand({ networks: row.networks, withSong: false, sound: row.sound }) ? { heldReason: "La foto fija necesita la canción y su archivo ya no está." } : await deps.render(input); if ("path" in first) files.push(first.path);
      // Only in 1080p: making it in 4K takes more memory than this server has.
      result = "heldReason" in first ? first : await takeFiles(deps, row, [first], !!songPath || first.audio === "clip");
    } catch (error) { console.warn(`Redes KONG: file not made (${error instanceof Error ? error.name : "error"})`); result = { heldReason: "No se pudo hacer el archivo. Se vuelve a intentar.", machine: true }; broken = true; }
    finally { await rm(folder, { recursive: true, force: true }); for (const file of files) await rm(file, { force: true }).catch(() => undefined); }
    const kept = await deps.store.saveMedia(row.id, until, "media" in result ? { ...result, song: nameOf(row, result.withSong, result.media) } : result); if ("media" in result) { if (kept) made++; else for (const file of [result.media, result.media4k]) if (file) await deps.media.remove(file.url.split("/").at(-1)!); } await deps.store.endRender(row.id, until);
    // If it is the machine that fails, the next piece would fail too: the rest waits for the next visit.
  } while (!broken && Date.now() - started < RENDER_BUDGET_MS);
  return made;
}
/** Pieces that wait and can still be put right without touching what they say: TikTok's files made before they had to be small, and the photo of Facebook that repeats the text of its video. */
async function putRight(deps: KongDeps): Promise<number | undefined> {
  const now = deps.now(), rows = kongSameNights(await deps.store.between(now + KONG_NOTICE_MS + HOUR / 2, now + 15 * DAY), (await deps.store.reading()).agenda), usual = kongDefaults(await deps.store.decisions()).caption; let done = 0;
  for (const old of rows) {
    const heavy = old.networks.includes("tiktok") && !!old.media && (old.media.bytes ?? 0) > KONG_TIKTOK_MAX_BYTES, open = (row: KongRow) => row.state === "waiting_owner" || (["approved", "queued"].includes(row.state) && row.approvedBy === "standing" && row.byHand !== "scheduled"); if (!open(old) && old.state !== "needs_media") continue;
    const other = old.kind === "flyer_photo" && !old.touched && kongFromTemplate(old) && rows.some(row => row.lane.startsWith("v") && row.eventIds.join() === old.eventIds.join() && row.caption === old.caption) ? kongCaption(old.events, old.guestlistFor, kongOtherText(old, rows, usual)) : null; if (!(heavy && open(old)) && (!other || other.caption === old.caption)) continue;
    let file: string | null = null; const ok = await deps.store.locked(old.id, async item => { const { row } = item; if (row.revision !== old.revision || row.state !== old.state || (!open(row) && row.state !== "needs_media")) return false; await takeBack(deps, item); if (heavy) file = row.media!.url.split("/").at(-1)!;
      await item.set({ ...(other ?? {}), ...(heavy ? { media: null } : {}), state: heavy || !row.media ? "needs_media" : "waiting_owner", approvedHash: null, byHand: null, revision: row.revision + 1 }); return true; }).catch(error => { if (!(error instanceof KongSocialError)) throw error; return false; });
    if (ok) done++; if (file) await deps.store.releaseFile(file, one => deps.media.remove(one)).catch(() => undefined);
  }
  return done || undefined;
}
/** YouTube takes three a day in each channel, and the day is California's, as the hub counts it. Only what somebody else really put there: waiting for a yes is not there yet. */
const channelDay = (at: string) => new Date(at).toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
function othersOnChannel(deps: KongDeps): (row: Pick<KongRow, "slotAt">, network: KongNetwork) => number {
  const { accountId } = kongAccounts(deps.hub).youtube, days = accountId ? deps.hub.hub().list().filter(post => post.createdBy !== KONG_CREATED_BY && post.results.some(result => result.network === "youtube" && result.accountId === accountId && (result.status === "published" || result.unconfirmed || ["scheduled", "publishing"].includes(post.status)))).map(post => channelDay(post.publishAt)) : [];
  return (row, network) => network === "youtube" ? days.filter(day => day === channelDay(row.slotAt)).length : 0;
}
/** When the owner puts his own videos on the channel, the last ones of the team that day go only to Facebook: one fewer there, and not a failure. What he approved with a tap stays. */
async function makeRoom(deps: KongDeps): Promise<number | undefined> {
  const now = deps.now(), others = othersOnChannel(deps), rows = (await deps.store.between(now - DAY, now + 15 * DAY)).filter(row => row.networks.includes("youtube") && !kongVacant(row) && row.state !== "failed"); let done = 0;
  for (const day of new Set(rows.map(row => channelDay(row.slotAt)))) { const mine = rows.filter(row => channelDay(row.slotAt) === day), free = mine.filter(row => row.networks.includes("facebook") && kongRemakeable(row, now) && Date.parse(row.slotAt) > now + KONG_REMAKE_MS), over = Math.min(free.length, others(mine[0], "youtube") && others(mine[0], "youtube") + mine.length - KONG_DAILY_MAX); if (over <= 0) continue;
    for (const old of free.slice(-over)) { const ok = await deps.store.locked(old.id, async item => { const { row } = item; if (row.revision !== old.revision || !kongRemakeable(row, now)) return false; await takeBack(deps, item); await item.set({ networks: ["facebook"], youtubeTitle: null, ...(row.state === "needs_media" ? {} : { state: "waiting_owner" as const }), approvedHash: null, byHand: null, revision: row.revision + 1 }); return true; }).catch(error => { if (!(error instanceof KongSocialError)) throw error; return false; }); if (ok) done++; } }
  return done || undefined;
}
/** With "Publicar solo" on, what has to be told because the posts stopped, in plain words. Off, silence is what he asked for. */
export async function kongStoppedWhy(deps: KongDeps): Promise<string[]> {
  const auto = await deps.store.auto(), now = deps.now(), out: string[] = []; if (!auto.on) return out; const rows = await deps.store.between(now - 3 * DAY, now + 2 * DAY);
  if (now - Date.parse(auto.at!) > 3 * HOUR && !rows.some(row => row.state === "queued" && !row.byHand && Date.parse(row.slotAt) > now && Date.parse(row.slotAt) <= now + DAY)) out.push("No hay nada en cola para las próximas 24 horas.");
  const failing = rows.filter(row => row.state === "needs_media" && Date.parse(row.slotAt) > now && !!row.machineTries), tries = rows.filter(row => !row.media && Date.parse(row.slotAt) > now - DAY / 2).reduce((sum, row) => sum + (row.machineTries ?? 0), 0); if (failing.length && tries >= 3) out.push(`No se ${failing.length === 1 ? "puede hacer 1 archivo" : `pueden hacer ${failing.length} archivos`}: van ${tries} intentos. Falla el programa que los hace.`);
  const past = (await deps.store.handoffs(rows.map(row => row.id))).filter(item => ["published", "failed", "unconfirmed"].includes(item.state)).sort((a, b) => b.publishAt.localeCompare(a.publishAt) || a.hubId.localeCompare(b.hubId)).slice(0, 3); if (past.length === 3 && past.every(item => item.state !== "published")) out.push(`Las últimas 3 publicaciones no salieron. ${KONG_NETWORK_NAME[past[0].network]}: ${past[0].reason ?? "no se sabe el motivo"}.`);
  return out;
}
/** The files that nobody needs any more. If the queue cannot be read, nobody knows, and nothing is deleted. */
async function clean(deps: KongDeps): Promise<number> {
  await deps.hub.refresh(); const since = new Date(deps.now() - 8 * DAY).toISOString(), live = new Set(deps.hub.hub().list().filter(post => ["draft", "scheduled", "pending_approval", "publishing", "draft_sent", "partially_published"].includes(post.status) || (post.status === "failed" && post.createdBy !== KONG_CREATED_BY && post.publishAt > since)).flatMap(post => post.mediaUrls.map(url => url.split(/[?#]/)[0].split("/").at(-1)!)));
  return deps.store.dropFiles(id => live.has(id), id => deps.media.remove(id));
}
/** What nobody approved in time, and what was approved and could not go: each one says why. */
async function close(deps: KongDeps): Promise<number> {
  const now = deps.now(), accounts = kongAccounts(deps.hub); let closed = 0;
  for (const row of await deps.store.between(now - 9 * DAY, now)) {
    if (row.state === "queued" && row.byHand === "scheduled") { await deps.store.locked(row.id, async item => { if (item.row.byHand === "scheduled" && item.row.state === "queued") await item.set({ state: "published" }); }); continue; }
    const why = row.state === "waiting_owner" ? "Pasó su hora sin tu sí." : row.state === "needs_media" ? `Pasó su hora sin archivo.${row.heldReason ? ` ${row.heldReason}` : ""}` : row.state === "approved" && row.byHand === "pending" ? `Pasó su hora y nadie la marcó como programada en ${names(row.networks)}. Si la publicaste, pega su enlace; si no, no salió.`
      : row.state === "approved" && kongUntil(row) <= now ? `${row.approvedBy === "standing" ? "Iba a salir sola" : "Tenía tu sí"}, pero no salió. ${!hubOn(deps.env) ? "La publicación del Social Hub está apagada." : automatic(row).map(network => accounts[network].why).filter(Boolean).join(" ") || "No llegó a la cola a tiempo."}` : null;
    if (why) await deps.store.locked(row.id, async item => { if (item.row.state === row.state && item.row.revision === row.revision && item.row.byHand === row.byHand) { await item.set({ state: "held", byHand: null, approvedHash: null, heldReason: why }); closed++; } }); }
  return closed;
}
/** The first reading between 24 and 48 hours, and between 7 and 8 days. Without one in that time it is said like that: null. */
const WINDOWS = [["at24h", DAY, 2 * DAY], ["at7d", 7 * DAY, 8 * DAY]] as const;
/** What the network said, and nothing that it did not say. `seconds`: the length of the video, when it is known. */
const readingOf = (shot: SocialMetricSnapshot | undefined, seconds?: number): NonNullable<KongMetrics[KongNetwork]> => ({ views: shot?.views ?? shot?.impressions ?? null, likes: shot?.likes ?? null, comments: shot?.comments ?? null, shares: shot?.shares ?? null, ...(shot?.clicks !== undefined ? { clicks: shot.clicks } : {}), ...(shot?.watchSeconds !== undefined ? { watchSeconds: shot.watchSeconds, ...(seconds ? { watchPart: shot.watchSeconds / seconds } : {}) } : {}) });
const inWindow = (shots: readonly SocialMetricSnapshot[] | undefined, from: number, opens: number, closes: number) => shots?.find(row => { const age = Date.parse(row.capturedAt) - from; return age >= opens && age <= closes; });
async function measure(deps: KongDeps): Promise<number> {
  const now = deps.now(), all = await deps.store.between(now - 16 * DAY, now), rows = all.filter(row => ["published", "failed", "queued"].includes(row.state) && !row.byHand), hand = all.filter(row => row.state === "published" && row.byHand && row.posted), ids = [...rows, ...hand].map(row => row.id); let saved = 0;
  const known = await deps.store.results(ids), history = deps.hub.hub().metricsHistory(KONG_CREATED_BY, 17), seconds = new Map(rows.map(row => [row.id, row.media?.seconds]));
  for (const item of await deps.store.handoffs(rows.map(row => row.id))) { if (item.state !== "published" || !item.publishedAt) continue; const mine = history.find(row => row.hubPostId === item.hubId && row.network === item.network), from = Date.parse(mine?.publishedAt ?? item.publishedAt);
    for (const [name, opens, closes] of WINDOWS) { if (now < from + opens || known.get(item.itemId)?.[name]?.[item.network]) continue; const shot = inWindow(mine?.snapshots, from, opens, closes); if (!shot && now <= from + closes) continue;
      if (await deps.store.saveResult(item.itemId, item.network, name, readingOf(shot, seconds.get(item.itemId)), shot?.capturedAt ?? null)) saved++; } }
  // What he posted himself is asked for by its link. Where it cannot be read, it says so: null, and never a zero.
  const accounts = kongAccounts(deps.hub);
  for (const row of hand) { const network = row.networks[0] as "tiktok" | "instagram", { ref } = row.posted!, accountId = accounts[network].accountId; let from = Date.parse(row.posted!.at ?? row.slotAt);
    for (const [name, opens, closes] of WINDOWS) { if (now < from + opens || known.get(row.id)?.[name]?.[network]) continue; let shot: SocialMetricSnapshot | undefined;
      if (now <= from + closes) { if (!ref || !accountId || !await deps.store.claimHandRead(row.id)) continue; shot = await deps.hub.hub().readByHand(network, accountId, ref).catch(() => undefined); if (!shot) continue;
        // He may have posted it at another hour than the planned one: the network's own hour is the good one.
        if (shot.publishedAt && shot.publishedAt !== row.posted!.at) { await deps.store.handPostedAt(row.id, shot.publishedAt); from = Date.parse(shot.publishedAt); if (now < from + opens || now > from + closes) continue; } }
      if (await deps.store.saveResult(row.id, network, name, readingOf(shot, row.media?.seconds), shot?.capturedAt ?? null)) saved++; } }
  // The videos that he publishes himself from the Social Hub, on the accounts of KONG: they are real videos, and they teach too.
  const own = deps.hub.hub().metricsHistory("robert", 17);
  for (const post of deps.hub.hub().list().filter(item => item.createdBy === "robert" && item.mediaKind === "video" && Date.parse(item.publishAt) > now - 16 * DAY)) for (const result of post.results) { const network = KONG_SOCIAL_NETWORKS.find(name => name === result.network); if (!network || result.status !== "published" || accounts[network].accountId !== result.accountId) continue;
    const mine = own.find(row => row.hubPostId === post.id && row.network === network && row.accountId === result.accountId), at = mine?.publishedAt ?? result.publishedAt ?? post.publishAt, shot = inWindow(mine?.snapshots, Date.parse(at), DAY, 2 * DAY); await deps.store.saveOwn({ hubId: post.id, network, title: post.caption.split("\n")[0].slice(0, 150), publishedAt: at, metrics: shot ? readingOf(shot) : null }); }
  return saved;
}
/** How each kind of post is doing, from what really went out. */
export async function kongWorking(deps: KongDeps, now = deps.now()): Promise<KongWorking[]> {
  const from = now - KONG_STANDING_DAYS * DAY, rows = (await deps.store.between(from, now + 1)).filter(row => ["published", "failed", "queued"].includes(row.state)), results = await deps.store.results(rows.map(row => row.id)), decisions = (await deps.store.decisions()).filter(row => Date.parse(row.decidedAt) <= now), defaults = kongDefaults(decisions), samples: KongSample[] = [];
  const add = (row: KongRow, network: KongNetwork, at: number, clean = true) => { const { experiment: test } = row; samples.push({ network, format: kongFormatOf(row), at, reading: results.get(row.id)?.at24h?.[network], fair: clean && !row.news && (!test || test.variable === "format" || test.variant === defaults[test.variable]), ...(network === "instagram" && row.sound ? { sound: row.sound } : {}) }); }, byId = new Map(rows.map(row => [row.id, row]));
  for (const item of await deps.store.handoffs(rows.map(row => row.id))) if (item.state === "published" && item.publishedAt) add(byId.get(item.itemId)!, item.network, Date.parse(item.publishedAt), !item.reason);
  for (const row of rows) if (row.byHand === "scheduled" && row.state === "published") for (const network of row.networks) add(row, network, Date.parse(row.posted?.at ?? row.slotAt));
  for (const post of await deps.store.own(from, now + 1)) samples.push({ network: post.network, format: "club", at: post.at, reading: post.metrics });
  const sound = kongSoundStanding(samples, now); return kongStanding(samples, now, kongLeads(decisions).leads).map(row => row.network === "instagram" && sound.arms.some(arm => arm.posts) ? { ...row, sound } : row);
}
/** Which look of the agenda does best, from what really went out. */
export async function kongDesigns(deps: KongDeps, now = deps.now()): Promise<KongDesignStanding> {
  const rows = (await deps.store.between(now - KONG_DESIGN_DAYS * DAY, now + 1)).filter(row => isKongWeek(row) && ["published", "failed", "queued"].includes(row.state)), ids = rows.map(row => row.id), results = await deps.store.results(ids), sent = await deps.store.handoffs(ids);
  return kongDesignStanding(rows.flatMap(row => (row.byHand === "scheduled" && row.state === "published" ? row.networks.map(network => ({ network, at: Date.parse(row.posted?.at ?? row.slotAt), fair: true })) : sent.filter(item => item.itemId === row.id && item.state === "published" && item.publishedAt).map(item => ({ network: item.network, at: Date.parse(item.publishedAt!), fair: !item.reason }))).map(out => ({ ...out, id: row.id, design: row.design ?? "list", views: results.get(row.id)?.at24h?.[out.network]?.views }))), now);
}
async function learn(deps: KongDeps): Promise<string | null> {
  const decisions = await deps.store.decisions(), { leads, hints } = kongLeads(decisions), moved: string[] = [];
  for (const row of await kongWorking(deps)) if (row.lead !== (leads[row.network] ?? null) || (row.hint ?? null) !== (hints[row.network] ?? null)) { await deps.store.decide(decisions.length + moved.length, { variable: `format:${row.network}`, winner: row.lead ?? (row.hint ? `maybe:${row.hint}` : "none") }, { formats: row.formats }); moved.push(`format:${row.network}`); }
  if (moved.length) return moved.join(", ");
  // The texts and the hours are judged only among pieces of the same kind: what came before the last change does not count.
  const variable = kongTesting(decisions), since = decisions.filter(row => !/^format:(?:tiktok|instagram)$/.test(row.variable)).at(-1)?.decidedAt ?? null, rows = await deps.store.tested(variable, since), results = await deps.store.results(rows.map(row => row.id));
  const verdict = judgeKongTest(rows.map(row => ({ variant: row.experiment!.variant, at24h: results.get(row.id)?.at24h })), kongDefaults(decisions)[variable as "caption" | "time"]); if (!verdict) return null;
  await deps.store.decide(decisions.length, { variable, winner: verdict.winner }, { lift: verdict.lift, samples: verdict.samples }); return variable;
}
/** One visit. Every part on its own: one that fails does not stop the next, and nothing is done twice if two servers visit at once. */
export async function visitKongSocial(deps: KongDeps): Promise<Record<string, unknown>> {
  if (!kongSocialEnabled(deps.env)) return { redesKong: "disabled" }; const out: Record<string, unknown> = {}, failed: string[] = [];
  const part = async (name: string, work: () => Promise<unknown>) => { try { const value = await work(); if (value !== undefined) out[name] = value; } catch { failed.push(name); } };
  try { await deps.store.prepare(); } catch { return { redesKong: "failed", failed: ["storage"] }; }
  await part("hub", async () => { await deps.hub.ready(); await deps.hub.refresh(); });
  await part("agenda", async () => { const soon = await dueSoon(deps), opened = await guestlistOpened(deps); return opened ? readAgenda(deps, true, true) : readAgenda(deps, soon); });
  await part("recalled", async () => (await recall(deps)).back || undefined);
  await part("queued", async () => { let sent = 0, broken: unknown; const now = deps.now(); for (const row of await deps.store.between(now - 7 * HOUR, now + 15 * DAY)) if (["approved", "queued"].includes(row.state) && !row.byHand) try { sent += await handOffKongItem(deps, row.id); } catch (error) { broken = error; } if (broken) throw broken; return sent; });
  // What is due leaves now: making a video comes after, and can take minutes.
  if (deps.publish && hubOn(deps.env)) await part("published", async () => { await deps.publish!(); });
  await part("planned", () => plan(deps)); await part("announced", () => announce(deps)); await part("mixed", () => mixWeeks(deps)); await part("roomMade", () => makeRoom(deps)); await part("putRight", () => putRight(deps)); await part("files", () => makeFiles(deps)); await part("approvedAlone", () => approveAlone(deps));
  await part("seen", () => syncKongSocial(deps)); await part("closed", () => close(deps)); await part("measured", () => measure(deps)); await part("learned", () => learn(deps)); await part("dropped", () => clean(deps)); await part("visited", () => deps.store.visited());
  await part("told", async () => { if (deps.tell && (await deps.store.auto()).on) await deps.tell(await kongStoppedWhy(deps)); });
  return { redesKong: failed.length ? "partial" : "ran", ...out, ...(failed.length ? { failed } : {}) };
}

// ---- What the owner reads ----
const moment = new Intl.DateTimeFormat("es-US", { timeZone: "America/New_York", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" }), number = new Intl.NumberFormat("es-US");
/** What is lacking, in plain words and only what was really looked at. */
export async function kongMissing(deps: KongDeps, rows: readonly KongRow[]): Promise<string[]> {
  const { env } = deps, out: string[] = [], now = deps.now(), reading = await deps.store.reading(), accounts = kongAccounts(deps.hub);
  if ((env.SOCIAL_HUB_TOKEN_KEY ?? "").length < 16) out.push("Falta la clave que guarda las cuentas conectadas (SOCIAL_HUB_TOKEN_KEY, de 16 letras o más). Sin ella no se puede conectar ninguna red.");
  if (!publicUrl(env)) out.push("Falta la dirección pública de la oficina (SOCIAL_HUB_PUBLIC_URL): las redes bajan de ahí las fotos y los videos.");
  if (!hubOn(env)) out.push(`La publicación está apagada: falta ${list([...(env.SOCIAL_HUB_PUBLISHING_ENABLED === "true" ? [] : ["SOCIAL_HUB_PUBLISHING_ENABLED"]), ...(env.SOCIAL_HUB_SCHEDULER === "on" ? [] : ["SOCIAL_HUB_SCHEDULER"])])}. Lo que apruebes espera.`);
  for (const why of new Set((["facebook", "instagram", "youtube"] as const).map(network => accounts[network].why))) if (why) out.push(why);
  // A permission is proven by something that really came out. Until then it is said that it is not proven.
  const posts = deps.hub.hub().list({ brand: "kong" }), unproven = (["facebook", "instagram", "youtube"] as const).filter(network => accounts[network].accountId && !posts.some(post => post.results.some(row => row.network === network && row.accountId === accounts[network].accountId && row.status === "published")));
  if (unproven.length) out.push(`Sin comprobar todavía en ${names([...unproven])}: que el permiso alcance y que otra persona vea lo publicado. Se sabe con la primera pieza que apruebes.`);
  const hand = rows.filter(row => row.byHand === "pending" && Date.parse(row.slotAt) > now).length; out.push(`TikTok no se publica solo, porque no acepta apps hechas para subir a cuentas propias. En Instagram, la mitad sale sola y sin canción, y la otra mitad la programas tú con la canción del DJ. ${hand ? `Tienes ${hand} ${hand === 1 ? "pieza aprobada" : "piezas aprobadas"} por programar a mano.` : "Lo que apruebes ahí se programa a mano."}`);
  // Google ends the connection of an app that is still in "Testing" after seven days.
  const since = Date.parse(accounts.youtube.connectedAt ?? ""), ends = since + 7 * DAY; if (env.KONG_YOUTUBE_APP_PUBLISHED !== "true" && now >= ends - 2 * DAY) out.push(`La conexión de YouTube ${now < ends ? "vence" : "venció"} el ${moment.format(ends)}, porque la app de Google sigue en modo de prueba («Testing»). Pásala a producción o vuelve a conectar YouTube.`);
  if (!deps.render) out.push("Falta conectar la parte que hace las fotos y los videos: las piezas tienen texto y hora, pero no archivo.");
  const tools = deps.render && deps.lacks ? await deps.lacks().catch(() => []) : []; if (tools.length) out.push(`A este servidor le falta ${list(tools)}: sin eso no se pueden hacer los videos.`);
  const unnamed = [...new Set(rows.filter(row => Date.parse(row.slotAt) > now && !["rejected", "held"].includes(row.state) && row.state !== "needs_media" && kongByHand(row) && !row.song && row.media?.sound !== "own").map(row => row.events[0].artists[0]))];
  if (unnamed.length) out.push(`No sé qué canción buscar en la app para ${list(unnamed.slice(0, 8))}${unnamed.length > 8 ? " y otros" : ""}.`);
  if (!(await deps.store.clips()).length) out.push("No hay videos reales tuyos subidos y revisados por ti (Space, Factory Town, Floyd, Jolene). Mientras tanto se usan los flyers.");
  if (reading.error) out.push(`No pude leer la agenda de KONG${reading.okAt ? ` desde el ${moment.format(new Date(reading.okAt))}` : ""}. No se planean piezas nuevas hasta leerla.`);
  else if (!reading.okAt) out.push("Todavía no he leído la agenda de KONG."); else if (!rows.length && !reading.agenda.some(event => Date.parse(event.startsAt) > now && event.flyerUrl && event.artists.length)) out.push("KONG no tiene eventos próximos con flyer y artista: no hay de qué publicar.");
  return out;
}
export async function kongWeekView(deps: KongDeps, asked?: string): Promise<KongWeek> {
  const today = kongMonday(kongDay(deps.now())); if (!kongSocialEnabled(deps.env)) return { enabled: false, weekOf: asked ?? today, items: [], accounts: [], missing: [] };
  await deps.hub.ready(); await deps.hub.refresh().catch(() => undefined); const weekOf = asked ?? await deps.store.waitingWeek() ?? today, rows = (await deps.store.week(weekOf)).filter(row => !resting(row)), results = await deps.store.results(rows.map(row => row.id)), accounts = kongAccounts(deps.hub), auto = await deps.store.auto();
  const look = auto.on ? { now: deps.now(), agenda: (await deps.store.reading()).agenda, siblings: [], clips: new Set((await deps.store.clips()).map(clip => clip.id)), connected: (network: KongNetwork) => !!accounts[network].accountId } : null, waits = (row: KongRow) => look && row.state === "waiting_owner" ? kongStandingProblem(row, { ...look, siblings: rows }) : null;
  const around = (await deps.store.between(kongTime(weekOf, "00:00") - 8 * DAY, kongTime(weekOf, "00:00") + 8 * DAY)).filter(row => !resting(row)), guestlists = countKongGuestlists({ now: deps.now(), weekOf, agenda: (await deps.store.reading()).agenda, rows: around });
  return { enabled: true, weekOf, guestlists, auto: { on: auto.on, at: auto.at }, items: rows.map(row => { const why = waits(row); return { ...kongItem(row, results.get(row.id)), ...(why ? { waits: why } : {}) }; }), accounts: KONG_SOCIAL_NETWORKS.map((network): KongAccount => ({ network, label: NAMES[network].label, connected: !!accounts[network].accountId })), missing: await kongMissing(deps, rows), working: await kongWorking(deps), designs: await kongDesigns(deps), proposal: proposal(rows, deps.now()), ...(kongDay(deps.now()) < KONG_STARTS.instagram! ? { note: STARTS } : {}) };
}
const spoken = (value: number | null, word: string) => value === null ? `${word}: no se pudo comprobar` : `${number.format(value)} ${word}`;
export async function kongReport(deps: KongDeps, asked?: string): Promise<KongReport> {
  const now = deps.now(), day = isKongDay(asked) ? asked : kongDay(now), from = kongTime(day, "00:00"), to = kongTime(kongAddDays(day, 1), "00:00");
  if (from > now || !kongSocialEnabled(deps.env)) return { day, generatedAt: null, published: null, results: null, waiting: null, failures: null, scouts: { written: null, replies: null } };
  const scouts = await deps.store.scouts(from, to).catch(() => null);
  // If the queue cannot be read, nobody knows what came out: it is not "nothing".
  let checked = true; try { await syncKongSocial(deps); } catch { checked = false; }
  const rows = (await deps.store.between(from - 16 * DAY, to + 15 * DAY)).filter(row => !resting(row)), handoffs = await deps.store.handoffs(rows.map(row => row.id)), title = (row: KongRow) => row.caption.split("\n")[0], inDay = (at: string | null | undefined) => !!at && Date.parse(at) >= from && Date.parse(at) < to;
  const published = rows.flatMap(row => { const out = handoffs.filter(item => item.itemId === row.id && item.state === "published" && inDay(item.publishedAt)), url = out.find(item => item.url)?.url; if (row.byHand === "scheduled" && row.state === "published" && row.posted && inDay(row.posted.at ?? row.slotAt)) return [{ id: row.id, at: row.posted.at ?? row.slotAt, networks: row.networks, title: title(row), url: row.posted.url, ...(row.approvedBy === "standing" ? { alone: true } : {}) }];
    return out.length ? [{ id: row.id, at: out.map(item => item.publishedAt!).sort()[0], networks: out.map(item => item.network), title: title(row), ...(url ? { url } : {}), ...(row.approvedBy === "standing" ? { alone: true } : {}) }] : []; });
  const failures = rows.filter(row => inDay(row.slotAt) && Date.parse(row.slotAt) <= now && (row.state === "failed" || row.state === "held")).map(row => ({ title: `${title(row)} (${names(row.networks)})`, reason: row.heldReason ?? "No se sabe el motivo.", ...(row.approvedBy === "standing" ? { alone: true } : {}) }));
  const results = (await deps.store.resultsSaved(from, to)).map(row => `${KONG_NETWORK_NAME[row.network]}, ${row.reading === "at24h" ? "a las 24 horas" : "a los 7 días"}: ${spoken(row.metrics.views, "vistas")}, ${spoken(row.metrics.likes, "me gusta")}, ${spoken(row.metrics.comments, "comentarios")}. ${row.caption.split("\n")[0]}`);
  for (const network of ["instagram", "tiktok"] as const) { const hand = rows.filter(row => row.byHand === "scheduled" && !row.posted && row.networks.includes(network) && inDay(row.slotAt) && Date.parse(row.slotAt) <= now).length; if (hand) results.push(`${KONG_NETWORK_NAME[network]}: ${hand} ${hand === 1 ? "marcada" : "marcadas"} por ti como programadas a mano. Si salieron, no se pudo comprobar: pega su enlace.`); }
  // The old video brief already knew how to compare hooks and hours; now it gets the numbers of our own posts.
  const sent = new Map(handoffs.map(item => [`${item.itemId}-${item.network}`, item.publishedAt])), posts = measuredPosts((await deps.store.resultsSaved(to - 14 * DAY, to)).filter(row => row.reading === "at24h").map(row => ({ videoId: `${row.itemId}-${row.network}`, publishedAt: sent.get(`${row.itemId}-${row.network}`) ?? undefined, text: row.caption, ...row.metrics })), { now: Math.min(now, to) }), brief = buildKongVideoBrief({ posts, now: Math.min(now, to) });
  if (brief.totals.posts >= 5) { results.push(`Lo que más se vio en 14 días: «${brief.top[0].hook}», con ${number.format(brief.top[0].views)} vistas.`); if (brief.recommendations.hour !== null) results.push(`La hora que mejor va: las ${brief.recommendations.hour}:00 en Miami.`); }
  for (const decision of (await deps.store.decisions()).filter(item => inDay(item.decidedAt))) { const network = KONG_SOCIAL_NETWORKS.find(name => decision.variable === `format:${name}`);
    results.push(network ? decision.winner === "none" ? `En ${KONG_NETWORK_NAME[network]} ya no hay un formato que vaya claramente mejor.` : decision.winner.startsWith("maybe:") ? `En ${KONG_NETWORK_NAME[network]} por ahora parece que va mejor «${KONG_FORMAT_NAME[decision.winner.slice(6) as KongFormat]}». Falta comprobarlo.` : `En ${KONG_NETWORK_NAME[network]} empezó a ir mejor «${KONG_FORMAT_NAME[decision.winner as KongFormat]}».` : `Terminó la prueba de ${decision.variable === "time" ? "hora" : "texto"}: queda la versión ${decision.winner.toUpperCase()}.`); }
  if (day === kongDay(now)) { const count = countKongGuestlists({ now, weekOf: kongMonday(day), agenda: (await deps.store.reading()).agenda, rows }); results.push(`Guestlists abiertas esta semana: ${count.open}. Con post: ${count.posted}.`); if (count.warning) results.push(count.warning); }
  // The same that the screen says under "Qué está funcionando", as it was at the end of that day.
  for (const row of await kongWorking(deps, Math.min(now, to))) if (row.formats.length) results.push(`Formatos en ${KONG_NETWORK_NAME[row.network]}: ${row.formats.map(item => `${KONG_FORMAT_NAME[item.format]} (${item.posts})`).join(", ")}. ${row.text}${row.sound ? ` ${row.sound.text}` : ""}`);
  const designs = await kongDesigns(deps, Math.min(now, to)); if (designs.arms.some(arm => arm.posts)) results.push(`Diseños de la agenda: ${designs.arms.map(arm => `${KONG_WEEK_DESIGN[arm.design].name} (${arm.posts})`).join(", ")}. ${designs.text}`);
  return { day, generatedAt: new Date(now).toISOString(), published: checked ? published : null, results, waiting: new Set(rows.filter(row => row.state === "waiting_owner" && Date.parse(row.slotAt) > now).map(kongGroupKey)).size, failures: checked ? failures : null, scouts: { written: scouts?.written ?? null, replies: scouts?.replies ?? null } };
}
/** A real video goes in only after he looked at it himself: he must not appear in it. */
export async function addKongClip(deps: KongDeps, url: string, venue: string, general = false) {
  const id = /^(?:https:\/\/[^/]+)?\/social-hub-media\/([A-Za-z0-9_-]{24}\.(?:mp4|mov|webm))$/.exec(url)?.[1]; if (!id || !await deps.media.head(id)) throw new KongSocialError(400, "Primero sube el video en el Social Hub."); if (!general && kongClub(venue).rank >= 20) throw new KongSocialError(400, "No conozco ese local.");
  if (!await deps.store.addClip(venue.trim(), id, "usable", general)) throw new KongSocialError(409, "Ese video ya está guardado de la otra forma: súbelo otra vez.");
}
/** One that he uploads here waits until he has watched it. */
export async function uploadKongClip(deps: KongDeps, venue: string, type: string, filename: string, data: Buffer | AsyncIterable<Buffer>, /** Of no event. */ general = false) {
  if (!general && kongClub(venue).rank >= 20) throw new KongSocialError(400, "No conozco ese local."); if (!type.startsWith("video/")) throw new KongSocialError(400, "Eso no es un video.");
  const saved = await saveUpload(deps.media, data, type, filename); await deps.store.addClip(venue.trim(), saved.id, "pending", general);
}
/** His answer, and he can change it. With a no, every piece made with that video stops. Returns how many could not be stopped. */
export async function judgeKongClip(deps: KongDeps, id: string, use: boolean): Promise<number> {
  if (!await deps.store.judgeClip(id, use ? "usable" : "refused")) throw new KongSocialError(404, "Ese video no existe."); if (use) return 0; let late = 0;
  for (const row of await deps.store.between(deps.now() - 7 * HOUR, deps.now() + 15 * DAY)) if (row.clipId === id && OPEN.includes(row.state) && !await stopItem(deps, row, "Dijiste que ese video no se use.")) late++; return late;
}
/** The clubs that he can name, as KONG writes them, and the DJs of the pieces that are coming. */
export async function kongClubNames(deps: KongDeps): Promise<string[]> { const { agenda } = await deps.store.reading(), seen = new Map<string, string>([["#ClubSpace", "Club Space Miami"], ["#FactoryTown", "Factory Town"], ["#FloydMiami", "Floyd Miami"], ["#JoleneSoundRoom", "Jolene Sound Room"]]); for (const { venue } of agenda) { const club = kongClub(venue); if (club.rank < 20 && !seen.has(club.tag)) seen.set(club.tag, venue); } return [...seen.values()]; }
export async function kongComingDjs(deps: KongDeps): Promise<string[]> { const now = deps.now(); return [...new Set((await deps.store.between(now, now + 15 * DAY)).filter(row => row.kind !== "flyer_photo" && OPEN.includes(row.state)).map(row => row.events[0].artists[0]).filter(Boolean))]; }
const AUDIO: [string, (data: Buffer) => boolean][] = [["mp3", data => data.subarray(0, 3).toString("latin1") === "ID3" || (data[0] === 0xff && (data[1] & 0xe0) === 0xe0)], ["wav", data => data.subarray(0, 4).toString("latin1") === "RIFF" && data.subarray(8, 12).toString("latin1") === "WAVE"], ["m4a", data => data.subarray(4, 8).toString("latin1") === "ftyp"], ["flac", data => data.subarray(0, 4).toString("latin1") === "fLaC"], ["aiff", data => data.subarray(0, 4).toString("latin1") === "FORM"]];
/** A song comes only from a file that he hands over. Nothing is looked for or downloaded. */
export async function addKongSong(deps: KongDeps, dj: string, startSeconds: number, data: Buffer) {
  const kind = AUDIO.find(([, is]) => data.length > 16 && is(data)); if (!kind) throw new KongSocialError(400, "Ese archivo no es una canción (MP3, WAV, M4A, FLAC o AIFF)."); await deps.store.addSong({ dj, startSeconds, extension: kind[0], data });
}
/** The team's card in the factory's list. Blocked = something is lacking and nothing can come out. */
export async function kongTeamCard(deps: KongDeps) {
  const base = { id: "redes-kong", label: "Redes KONG", group: "redes" as const, state: "en_espera" as const, queued: 0, lastCompletedAt: null as string | null }; if (!kongSocialEnabled(deps.env)) return { ...base, detail: "Apagado. Se enciende con KONG_SOCIAL_ENABLED." };
  await deps.hub.ready(); await deps.hub.refresh(); const now = deps.now(), rows = (await deps.store.between(now - DAY, now + 15 * DAY)).filter(row => !resting(row)), ahead = rows.filter(row => Date.parse(row.slotAt) > now), reading = await deps.store.reading(), accounts = kongAccounts(deps.hub), count = (state: KongRow["state"]) => new Set(ahead.filter(row => row.state === state).map(kongGroupKey)).size;
  const connected = (["facebook", "instagram", "youtube"] as const).some(network => accounts[network].accountId), asleep = !reading.visitedAt || now - Date.parse(reading.visitedAt) > 2 * HOUR;
  const stop = asleep ? "Nadie lo ha despertado en las últimas dos horas." : reading.error ? "No puedo leer la agenda de KONG." : !deps.render ? "Falta conectar la parte que hace las fotos y los videos." : !connected ? "No hay ninguna red de KONG conectada en el Social Hub." : !hubOn(deps.env) ? "La publicación del Social Hub está apagada." : (await kongStoppedWhy(deps))[0] ?? null;
  return { ...base, queued: count("queued"), lastCompletedAt: reading.visitedAt, detail: `${count("waiting_owner")} esperan tu sí, ${count("queued")} en cola, ${count("needs_media")} sin archivo.`, ...(stop ? { state: "bloqueado" as const, blocked: { reason: stop, code: null, at: reading.visitedAt ?? new Date(now).toISOString() } } : {}) };
}

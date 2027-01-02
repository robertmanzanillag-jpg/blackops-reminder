// An invented KONG for the tests of "Redes KONG": real PostgreSQL, the real Social Hub queue, and everything outside made up.
// The rows have the shape of KONG's public answers of 1 January 2027. Nothing here reaches the network.
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { KONG_CREATED_BY, kongMayGo, type KongDeps } from "../../server/kong-social";
import type { KongRenderer } from "../../server/kong-social-render";
import { createKongStore } from "../../server/kong-social-store";
import { postgresMediaStore } from "../../server/social-hub/media";
import { hydrateSocialHub, kvFlushOrThrow, kvRefresh } from "../../server/social-hub/persist";
import { SocialPublishError, type SocialProvider } from "../../server/social-hub/providers";
import { isKongAccount } from "../../server/social-hub/kong-accounts";
import { persistentSocialHubStore, SocialHub } from "../../server/social-hub/scheduler";

export const HOUR = 3_600_000, DAY = 24 * HOUR, T0 = Date.parse("2027-01-04T14:00:00Z"); // Monday, nine in the morning in Miami
export type Row = Record<string, unknown>;
/** `night`: the day in Miami; it starts at eleven at night. */
export const kongRow = (title: string, venue: string, night: string, more: Row = {}): Row => { const id = createHash("sha256").update(`${title}${venue}${night}`).digest("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, "$1-$2-$3-$4-$5");
  return { id, title, venueName: venue, startDate: new Date(Date.parse(`${night}T00:00:00Z`) + 28 * HOUR).toISOString(), startDatePrecision: "instant", sourceLocalTime: "23:00", timeZone: "America/New_York", status: "upcoming", privacy: "public", isHiddenFromFeed: false, isSoldOut: false, guestlistEnabled: false, guestlistGenderTarget: "unisex", guestlistNotes: null, venueCity: "Miami", coverImage: `https://dice-media.imgix.net/attachments/${id}.jpg?rect=0%2C216%2C1080%2C648&v=1`, venueImage: "/uploads/venues/x.webp", minPrice: "30.00", ...more }; };
export const ladies = { guestlistEnabled: true, guestlistGenderTarget: "female", guestlistNotes: "Guestlist until 1:00 AM. Women 18+; ID required." }, everyone = { guestlistEnabled: true };
export const WEEK: Row[] = [
  ...["2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09", "2027-01-10"].flatMap((night, i) => [kongRow(`Lina Prueba ${"ABCDEF"[i]} + Otto Ejemplo`, "Club Space Miami", night, ladies), kongRow(`Nora Falsa ${"ABCDEF"[i]}`, "Floyd Miami", night, everyone), kongRow(`Teo Inventado ${"ABCDEF"[i]}`, "Jolene Sound Room Miami", night), kongRow(`DJ Muestra ${"ABCDEF"[i]}`, "DAER Nightclub", night, ladies)]),
  kongRow("Ivo Simulado", "LIV Nightclub", "2027-01-09", ladies), kongRow("Saturday, January 9th", "DAER Dayclub", "2027-01-09", ladies), kongRow("Mynt Saturdays", "Mynt Lounge", "2027-01-09"),
];
export const DJS = [..."ABCDEF"].flatMap(x => [`Lina Prueba ${x}`, `Nora Falsa ${x}`, `Teo Inventado ${x}`, `DJ Muestra ${x}`]).concat("Ivo Simulado");
/** KONG's two doors, forty at a time. `status` other than 200 = it is being repaired. */
export function fakeKong(state: { rows: Row[]; status: number; asked: string[] }): typeof fetch {
  return (async (input: unknown) => { const url = new URL(String(input)); state.asked.push(url.pathname + url.search); if (state.status !== 200) return Response.json({ error: "database-maintenance" }, { status: state.status });
    if (url.pathname === "/api/home/deals") return Response.json(state.rows.filter(row => row.guestlistEnabled)); const offset = Number(url.searchParams.get("offset") ?? 0); return Response.json(state.rows.slice(offset, offset + 40)); }) as typeof fetch;
}
export const fakeRender: KongRenderer = async input => { const folder = await mkdtemp(path.join(os.tmpdir(), "kong-piece-")), photo = input.kind === "flyer_photo", data = Buffer.from(JSON.stringify({ ...input, songPath: !!input.songPath, clipPath: !!input.clipPath }).padEnd(4000, ".")), file = path.join(folder, photo ? "piece.jpg" : "piece.mp4"); await writeFile(file, data); return { path: file, sha256: createHash("sha256").update(data).digest("hex"), width: 1080, height: photo ? 1350 : 1920, ...(photo ? {} : { seconds: 12 }) }; };
export const ACCOUNTS = [{ network: "facebook", accountId: "901", label: "Kong" }, { network: "instagram", accountId: "902", label: "@kong.app" }, { network: "youtube", accountId: "UCkong", label: "KONG (@kongnightlife)" }, { network: "tiktok", accountId: "tt-open-id", label: "@kongnightlife" }, { network: "facebook", accountId: "777", label: "Black Room" }, { network: "youtube", accountId: "UCbr", label: "Black Room (@blackroom_us)" }];
/** Each test has its own accounts: YouTube takes three a day per channel. */
export const kongAccountsOf = (owner: string) => ACCOUNTS.map(row => ({ ...row, accountId: /^(?:777|UCbr)$/.test(row.accountId) ? row.accountId : `${row.accountId}-${owner}` }));
export type Answer = "ok" | "lost" | "refused" | "die";
/** `log`: what really went out, one line each. */
export async function kongWorld(options: { url: string; owner: string; log: string; now?: number; rows?: Row[]; answer?: (network: string) => Answer; env?: Record<string, string | undefined>; render?: KongRenderer | null; songs?: boolean }) {
  process.env.DATABASE_URL = options.url; delete process.env.SOCIAL_HUB_STORAGE; await hydrateSocialHub(); let now = options.now ?? T0; const kong = { rows: options.rows ?? WEEK, status: 200, asked: [] as string[] }, accounts = { rows: kongAccountsOf(options.owner).map(row => ({ ...row, connectedAt: new Date(T0).toISOString() })), problem: null as string | null };
  const complaints = new Map<string, string>();
  const provider = (network: "facebook" | "instagram" | "youtube" | "tiktok"): SocialProvider => ({ network, async publish(post) { appendFileSync(options.log, `${network} ${post.id} ${post.publishAt}\n`); const answer = options.answer?.(network) ?? "ok"; if (answer === "die") process.kill(process.pid, "SIGKILL"); if (answer === "lost") throw new SocialPublishError(network, "sin respuesta", false, true); if (answer === "refused") throw new SocialPublishError(network, "permiso insuficiente", false); return { externalId: `${network}-${post.id}`, url: `https://example.com/${network}/${post.id}` }; }, async metrics() { return { views: 100, likes: 5, comments: 1, shares: 0, ...(complaints.has(network) ? { musicNotice: complaints.get(network) } : {}) }; } });
  const hub = new SocialHub({ store: persistentSocialHubStore(), credentials: { get: async (network, accountId) => ({ network, accountId, accessToken: "t" }) }, providers: { facebook: provider("facebook"), instagram: provider("instagram"), youtube: provider("youtube"), tiktok: provider("tiktok") }, publishingEnabled: true, now: () => new Date(now), autoApproveBrands: ["kong", "memes"], isKong: (network, accountId) => isKongAccount(network, accountId, accounts.rows), guard: async post => post.createdBy === KONG_CREATED_BY ? kongMayGo(deps, post.id) : null, fetchImpl: (async () => { throw new Error("no network in tests"); }) as typeof fetch });
  const pool = new Pool({ connectionString: options.url, max: 4 }), store = createKongStore(pool as never, options.owner, () => now), env: Record<string, string | undefined> = { KONG_SOCIAL_ENABLED: "true", SOCIAL_HUB_PUBLISHING_ENABLED: "true", SOCIAL_HUB_SCHEDULER: "on", SOCIAL_HUB_PUBLIC_URL: "https://office.example.com", SOCIAL_HUB_TOKEN_KEY: "k".repeat(32), ...options.env };
  const deps: KongDeps = { owner: options.owner, env, store, now: () => now, request: fakeKong(kong), media: postgresMediaStore(), render: options.render === undefined ? fakeRender : options.render, hub: { ready: async () => undefined, refresh: () => kvRefresh("state"), flush: kvFlushOrThrow, hub: () => hub, accounts: () => accounts } };
  if (options.songs !== false) for (const dj of DJS) await store.addSong({ dj, startSeconds: 30, extension: "mp3", data: Buffer.from(`ID3 song of ${dj}`) });
  return { deps, store, hub, pool, kong, accounts, env, now: () => now, complain: (network: string, text?: string) => { if (text) complaints.set(network, text); else complaints.delete(network); }, at: (value: number) => { now = value; }, advance: (ms: number) => { now += ms; }, close: () => pool.end() };
}
export type KongTestWorld = Awaited<ReturnType<typeof kongWorld>>;

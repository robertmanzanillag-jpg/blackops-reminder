// The tables of "Redes KONG" and everything that writes them. Created on first use and only when the team is switched on.
import { createHash, randomUUID } from "node:crypto";
import type { KongEvent, KongMedia, KongMetrics, KongNetwork, KongSocialItem, KongSongName } from "@shared/kong-social";
import type { KongClip, KongDecision, KongDraft, KongRow, KongSong } from "./kong-social-plan";
import { kongByHand, kongHash, kongPlain } from "./kong-social-plan";

export type KongClient = { query(sql: string, values?: unknown[]): Promise<{ rows: any[]; rowCount?: number | null }>; release(error?: unknown): void };
export type KongPool = { connect(): Promise<KongClient> };
export type KongHandoffState = "sending" | "queued" | "published" | "failed" | "unconfirmed" | "cancelled";
/** One piece in one network: it has one number in the Social Hub's queue, made from the piece itself, so it cannot have two. */
export type KongHandoff = { itemId: string; revision: number; network: KongNetwork; accountId: string; hubId: string; publishAt: string; state: KongHandoffState; url: string | null; reason: string | null; publishedAt: string | null };
/** pending = uploaded, and nobody has watched it yet. */
export type KongClipState = "pending" | "usable" | "refused";
export type KongWindow = "at24h" | "at7d";
export type KongReading = { okAt: string | null; triedAt: string | null; error: string | null; agenda: KongEvent[] };
export class KongSocialError extends Error { constructor(readonly status: 400 | 404 | 409, message: string, readonly problems?: string[]) { super(message); } }

export const kongSocialSchemaSql = `
CREATE TABLE IF NOT EXISTS kong_social_items (id uuid PRIMARY KEY, owner_user_id text NOT NULL, week_of text NOT NULL, day text NOT NULL, lane text NOT NULL, slot_at timestamptz NOT NULL, networks jsonb NOT NULL, kind text NOT NULL, event_ids jsonb NOT NULL, events jsonb NOT NULL, venue text NOT NULL, guestlist_for text, caption text NOT NULL, hashtags jsonb NOT NULL, youtube_title text, media jsonb, media4k jsonb, with_song boolean NOT NULL DEFAULT false, song jsonb, look integer NOT NULL, experiment jsonb, clip_id uuid,
  state text NOT NULL CHECK (state IN ('draft','needs_media','waiting_owner','approved','queued','published','failed','held','rejected')), held_reason text, by_hand text CHECK (by_hand IN ('pending','scheduled')), by_hand_at timestamptz, revision integer NOT NULL DEFAULT 1, approved_hash text, approved_at timestamptz, render_until timestamptz, render_tries integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS kong_social_items_slot ON kong_social_items (owner_user_id, day, lane) WHERE state <> 'rejected' AND NOT (state = 'held' AND by_hand IS NULL);
CREATE INDEX IF NOT EXISTS kong_social_items_time ON kong_social_items (owner_user_id, slot_at);
CREATE TABLE IF NOT EXISTS kong_social_handoffs (item_id uuid NOT NULL REFERENCES kong_social_items(id) ON DELETE CASCADE, revision integer NOT NULL, network text NOT NULL, account_id text NOT NULL, hub_id uuid NOT NULL UNIQUE, publish_at timestamptz NOT NULL, state text NOT NULL CHECK (state IN ('sending','queued','published','failed','unconfirmed','cancelled')), url text, reason text, published_at timestamptz, created_at timestamptz NOT NULL, PRIMARY KEY (item_id, revision, network));
CREATE TABLE IF NOT EXISTS kong_social_results (item_id uuid NOT NULL REFERENCES kong_social_items(id) ON DELETE CASCADE, network text NOT NULL, reading text NOT NULL CHECK (reading IN ('at24h','at7d')), metrics jsonb NOT NULL, captured_at timestamptz, saved_at timestamptz NOT NULL, PRIMARY KEY (item_id, network, reading));
CREATE TABLE IF NOT EXISTS kong_social_decisions (id uuid PRIMARY KEY, owner_user_id text NOT NULL, number integer NOT NULL, variable text NOT NULL, winner text NOT NULL, evidence jsonb NOT NULL, decided_at timestamptz NOT NULL, UNIQUE (owner_user_id, number));
CREATE TABLE IF NOT EXISTS kong_social_readings (owner_user_id text PRIMARY KEY, ok_at timestamptz, tried_at timestamptz, error text, agenda jsonb NOT NULL DEFAULT '[]', visited_at timestamptz);
CREATE TABLE IF NOT EXISTS kong_social_clips (id uuid PRIMARY KEY, owner_user_id text NOT NULL, venue text NOT NULL, media_id text NOT NULL, state text NOT NULL DEFAULT 'usable' CHECK (state IN ('pending','usable','refused')), created_at timestamptz NOT NULL, UNIQUE (owner_user_id, media_id));
CREATE TABLE IF NOT EXISTS kong_social_songs (id uuid PRIMARY KEY, owner_user_id text NOT NULL, dj text NOT NULL, start_seconds numeric(7,2) NOT NULL, extension text NOT NULL, data bytea NOT NULL, created_at timestamptz NOT NULL, UNIQUE (owner_user_id, dj));
CREATE TABLE IF NOT EXISTS kong_social_song_names (owner_user_id text NOT NULL, dj_key text NOT NULL, dj text NOT NULL, title text NOT NULL, search_text text NOT NULL, PRIMARY KEY (owner_user_id, dj_key));`;

const iso = (value: unknown) => value === null || value === undefined ? null : new Date(value as string).toISOString();
/** Who is posted by hand, and when he said it was done. */
const handOf = (networks: KongNetwork[], withSong: boolean, at: unknown): Pick<KongSocialItem, "instagram" | "tiktok"> => !kongByHand({ networks, withSong }) ? {} : networks.includes("tiktok") ? { tiktok: { media: null, scheduledAt: iso(at) } } : { instagram: { scheduledAt: iso(at) } };
const rowOf = (r: any): KongRow => ({ id: r.id, weekOf: r.week_of, day: r.day, lane: r.lane, slotAt: iso(r.slot_at)!, networks: r.networks, kind: r.kind, eventIds: r.event_ids, events: r.events, venue: r.venue, guestlistFor: r.guestlist_for, caption: r.caption, hashtags: r.hashtags, media: r.media, state: r.state, ...(r.held_reason ? { heldReason: r.held_reason } : {}), ...(r.approved_hash ? { approvedHash: r.approved_hash } : {}), ...(r.experiment ? { experiment: r.experiment } : {}), youtubeTitle: r.youtube_title, media4k: r.media4k, ...handOf(r.networks, r.with_song, r.by_hand_at), withSong: r.with_song, song: r.song, look: r.look, clipId: r.clip_id, byHand: r.by_hand, revision: r.revision });
const handoffOf = (r: any): KongHandoff => ({ itemId: r.item_id, revision: r.revision, network: r.network, accountId: r.account_id, hubId: r.hub_id, publishAt: iso(r.publish_at)!, state: r.state, url: r.url, reason: r.reason, publishedAt: iso(r.published_at) });
/** Always the same number for the same piece, version and network. */
export const kongHubId = (itemId: string, revision: number, network: KongNetwork) => { const h = createHash("sha256").update(`redes-kong:${itemId}:${revision}:${network}`).digest("hex"); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Inside a locked piece: what may be changed of it, and its handoffs. */
export type KongLocked = { row: KongRow; handoffs: KongHandoff[]; siblings: KongRow[]; set(change: Partial<Pick<KongRow, "state" | "caption" | "hashtags" | "youtubeTitle" | "networks" | "slotAt" | "day" | "weekOf" | "lane" | "byHand" | "revision" | "media">> & { heldReason?: string | null; approvedHash?: string | null }): Promise<void>; handOff(network: KongNetwork, accountId: string): Promise<void>; mark(network: KongNetwork, state: KongHandoffState, more?: { url?: string | null; reason?: string | null; publishedAt?: string | null }): Promise<void> };

export type KongStore = ReturnType<typeof createKongStore>;
export function createKongStore(pool: KongPool, owner: string, now: () => number = Date.now) {
  let ready: Promise<void> | null = null;
  const tx = async <T>(work: (c: KongClient) => Promise<T>): Promise<T> => {
    const c = await pool.connect(); let broken: unknown;
    try { await c.query("BEGIN"); await c.query("SET LOCAL lock_timeout = '20s'"); const value = await work(c); await c.query("COMMIT"); return value; }
    catch (error) { await c.query("ROLLBACK").catch(e => { broken = e; }); throw error; } finally { c.release(broken); }
  };
  const prepare = () => ready ??= tx(async c => { await c.query("SELECT pg_advisory_xact_lock(734522, 1)"); await c.query(kongSocialSchemaSql); }).catch(error => { ready = null; throw error; });
  const run = async <T>(work: (c: KongClient) => Promise<T>) => { await prepare(); return tx(work); };
  const at = () => new Date(now()), json = (value: unknown) => value === null || value === undefined ? null : JSON.stringify(value);
  const between = async (c: KongClient, from: number, to: number) => (await c.query("SELECT * FROM kong_social_items WHERE owner_user_id = $1 AND slot_at >= $2 AND slot_at < $3 ORDER BY slot_at, lane, id", [owner, new Date(from), new Date(to)])).rows.map(rowOf);
  const handoffs = async (c: KongClient, ids: string[]) => ids.length ? (await c.query("SELECT h.* FROM kong_social_handoffs h JOIN kong_social_items i ON i.id = h.item_id AND i.revision = h.revision WHERE h.item_id = ANY($1::uuid[])", [ids])).rows.map(handoffOf) : [];
  return {
    prepare,
    reading: () => run(async c => { const r = (await c.query("SELECT * FROM kong_social_readings WHERE owner_user_id = $1", [owner])).rows[0]; return { okAt: iso(r?.ok_at), triedAt: iso(r?.tried_at), error: r?.error ?? null, agenda: r?.agenda ?? [], visitedAt: iso(r?.visited_at) } as KongReading & { visitedAt: string | null }; }),
    /** One copy of the server reads KONG at a time: again after three hours, or after fifteen minutes if it failed. */
    claimReading: () => run(async c => { await c.query("INSERT INTO kong_social_readings(owner_user_id) VALUES ($1) ON CONFLICT DO NOTHING", [owner]); return !!(await c.query("UPDATE kong_social_readings SET tried_at = $2 WHERE owner_user_id = $1 AND (tried_at IS NULL OR tried_at <= $3) AND (ok_at IS NULL OR error IS NOT NULL OR ok_at <= $4) RETURNING 1", [owner, at(), new Date(now() - 15 * 60_000), new Date(now() - 3 * 3_600_000)])).rows.length; }),
    saveReading: (result: { agenda: KongEvent[] } | { error: string }) => run(async c => { if ("error" in result) await c.query("UPDATE kong_social_readings SET error = $2 WHERE owner_user_id = $1", [owner, result.error]); else await c.query("UPDATE kong_social_readings SET error = NULL, ok_at = $2, agenda = $3 WHERE owner_user_id = $1", [owner, at(), json(result.agenda)]); }),
    visited: () => run(async c => { await c.query("INSERT INTO kong_social_readings(owner_user_id, visited_at) VALUES ($1, $2) ON CONFLICT (owner_user_id) DO UPDATE SET visited_at = EXCLUDED.visited_at", [owner, at()]); }),
    between: (from: number, to: number) => run(c => between(c, from, to)),
    week: (weekOf: string) => run(async c => (await c.query("SELECT * FROM kong_social_items WHERE owner_user_id = $1 AND week_of = $2 ORDER BY slot_at, lane, id", [owner, weekOf])).rows.map(rowOf)),
    /** The first week with something waiting for him. */
    waitingWeek: () => run(async c => (await c.query("SELECT week_of FROM kong_social_items WHERE owner_user_id = $1 AND state = 'waiting_owner' AND slot_at > $2 ORDER BY slot_at LIMIT 1", [owner, at()])).rows[0]?.week_of as string | undefined),
    handoffs: (ids: string[]) => run(c => handoffs(c, ids)),
    /** Two copies that plan at once do it one after the other, and the second one finds the slots full. */
    plan: (from: number, to: number, make: (rows: KongRow[]) => KongDraft[]) => run(async c => {
      await c.query("SELECT pg_advisory_xact_lock(734522, hashtext($1))", [owner]); const drafts = make(await between(c, from, to));
      for (const d of drafts) await c.query("INSERT INTO kong_social_items (id, owner_user_id, week_of, day, lane, slot_at, networks, kind, event_ids, events, venue, guestlist_for, caption, hashtags, youtube_title, look, experiment, clip_id, state, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,'needs_media',$19,$19)", [randomUUID(), owner, d.weekOf, d.day, d.lane, d.slotAt, json(d.networks), d.kind, json(d.eventIds), json(d.events), d.venue, d.guestlistFor, d.caption, json(d.hashtags), d.youtubeTitle, d.look, json(d.experiment), d.clipId, at()]);
      return drafts.length;
    }),
    /** Everything that changes a piece goes through here, one at a time: what the work sees cannot change until it ends. */
    locked: <T>(id: string, work: (item: KongLocked, c: KongClient) => Promise<T>) => run(async c => {
      if (!UUID.test(id)) throw new KongSocialError(404, "Esa pieza no existe."); await c.query("SELECT pg_advisory_xact_lock_shared(734522, hashtext($1))", [owner]);
      const found = (await c.query("SELECT * FROM kong_social_items WHERE id = $1 AND owner_user_id = $2 FOR UPDATE", [id, owner])).rows[0]; if (!found) throw new KongSocialError(404, "Esa pieza no existe.");
      const row = rowOf(found), day = Date.parse(row.slotAt);
      const item: KongLocked = { row, handoffs: await handoffs(c, [id]), siblings: (await between(c, day - 15 * 86_400_000, day + 15 * 86_400_000)).filter(other => other.id !== id),
        async set(change) { const next = { ...row, ...change, heldReason: change.heldReason === null ? undefined : change.heldReason ?? row.heldReason, approvedHash: change.approvedHash === null ? undefined : change.approvedHash ?? row.approvedHash };
          await c.query("UPDATE kong_social_items SET state=$2, caption=$3, hashtags=$4, networks=$5, slot_at=$6, day=$7, week_of=$8, lane=$9, by_hand=$10, by_hand_at=CASE WHEN $10::text IS DISTINCT FROM 'scheduled' THEN NULL WHEN by_hand = 'scheduled' THEN by_hand_at ELSE $15 END, youtube_title=$16, revision=$11, media=$12, held_reason=$13, approved_hash=$14, approved_at=CASE WHEN $14::text IS NULL THEN NULL WHEN approved_hash IS DISTINCT FROM $14 THEN $15 ELSE approved_at END, updated_at=$15 WHERE id=$1", [id, next.state, next.caption, json(next.hashtags), json(next.networks), next.slotAt, next.day, next.weekOf, next.lane, next.byHand, next.revision, json(next.media), next.heldReason ?? null, next.approvedHash ?? null, at(), next.youtubeTitle]); const done = (row.tiktok ?? row.instagram)?.scheduledAt; Object.assign(row, next, handOf(next.networks, next.withSong, next.byHand === "scheduled" ? done ?? at() : null)); },
        async handOff(network, accountId) { const hubId = kongHubId(id, row.revision, network); await c.query("INSERT INTO kong_social_handoffs(item_id, revision, network, account_id, hub_id, publish_at, state, created_at) VALUES ($1,$2,$3,$4,$5,$6,'sending',$7) ON CONFLICT DO NOTHING", [id, row.revision, network, accountId, hubId, row.slotAt, at()]); },
        async mark(network, state, more = {}) { await c.query("UPDATE kong_social_handoffs SET state=$4, url=COALESCE($5,url), reason=$6, published_at=COALESCE($7,published_at) WHERE item_id=$1 AND revision=$2 AND network=$3", [id, row.revision, network, state, more.url ?? null, more.reason ?? null, more.publishedAt ?? null]); } };
      return work(item, c);
    }),
    /** The next piece without a file. Whoever takes it has ten minutes; a copy that dies frees it. */
    claimRender: () => run(async c => { const r = (await c.query("UPDATE kong_social_items SET render_until = $2, render_tries = render_tries + 1 WHERE id = (SELECT id FROM kong_social_items WHERE owner_user_id = $1 AND state = 'needs_media' AND slot_at > $3 AND render_tries < 4 AND (render_until IS NULL OR render_until <= $3) ORDER BY slot_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *", [owner, new Date(now() + 10 * 60_000), at()])).rows[0]; return r ? { row: rowOf(r), until: r.render_until as Date } : null; }),
    /** False: it is no longer that piece, or somebody else has it now. */
    saveMedia: (id: string, until: Date, result: { media: KongMedia; media4k?: KongMedia; withSong: boolean; song: KongSongName | null } | { heldReason: string }) => run(async c => !!("media" in result
      ? await c.query("UPDATE kong_social_items SET media = $3, media4k = $5, with_song = $6, song = $7, state = 'waiting_owner', held_reason = NULL, render_until = NULL, updated_at = $4 WHERE id = $1 AND render_until = $2 AND state = 'needs_media' RETURNING 1", [id, until, json(result.media), at(), json(result.media4k), result.withSong, json(result.song)])
      : await c.query("UPDATE kong_social_items SET held_reason = $3, render_until = NULL, updated_at = $4 WHERE id = $1 AND render_until = $2 AND state = 'needs_media' RETURNING 1", [id, until, result.heldReason.slice(0, 300), at()])).rows.length),
    /** The first reading of each window stays. */
    saveResult: (itemId: string, network: KongNetwork, reading: KongWindow, metrics: NonNullable<KongMetrics[KongNetwork]>, capturedAt: string | null) => run(async c => !!(await c.query("INSERT INTO kong_social_results(item_id, network, reading, metrics, captured_at, saved_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING 1", [itemId, network, reading, json(metrics), capturedAt, at()])).rows.length),
    results: (ids: string[]) => run(async c => { const out = new Map<string, NonNullable<KongSocialItem["results"]>>(); if (ids.length) for (const r of (await c.query("SELECT * FROM kong_social_results WHERE item_id = ANY($1::uuid[])", [ids])).rows) { const row = out.get(r.item_id) ?? {}; (row[r.reading as KongWindow] ??= {})[r.network as KongNetwork] = r.metrics; out.set(r.item_id, row); } return out; }),
    /** Readings saved in a stretch of time. */
    resultsSaved: (from: number, to: number) => run(async c => (await c.query("SELECT r.*, i.caption, i.venue FROM kong_social_results r JOIN kong_social_items i ON i.id = r.item_id WHERE i.owner_user_id = $1 AND r.saved_at >= $2 AND r.saved_at < $3 ORDER BY r.saved_at", [owner, new Date(from), new Date(to)])).rows.map(r => ({ itemId: r.item_id as string, network: r.network as KongNetwork, reading: r.reading as KongWindow, metrics: r.metrics as NonNullable<KongMetrics[KongNetwork]>, capturedAt: iso(r.captured_at), caption: r.caption as string, venue: r.venue as string }))),
    decisions: () => run(async c => (await c.query("SELECT * FROM kong_social_decisions WHERE owner_user_id = $1 ORDER BY number", [owner])).rows.map(r => ({ variable: r.variable, winner: r.winner, decidedAt: iso(r.decided_at)! }) as KongDecision)),
    decide: (number: number, decision: Omit<KongDecision, "decidedAt">, evidence: unknown) => run(async c => { await c.query("INSERT INTO kong_social_decisions(id, owner_user_id, number, variable, winner, evidence, decided_at) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING", [randomUUID(), owner, number, decision.variable, decision.winner, json(evidence), at()]); }),
    tested: (variable: string, since: string | null) => run(async c => (await c.query("SELECT * FROM kong_social_items WHERE owner_user_id = $1 AND experiment->>'variable' = $2 AND created_at > $3 AND state IN ('published','failed')", [owner, variable, since ?? new Date(0)])).rows.map(rowOf)),
    /** Only the ones that he watched and said yes to. */
    clips: () => run(async c => (await c.query("SELECT * FROM kong_social_clips WHERE owner_user_id = $1 AND state = 'usable' ORDER BY created_at, id", [owner])).rows.map(r => ({ id: r.id, venue: r.venue, mediaId: r.media_id, createdAt: iso(r.created_at)! }) as KongClip)),
    everyClip: () => run(async c => (await c.query("SELECT * FROM kong_social_clips WHERE owner_user_id = $1 ORDER BY state = 'pending' DESC, created_at DESC, id", [owner])).rows.map(r => ({ id: r.id, venue: r.venue, mediaId: r.media_id, createdAt: iso(r.created_at)!, state: r.state }) as KongClip & { state: KongClipState })),
    addClip: (venue: string, mediaId: string, state: KongClipState = "usable") => run(async c => { await c.query("INSERT INTO kong_social_clips(id, owner_user_id, venue, media_id, state, created_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (owner_user_id, media_id) DO UPDATE SET venue = EXCLUDED.venue, state = EXCLUDED.state", [randomUUID(), owner, venue, mediaId, state, at()]); }),
    judgeClip: (id: string, state: KongClipState) => run(async c => UUID.test(id) && !!(await c.query("UPDATE kong_social_clips SET state = $3 WHERE owner_user_id = $1 AND id = $2 RETURNING 1", [owner, id, state])).rows.length),
    /** The files of the songs stay here: nobody can download them from the web. */
    songs: () => run(async c => (await c.query("SELECT id, dj, start_seconds FROM kong_social_songs WHERE owner_user_id = $1 ORDER BY dj", [owner])).rows.map(r => ({ id: r.id, dj: r.dj, startSeconds: Number(r.start_seconds) }) as KongSong)),
    songFile: (id: string) => run(async c => { const r = (await c.query("SELECT extension, data FROM kong_social_songs WHERE owner_user_id = $1 AND id = $2", [owner, id])).rows[0]; return r ? { extension: r.extension as string, data: r.data as Buffer } : null; }),
    /** What to look for inside the apps: only names, from his own list. */
    songNames: () => run(async c => (await c.query("SELECT dj, title, search_text FROM kong_social_song_names WHERE owner_user_id = $1 ORDER BY dj", [owner])).rows.map(r => ({ dj: r.dj, title: r.title, searchText: r.search_text }) as KongSongName)),
    /** A name learned later goes to the pieces that he has not approved yet. */
    nameSong: (id: string, song: KongSongName | null) => run(c => c.query("UPDATE kong_social_items SET song = $2 WHERE id = $1 AND state = 'waiting_owner'", [id, json(song)])),
    saveSongNames: (names: KongSongName[]) => run(async c => { for (const name of names) await c.query("INSERT INTO kong_social_song_names(owner_user_id, dj_key, dj, title, search_text) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (owner_user_id, dj_key) DO UPDATE SET dj = EXCLUDED.dj, title = EXCLUDED.title, search_text = EXCLUDED.search_text", [owner, kongPlain(name.dj), name.dj, name.title, name.searchText]); }),
    addSong: (song: { dj: string; startSeconds: number; extension: string; data: Buffer }) => run(async c => { await c.query("INSERT INTO kong_social_songs(id, owner_user_id, dj, start_seconds, extension, data, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (owner_user_id, dj) DO UPDATE SET start_seconds = EXCLUDED.start_seconds, extension = EXCLUDED.extension, data = EXCLUDED.data", [randomUUID(), owner, song.dj, song.startSeconds, song.extension, song.data, at()]); }),
    /** What "Scouts KONG" wrote and what came back, if that team's tables are in this database. Null = they are not. */
    scouts: (from: number, to: number) => run(async c => {
      if (!(await c.query("SELECT to_regclass('scout_events') IS NOT NULL AND to_regclass('scout_leads') IS NOT NULL AS there")).rows[0].there) return null;
      const counted = (to_state: string) => `count(DISTINCT l.id) FILTER (WHERE e.to_state = '${to_state}' AND e.actor <> 'deshacer' AND NOT EXISTS (SELECT 1 FROM scout_events u WHERE u.lead_id = l.id AND u.actor = 'deshacer' AND u.from_state = '${to_state}' AND u.seq > e.seq))::int`;
      const r = (await c.query(`SELECT ${counted("enviado")} AS written, ${counted("respondio")} AS replies FROM scout_events e JOIN scout_leads l ON l.id = e.lead_id WHERE l.owner_user_id = $1 AND e.at >= $2 AND e.at < $3`, [owner, new Date(from), new Date(to)])).rows[0]; return { written: r.written as number, replies: r.replies as number };
    }),
  };
}
export const kongItem = (row: KongRow, results?: KongSocialItem["results"]): KongSocialItem => ({ id: row.id, weekOf: row.weekOf, slotAt: row.slotAt, networks: row.networks, kind: row.kind, eventIds: row.eventIds, venue: row.venue, guestlistFor: row.guestlistFor, caption: row.caption, hashtags: row.hashtags, youtubeTitle: row.youtubeTitle, media: row.media, media4k: row.media4k ?? null, ...(kongByHand(row) ? { song: row.song ?? null } : {}), ...(row.instagram ? { instagram: row.instagram } : {}), ...(row.tiktok ? { tiktok: row.tiktok } : {}), state: row.state, ...(row.heldReason ? { heldReason: row.heldReason } : {}), hash: kongHash(row), ...(row.approvedHash ? { approvedHash: row.approvedHash } : {}), ...(row.experiment ? { experiment: row.experiment } : {}), ...(results ? { results } : {}) });

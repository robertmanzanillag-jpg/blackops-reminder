// The tables of "Scouts KONG" and everything that writes them. Every row belongs to one owner and every query says which.
// Created on first use, like the Social Hub's (server/social-hub/persist.ts), and only when the scouts are switched on.
import type { ScoutWordRule } from "@shared/scouts-kong-words";
import { randomBytes, randomUUID } from "node:crypto";
import { canonicalScoutUrl, isReddit, redactScoutText, tidyScoutText, sameScoutAsk, scoutMoveAllowed, scoutSha, scoutThreadKey, SCOUT_KEEP_DAYS, SCOUT_YOUTUBE_DAYS, type ScoutKind, type ScoutRules, type ScoutSourceResult, type ScoutState, type ScoutTraits } from "@shared/scouts-kong";

export type ScoutClient = { query(sql: string, values?: unknown[]): Promise<{ rows: any[]; rowCount?: number | null }>; release(): void };
export type ScoutPool = { connect(): Promise<ScoutClient> };
export const SCOUT_DAY_MS = 86_400_000;
const UNDO_MS = SCOUT_DAY_MS, /** Of the rules of writing (server/scouts-kong.ts). */ DRAFT_RULES = 2;
/** Calls of the model in a day for one text that he keeps asking for, the rewrites too. */
export const ASKED_TRIES = 6;

export const scoutsSchemaSql = `
CREATE TABLE IF NOT EXISTS scout_leads (id uuid PRIMARY KEY, owner_user_id text NOT NULL, source text NOT NULL, canonical_url text, group_name text, rules_state text NOT NULL CHECK (rules_state IN ('allowed','forbidden','unknown')), rules_note text, language text, ask_summary text NOT NULL, trip_when text, party_size integer, fit_score integer NOT NULL CHECK (fit_score BETWEEN 0 AND 100),
  state text NOT NULL CHECK (state IN ('encontrado','aprobado','enviado','respondio','entro_kong','descartado')), discard_reason text, tracking_code text NOT NULL, found_at timestamptz NOT NULL, state_changed_at timestamptz NOT NULL, expires_at timestamptz, UNIQUE (owner_user_id, canonical_url), UNIQUE (owner_user_id, tracking_code));
CREATE INDEX IF NOT EXISTS scout_leads_list ON scout_leads (owner_user_id, state, fit_score DESC, found_at DESC);
CREATE TABLE IF NOT EXISTS scout_drafts (id uuid PRIMARY KEY, lead_id uuid NOT NULL REFERENCES scout_leads(id) ON DELETE CASCADE, text text NOT NULL, version integer NOT NULL, created_at timestamptz NOT NULL, edited_by_owner boolean NOT NULL DEFAULT false, UNIQUE (lead_id, version));
CREATE TABLE IF NOT EXISTS scout_events (id uuid PRIMARY KEY, lead_id uuid NOT NULL REFERENCES scout_leads(id) ON DELETE CASCADE, from_state text, to_state text NOT NULL, actor text NOT NULL, at timestamptz NOT NULL, seq bigserial);
CREATE INDEX IF NOT EXISTS scout_events_lead ON scout_events (lead_id, seq);
CREATE TABLE IF NOT EXISTS scout_runs (id uuid PRIMARY KEY, owner_user_id text NOT NULL, day_miami date NOT NULL, started_at timestamptz NOT NULL, finished_at timestamptz, state text NOT NULL, sources_json jsonb NOT NULL DEFAULT '[]', cost_usd numeric(12,6) NOT NULL DEFAULT 0, report_json jsonb NOT NULL DEFAULT '{}', report_sent_at timestamptz, UNIQUE (owner_user_id, day_miami));
CREATE TABLE IF NOT EXISTS scout_learning (id uuid PRIMARY KEY, owner_user_id text NOT NULL, dimension text NOT NULL, value text NOT NULL, "window" text NOT NULL, counts_json jsonb NOT NULL, score numeric(8,5), updated_at timestamptz NOT NULL, UNIQUE (owner_user_id, dimension, value, "window"));
CREATE TABLE IF NOT EXISTS scout_source_proposals (id uuid PRIMARY KEY, owner_user_id text NOT NULL, domain text NOT NULL, why text NOT NULL, terms_summary text NOT NULL, robots_state text NOT NULL, state text NOT NULL CHECK (state IN ('pending','approved','rejected')), created_at timestamptz NOT NULL, decided_at timestamptz, UNIQUE (owner_user_id, domain));
CREATE TABLE IF NOT EXISTS scout_settings (owner_user_id text PRIMARY KEY, salt text NOT NULL, facts_json jsonb NOT NULL DEFAULT '[]', stopped boolean NOT NULL DEFAULT false);
ALTER TABLE scout_settings ADD COLUMN IF NOT EXISTS words_json jsonb NOT NULL DEFAULT '[]';
ALTER TABLE scout_leads ADD COLUMN IF NOT EXISTS draft_held text;
/* when the website was last seen with the scouts on: the office's machine works only while it is recent */
ALTER TABLE scout_settings ADD COLUMN IF NOT EXISTS web_seen_at timestamptz;
ALTER TABLE scout_leads ADD COLUMN IF NOT EXISTS draft_asked boolean NOT NULL DEFAULT false;
/* the rules of writing that a draft of the machine followed: when they change, the ones he has not touched are written once more */
ALTER TABLE scout_drafts ADD COLUMN IF NOT EXISTS rules integer NOT NULL DEFAULT 1;
CREATE TABLE IF NOT EXISTS scout_traits (lead_id uuid NOT NULL REFERENCES scout_leads(id) ON DELETE CASCADE, dimension text NOT NULL, value text NOT NULL, PRIMARY KEY (lead_id, dimension));
CREATE TABLE IF NOT EXISTS scout_partners (lead_id uuid PRIMARY KEY REFERENCES scout_leads(id) ON DELETE CASCADE, name text NOT NULL, website text NOT NULL, contact_url text, email text, checked text NOT NULL CHECK (checked IN ('viva','sin_comprobar','no_abre')), checked_at timestamptz);
/* when its site was looked at for a public address to write to */
ALTER TABLE scout_partners ADD COLUMN IF NOT EXISTS contact_seen_at timestamptz;
CREATE TABLE IF NOT EXISTS scout_seen (owner_user_id text NOT NULL, kind text NOT NULL CHECK (kind IN ('link','thread','person','baja')), hash text NOT NULL, at timestamptz NOT NULL, PRIMARY KEY (owner_user_id, kind, hash));
CREATE TABLE IF NOT EXISTS scout_spend (key text PRIMARY KEY, owner_user_id text NOT NULL, day_miami date NOT NULL, purpose text NOT NULL, maximum_micro_usd bigint NOT NULL, actual_micro_usd bigint, state text NOT NULL CHECK (state IN ('held','settled')), created_at timestamptz NOT NULL);
CREATE INDEX IF NOT EXISTS scout_spend_day ON scout_spend (owner_user_id, day_miami);
CREATE TABLE IF NOT EXISTS scout_sends (id uuid PRIMARY KEY, owner_user_id text NOT NULL, lead_id uuid NOT NULL REFERENCES scout_leads(id) ON DELETE CASCADE, mode text NOT NULL, site text NOT NULL, group_key text NOT NULL, text_sha text NOT NULL, draft_version integer NOT NULL, idempotency_key text NOT NULL, state text NOT NULL CHECK (state IN ('queued','sending','sent','unconfirmed','opened','refused','failed','expired','cancelled')), created_at timestamptz NOT NULL, /* not before: the seconds he has to undo */ release_at timestamptz, started_at timestamptz, ended_at timestamptz, reason text, seq bigserial);
/* of a mail: the address that he had in front when he tapped */
ALTER TABLE scout_sends ADD COLUMN IF NOT EXISTS address text;
CREATE TABLE IF NOT EXISTS scout_groups (owner_user_id text NOT NULL, key text NOT NULL, name text NOT NULL, rules_state text NOT NULL CHECK (rules_state IN ('allowed','forbidden','unknown')), excluded boolean NOT NULL DEFAULT false, member boolean NOT NULL DEFAULT false, note text NOT NULL DEFAULT '', checked_at timestamptz NOT NULL, PRIMARY KEY (owner_user_id, key));
CREATE UNIQUE INDEX IF NOT EXISTS scout_sends_once ON scout_sends (lead_id) WHERE state IN ('queued','sending','sent','unconfirmed','opened');
CREATE INDEX IF NOT EXISTS scout_sends_site ON scout_sends (owner_user_id, site, created_at);`;

const named = (rule: RegExp) => [...scoutsSchemaSql.matchAll(rule)].map(match => match.slice(1));
const SCHEMA_RELATIONS = named(/(?:TABLE|INDEX) IF NOT EXISTS (\w+)/g).map(row => row[0]), SCHEMA_COLUMNS = named(/ALTER TABLE (\w+) ADD COLUMN IF NOT EXISTS (\w+)/g);
/** Is there already everything that the schema above could add? Only looks. */
const complete = async (c: ScoutClient): Promise<boolean> => (await c.query("SELECT NOT EXISTS (SELECT 1 FROM unnest($1::text[]) AS r(name) WHERE to_regclass(r.name) IS NULL) AND NOT EXISTS (SELECT 1 FROM unnest($2::text[], $3::text[]) AS k(name, col) WHERE NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass(k.name) AND a.attname = k.col AND NOT a.attisdropped)) AS ok", [SCHEMA_RELATIONS, SCHEMA_COLUMNS.map(row => row[0]), SCHEMA_COLUMNS.map(row => row[1])])).rows[0].ok === true;

export class ScoutError extends Error { constructor(readonly code: string, message: string, readonly status = 409) { super(message); } }
export type ScoutGroup = { /** Its address, or its name when it has none. */ key: string; name: string; rules_state: ScoutRules; /** Takes no business pages, or is for women only: never proposed. */ excluded: boolean; member: boolean; note: string; checked_at: string };
const EXCLUDED = "Ese grupo no acepta páginas de negocio o es solo para mujeres. No se escribe ahí.";
export const scoutGroupName = (name: string) => `nombre:${name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim()}`;
/** The group that an address belongs to. */
export function scoutGroupKey(raw: string): string | null { const url = canonicalScoutUrl(raw); if (!url) return null; const { hostname, pathname } = new URL(url), id = hostname === "facebook.com" ? /^\/groups\/([^/]+)/.exec(pathname)?.[1] : isReddit(hostname) ? /^\/r\/([^/]+)/i.exec(pathname)?.[1] : undefined; return id ? `${hostname}/${id.toLowerCase()}` : null; }
/** Reads the table of rules that is kept outside the public repository: group, address, member, promotion. What is not clearly allowed is not allowed. */
export function parseScoutGroups(table: string): Array<Omit<ScoutGroup, "checked_at">> {
  return table.split("\n").filter(line => /^\s*\|/.test(line) && !/^\s*\|[\s:|-]+$/.test(line)).map(line => line.split("|").slice(1, -1).map(cell => cell.trim())).filter(cells => cells.length >= 4 && /\/groups\//.test(cells[1])).map(([name, address, member, rules]) => {
    const key = scoutGroupKey(address.startsWith("/") ? `https://facebook.com${address}` : address); if (!key) throw new ScoutError("GRUPO_INVALIDO", `No entiendo la dirección de «${name}».`, 400); const text = `${member} ${rules}`.toLowerCase(), excluded = /no entrar|solo (?:para )?mujeres|no acepta\w* p[aá]ginas/.test(text);
    return { key, name: name.slice(0, 120), excluded, member: /^s[ií]\b/i.test(member), rules_state: excluded || /prohibid|pagada|publicidad solo|sin permiso|no (?:se )?permit/.test(text) ? "forbidden" as const : /permitid/.test(rules.toLowerCase()) ? "allowed" as const : "unknown" as const, note: [rules, /falta/i.test(member) ? member.replace(/^s[ií];\s*/i, "") : ""].filter(Boolean).join(". ").slice(0, 300) }; });
}
export type ScoutPartner = { name: string; website: string; contact_url?: string | null; email?: string | null; checked: "viva" | "sin_comprobar" | "no_abre" };
export type NewScoutLead = { kind: ScoutKind; source: string; url: string | null; group_name: string | null; rules_state: ScoutRules; rules_note: string | null; language: string | null; ask_summary: string; trip_when: string | null; party_size: number | null; fit_score: number; person: string | null; traits: ScoutTraits; partner?: ScoutPartner };
export type ScoutLeadRow = { id: string; owner_user_id: string; kind: ScoutKind; source: string; canonical_url: string | null; group_name: string | null; rules_state: ScoutRules; rules_note: string | null; language: string | null; ask_summary: string; trip_when: string | null; party_size: number | null; fit_score: number; state: ScoutState; discard_reason: string | null; tracking_code: string; found_at: string; state_changed_at: string;
  draft: { text: string; version: number; edited_by_owner: boolean } | null; joined_by: "enlace" | "manual" | null; undo_to: ScoutState | null; partner: (ScoutPartner & { checked_at: string | null; /** Its site was already looked at for an address. */ contact_seen: boolean }) | null; last_send: { id: string; mode: string; result: ScoutSendState; at: string; release_at: string | null; ended_at: string | null; reason: string | null } | null; opted_out: boolean; /** Why what was written for it was not kept. */ draft_held: string | null; /** He asked for a text and the office has not written it yet. */ draft_asked: boolean; /** Why it is back at the top: it did not go out, or nobody knows. */ attention: string | null };
/** queued = tapped and not out yet: it is never told as sent. */
export type ScoutSendState = "queued" | "sending" | "sent" | "unconfirmed" | "opened" | "refused" | "failed" | "expired" | "cancelled";
/** An answer that does not come. Somebody posting by hand takes longer than a server. */
const LOST_MS = { cola: 30 * 60_000, other: 3 * 60_000 };
export type ScoutBudgetNote = { allowed: number; spent: number; why: string; /** A fixed code, when it could not be read. */ code?: string | null };
/** What a round remembers of itself (report_json): its plan, where it goes, its money and, at the end, its report. */
export type ScoutProgress = { plan: string[]; next: number; tries: number; units: Record<string, { ok: number; found: number; blocked: string | null; failed: string | null }>; dropped: Record<string, number>; budget: ScoutBudgetNote | null; notes: string[]; /** The last time that the office's machine worked on this day, and why it could not. */ office?: { at: string; code: string | null; /** Visits of this day. */ visits?: number };
  report?: { text: string; from: string; to: string; counts: { found: number; people: number; partners: number; sent: number; replied: number; joined: number; joined_by_hand: number } }; delivery?: { state: "begun" | "sent" | "refused" | "unknown"; at: string; claim: string; tries: number } };
export type ScoutRunRow = { id: string; day: string; started_at: string; finished_at: string | null; state: string; sources: ScoutSourceResult[]; progress: ScoutProgress; cost_usd: number; report_sent_at: string | null };
const emptyProgress = (plan: string[]): ScoutProgress => ({ plan, next: 0, tries: 0, units: {}, dropped: {}, budget: null, notes: [] });
const iso = (value: unknown) => value instanceof Date ? value.toISOString() : value === null || value === undefined ? null : new Date(String(value)).toISOString();
const CODE = "23456789abcdefghjkmnpqrstuvwxyz";
const newCode = () => [...randomBytes(7)].map(byte => CODE[byte % CODE.length]).join("");
const LEAD = `SELECT l.*, d.text AS d_text, d.version AS d_version, d.edited_by_owner AS d_edited, e.from_state AS e_from, e.to_state AS e_to, e.actor AS e_actor, e.at AS e_at, j.actor AS j_actor, p.name AS p_name, p.website AS p_website, p.contact_url AS p_contact, p.email AS p_email, p.checked AS p_checked, p.checked_at AS p_at, p.contact_seen_at AS p_seen, s.id AS s_id, s.mode AS s_mode, s.state AS s_state, s.created_at AS s_at, s.release_at AS s_release, s.started_at AS s_started, s.reason AS s_reason, s.ended_at AS s_ended,
  EXISTS (SELECT 1 FROM scout_events o WHERE o.lead_id = l.id AND o.actor = 'baja') AS opted_out
  FROM scout_leads l LEFT JOIN LATERAL (SELECT * FROM scout_drafts WHERE lead_id = l.id ORDER BY version DESC LIMIT 1) d ON true LEFT JOIN LATERAL (SELECT * FROM scout_events WHERE lead_id = l.id ORDER BY seq DESC LIMIT 1) e ON true
  LEFT JOIN LATERAL (SELECT actor FROM scout_events WHERE lead_id = l.id AND to_state = 'entro_kong' ORDER BY seq DESC LIMIT 1) j ON true LEFT JOIN scout_partners p ON p.lead_id = l.id LEFT JOIN LATERAL (SELECT * FROM scout_sends WHERE lead_id = l.id ORDER BY seq DESC LIMIT 1) s ON true`;
function leadOf(row: any, now: number): ScoutLeadRow {
  const undo = row.e_actor === "dueno" && row.e_from && now - new Date(row.e_at).getTime() < UNDO_MS && !(row.e_to === "enviado" && row.s_state === "sent") && !["sending", "unconfirmed"].includes(row.s_state) ? row.e_from as ScoutState : null;
  // A process that died while sending leaves no answer: nobody knows, so it is told like that.
  const lost = row.s_state === "sending" && now - new Date(row.s_started ?? row.s_at).getTime() > (row.s_mode === "cola" ? LOST_MS.cola : LOST_MS.other), result = (lost ? "unconfirmed" : row.s_state) as ScoutSendState | null;
  const attention = result === "unconfirmed" && row.state === "aprobado" ? "No sé si salió. Míralo antes de repetirlo." : row.state === "encontrado" && ["refused", "failed", "expired"].includes(result ?? "") ? row.s_reason ?? "No salió." : null;
  return { id: row.id, owner_user_id: row.owner_user_id, kind: row.p_name ? "aliado" : "persona", source: row.source, canonical_url: row.canonical_url, group_name: row.group_name, rules_state: row.rules_state, rules_note: row.rules_note, language: row.language, ask_summary: row.p_name ? tidyScoutText(row.ask_summary) : row.ask_summary, trip_when: row.trip_when, party_size: row.party_size, fit_score: row.fit_score, state: row.state, discard_reason: row.discard_reason, tracking_code: row.tracking_code,
    found_at: iso(row.found_at)!, state_changed_at: iso(row.state_changed_at)!, draft: row.d_text === null ? null : { text: row.d_text, version: row.d_version, edited_by_owner: row.d_edited }, joined_by: row.state === "entro_kong" ? row.j_actor === "enlace" ? "enlace" : "manual" : null, undo_to: undo, opted_out: row.opted_out, draft_held: row.draft_held ?? null, draft_asked: row.draft_asked === true,
    partner: row.p_name ? { name: row.p_name, website: row.p_website, contact_url: row.p_contact, email: row.p_email, checked: row.p_checked, checked_at: iso(row.p_at), contact_seen: !!row.p_seen || !!row.p_email } : null, last_send: row.s_id ? { id: row.s_id, mode: row.s_mode, result: result!, at: iso(row.s_at)!, release_at: iso(row.s_release), ended_at: iso(row.s_ended), reason: row.s_reason } : null, attention };
}
const runOf = (row: any): ScoutRunRow => ({ id: row.id, day: row.day, started_at: iso(row.started_at)!, finished_at: iso(row.finished_at), state: row.state, sources: row.sources_json, progress: { ...emptyProgress([]), ...row.report_json }, cost_usd: Number(row.cost_usd), report_sent_at: iso(row.report_sent_at) });
const RUN = "SELECT *, to_char(day_miami, 'YYYY-MM-DD') AS day FROM scout_runs";

export type ScoutStore = ReturnType<typeof createScoutStore>;
export function createScoutStore(pool: ScoutPool) {
  let ready: Promise<void> | null = null;
  const tx = async <T>(work: (client: ScoutClient) => Promise<T>): Promise<T> => {
    const client = await pool.connect();
    try { await client.query("BEGIN"); await client.query("SET LOCAL lock_timeout = '8s'"); const value = await work(client); await client.query("COMMIT"); return value; }
    catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; } finally { client.release(); }
  };
  // One at a time: two servers that start together would both try to create the same table.
  // With everything in its place nothing is altered: that would lock the tables against the other machine at each start.
  const build = () => tx(async c => { await c.query("SELECT pg_advisory_xact_lock(734521, 1)"); if (!await complete(c)) await c.query(scoutsSchemaSql); });
  const prepare = () => ready ??= (async () => { if (!await tx(complete)) await build().catch(error => { if (error?.code !== "40P01") throw error; return build(); }); })().catch(error => { ready = null; throw error; });
  const run = async <T>(work: (client: ScoutClient) => Promise<T>) => { await prepare(); return tx(work); };
  /** The owner's own row. Locked, it puts in order whatever counts before it writes (money, brakes). */
  const settings = async (c: ScoutClient, owner: string, lock = false) => {
    await c.query("INSERT INTO scout_settings(owner_user_id, salt) VALUES ($1, $2) ON CONFLICT DO NOTHING", [owner, randomBytes(16).toString("hex")]);
    return (await c.query(`SELECT * FROM scout_settings WHERE owner_user_id = $1${lock ? " FOR UPDATE" : ""}`, [owner])).rows[0] as { salt: string; facts_json: string[]; words_json: ScoutWordRule[]; stopped: boolean };
  };
  const one = async (c: ScoutClient, owner: string, id: string, now: number, lock = false) => {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ScoutError("NO_EXISTE", "Ese lead no existe.", 404);
    if (lock) await c.query("SELECT id FROM scout_leads WHERE id = $1 AND owner_user_id = $2 FOR UPDATE", [id, owner]);
    const row = (await c.query(`${LEAD} WHERE l.owner_user_id = $1 AND l.id = $2`, [owner, id])).rows[0];
    if (!row) throw new ScoutError("NO_EXISTE", "Ese lead no existe.", 404); return leadOf(row, now);
  };
  const event = (c: ScoutClient, lead: string, from: string | null, to: string, actor: string, now: number) => c.query("INSERT INTO scout_events(id, lead_id, from_state, to_state, actor, at) VALUES ($1,$2,$3,$4,$5,$6)", [randomUUID(), lead, from, to, actor, new Date(now)]);
  const move = async (c: ScoutClient, lead: ScoutLeadRow, to: ScoutState, actor: string, now: number, reason: string | null = null) => {
    // Only what never went further than "encontrado" or "descartado" has an end date.
    const days = lead.source === "youtube" ? SCOUT_YOUTUBE_DAYS : SCOUT_KEEP_DAYS, ends = to === "encontrado" || to === "descartado" ? new Date(Date.parse(lead.found_at) + days * SCOUT_DAY_MS) : null;
    await c.query("UPDATE scout_leads SET state = $3, discard_reason = $4, state_changed_at = $5, expires_at = $6 WHERE id = $1 AND owner_user_id = $2", [lead.id, lead.owner_user_id, to, to === "descartado" ? reason : null, new Date(now), ends]);
    await event(c, lead.id, lead.state, to, actor, now);
  };
  /** What was waiting does not go out any more. What is already going out cannot be held back. */
  const unqueue = async (c: ScoutClient, lead: ScoutLeadRow, now: number) => { if (lead.last_send?.result === "sending") throw new ScoutError("EN_CURSO", "Ya está saliendo: no se puede parar."); await c.query("UPDATE scout_sends SET state = 'cancelled', ended_at = $2 WHERE lead_id = $1 AND state = 'queued'", [lead.id, new Date(now)]); };
  const mark = (salt: string, value: string) => scoutSha(`${salt}:${value.trim().toLowerCase()}`);
  /** What is written down of the group of a lead: by its address, or by its name when there is no address. */
  const groupOf = async (c: ScoutClient, owner: string, url: string | null, name: string | null) => { const keys = [url && scoutGroupKey(url), name && scoutGroupName(name)].filter((item): item is string => !!item); return keys.length ? (await c.query("SELECT * FROM scout_groups WHERE owner_user_id = $1 AND (key = ANY($2) OR (name <> '' AND $3::text IS NOT NULL AND lower(name) = lower($3))) ORDER BY excluded DESC, rules_state = 'forbidden' DESC LIMIT 1", [owner, keys, name])).rows[0] as ScoutGroup | undefined : undefined; };
  /** Same link, same conversation through another link, same person, same question. Only marks are kept of what was seen. */
  const add = async (c: ScoutClient, owner: string, lead: NewScoutLead, now: number): Promise<{ id: string | null; existing: string | null; why: string | null }> => {
    const own = await settings(c, owner, true), url = lead.url ? canonicalScoutUrl(lead.url) : null;
    if (lead.url && !url) return { id: null, existing: null, why: "enlace" };
    const group = lead.partner ? undefined : await groupOf(c, owner, url, lead.group_name); if (group?.excluded) return { id: null, existing: null, why: "grupo" };
    if (group && (lead.rules_state === "unknown" || group.rules_state === "forbidden")) lead = { ...lead, rules_state: group.rules_state, rules_note: group.note || lead.rules_note };
    const keys: Array<[string, string]> = [["link", mark(own.salt, url ?? `texto:${lead.ask_summary}`)], ["thread", mark(own.salt, url ? scoutThreadKey(url) : `texto:${lead.ask_summary}`)], ...(lead.person ? [["person", mark(own.salt, lead.person)] as [string, string]] : [])];
    const seen = (await c.query("SELECT kind FROM scout_seen WHERE owner_user_id = $1 AND (kind, hash) IN (SELECT * FROM unnest($2::text[], $3::text[]))", [owner, keys.map(key => key[0]), keys.map(key => key[1])])).rows;
    if (seen.length) { const old = url ? (await c.query("SELECT id FROM scout_leads WHERE owner_user_id = $1 AND canonical_url = $2", [owner, url])).rows[0] : null; return { id: null, existing: old?.id ?? null, why: seen.some(row => row.kind === "person") ? "persona" : "repetido" }; }
    if (!lead.partner) for (const row of (await c.query("SELECT l.id, l.ask_summary FROM scout_leads l LEFT JOIN scout_partners p ON p.lead_id = l.id WHERE l.owner_user_id = $1 AND p.lead_id IS NULL AND l.found_at > $2 ORDER BY l.found_at DESC LIMIT 2000", [owner, new Date(now - 30 * SCOUT_DAY_MS)])).rows) if (sameScoutAsk(row.ask_summary, lead.ask_summary)) return { id: null, existing: row.id, why: "repetido" };
    const id = randomUUID(), days = lead.source === "youtube" ? SCOUT_YOUTUBE_DAYS : SCOUT_KEEP_DAYS;
    await c.query("INSERT INTO scout_leads(id, owner_user_id, source, canonical_url, group_name, rules_state, rules_note, language, ask_summary, trip_when, party_size, fit_score, state, tracking_code, found_at, state_changed_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'encontrado',$13,$14,$14,$15)",
      [id, owner, lead.source, url, lead.group_name && redactScoutText(lead.group_name, 120), lead.rules_state, lead.rules_note, lead.language, lead.ask_summary, lead.trip_when, lead.party_size, lead.fit_score, newCode(), new Date(now), new Date(now + days * SCOUT_DAY_MS)]);
    for (const [kind, hash] of keys) await c.query("INSERT INTO scout_seen(owner_user_id, kind, hash, at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [owner, kind, hash, new Date(now)]);
    for (const [dimension, value] of Object.entries(lead.traits)) if (value) await c.query("INSERT INTO scout_traits(lead_id, dimension, value) VALUES ($1,$2,$3)", [id, dimension, redactScoutText(value, 80).toLowerCase()]);
    if (lead.partner) await c.query("INSERT INTO scout_partners(lead_id, name, website, contact_url, email, checked, checked_at, contact_seen_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [id, lead.partner.name.slice(0, 120), lead.partner.website, lead.partner.contact_url ?? null, lead.partner.email ?? null, lead.partner.checked, lead.partner.checked === "sin_comprobar" ? null : new Date(now), lead.partner.checked === "viva" ? new Date(now) : null]);
    await event(c, id, null, "encontrado", lead.source === "pegado" ? "dueno" : "motor", now);
    return { id, existing: null, why: null };
  };
  const addDraft = async (c: ScoutClient, lead: ScoutLeadRow, text: string, byOwner: boolean, now: number, rules = 1) => { const version = (lead.draft?.version ?? 0) + 1; await c.query("INSERT INTO scout_drafts(id, lead_id, text, version, created_at, edited_by_owner, rules) VALUES ($1,$2,$3,$4,$5,$6,$7)", [randomUUID(), lead.id, text, version, new Date(now), byOwner, rules]); return version; };
  const fresh = (lead: ScoutLeadRow, version: number | undefined) => { if (version !== undefined && version !== (lead.draft?.version ?? 0)) throw new ScoutError("VERSION_VIEJA", "El texto cambió en otro aparato. Míralo otra vez antes de seguir."); };

  const purge = async (c: ScoutClient, owner: string, now: number): Promise<number> => { const gone = await c.query("DELETE FROM scout_leads WHERE owner_user_id = $1 AND state IN ('encontrado','descartado') AND expires_at <= $2", [owner, new Date(now)]);
      // What went further stays as a count, without what YouTube gave.
      await c.query("DELETE FROM scout_drafts d USING scout_leads l WHERE l.id = d.lead_id AND l.owner_user_id = $1 AND l.source = 'youtube' AND l.found_at <= $2", [owner, new Date(now - SCOUT_YOUTUBE_DAYS * SCOUT_DAY_MS)]);
      await c.query("UPDATE scout_leads SET ask_summary = 'Borrado a los 30 días, como pide YouTube.', canonical_url = NULL, group_name = NULL, trip_when = NULL, party_size = NULL WHERE owner_user_id = $1 AND source = 'youtube' AND found_at <= $2 AND (canonical_url IS NOT NULL OR group_name IS NOT NULL)", [owner, new Date(now - SCOUT_YOUTUBE_DAYS * SCOUT_DAY_MS)]);
      return gone.rowCount ?? 0; };

  const marked = async (c: ScoutClient): Promise<boolean> => !!(await c.query("SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'scout_settings' AND column_name = 'web_seen_at'")).rows.length;

  return {
    prepare, run, settings, one, move, unqueue, mark, addDraft, fresh,
    lead: (owner: string, id: string, now: number) => run(c => one(c, owner, id, now)),
    addLead: (owner: string, lead: NewScoutLead, now: number) => run(c => add(c, owner, lead, now)),
    async leads(owner: string, filter: { state?: ScoutState; attention?: boolean; cursor?: string; q?: string; limit?: number }, now: number) {
      const limit = Math.min(100, filter.limit ?? 50); let after: [number, string, string, number] | null = null;
      if (filter.cursor) { const parts = Buffer.from(filter.cursor, "base64url").toString("utf8").split("|"); if (parts.length !== 4 || !/^[01]$/.test(parts[3]) || !/^\d{1,3}$/.test(parts[0]) || !/^\d{10,17}$/.test(parts[1]) || !/^[0-9a-f-]{36}$/.test(parts[2])) throw new ScoutError("PAGINA_INVALIDA", "Esa página ya no existe. Vuelve a cargar la lista.", 400); after = [Number(parts[0]), parts[1], parts[2], Number(parts[3])]; }
      return run(async c => {
        const micro = "floor(extract(epoch FROM l.found_at) * 1000000)::bigint", top = "(CASE WHEN (l.state = 'encontrado' AND s.state IN ('refused','failed','expired')) OR (l.state = 'aprobado' AND s.state = 'unconfirmed') THEN 1 ELSE 0 END)";
        const rows = (await c.query(`${LEAD.replace("SELECT l.*", `SELECT ${micro} AS f_us, ${top} AS f_top, l.*`)} WHERE l.owner_user_id = $1 AND ($2::text IS NULL OR l.state = $2) AND ($8::boolean IS NOT TRUE OR ${top} = 1) AND ($3::int IS NULL OR (${top}, l.fit_score, ${micro}, l.id) < ($9::int, $3::int, $4::bigint, $5::uuid)) AND ($7::text IS NULL OR concat_ws(' ', l.ask_summary, l.group_name, l.trip_when, l.source, l.canonical_url, p.name) ILIKE $7) ORDER BY ${top} DESC, l.fit_score DESC, l.found_at DESC, l.id DESC LIMIT $6`, [owner, filter.state ?? null, after?.[0] ?? null, after?.[1] ?? null, after?.[2] ?? null, limit + 1, filter.q ? `%${filter.q.slice(0, 80).replace(/[\\%_]/g, "\\$&")}%` : null, filter.attention ?? null, after?.[3] ?? null])).rows;
        const page = rows.slice(0, limit), last = page.at(-1);
        return { leads: page.map(row => leadOf(row, now)), next: rows.length > limit ? Buffer.from(`${last.fit_score}|${last.f_us}|${last.id}|${last.f_top}`).toString("base64url") : null };
      });
    },
    saveDraft: (owner: string, id: string, text: string, version: number | undefined, now: number) => run(async c => { const lead = await one(c, owner, id, now, true); fresh(lead, version); if (lead.last_send?.result === "queued" || lead.last_send?.result === "sending") throw new ScoutError("EN_COLA", "Ese texto ya está aprobado y espera para salir. Deshazlo primero si quieres cambiarlo."); if (!["encontrado", "aprobado"].includes(lead.state)) throw new ScoutError("YA_ENVIADO", "Ese lead ya salió o está descartado: su texto no se cambia."); if (lead.draft?.text !== text) await addDraft(c, lead, text, true, now); return one(c, owner, id, now); }),
    /** Written by the machine: never over a text that is already there, but the one of its own that it was asked to write again. */
    machineDraft: (owner: string, id: string, text: string, now: number, again: number | null = null) => run(async c => { const lead = await one(c, owner, id, now, true); if ((lead.draft && (lead.draft.version !== again || lead.draft.edited_by_owner || lead.last_send)) || lead.state !== "encontrado" || lead.rules_state !== "allowed") return false; await addDraft(c, lead, text, false, now, DRAFT_RULES); await c.query("UPDATE scout_leads SET draft_held = NULL, draft_asked = false WHERE id = $1", [id]); return true; }),
    changeState: (owner: string, id: string, to: ScoutState, input: { reason?: string; version?: number; check?: (lead: ScoutLeadRow) => void }, now: number) => run(async c => {
      const lead = await one(c, owner, id, now, true); fresh(lead, input.version);
      if (lead.undo_to === to) { await unqueue(c, lead, now); await move(c, lead, to, "deshacer", now, "deshecho"); return one(c, owner, id, now); }
      if (!scoutMoveAllowed(lead.state, to)) throw new ScoutError("CAMBIO_INVALIDO", `No se puede pasar de «${lead.state}» a «${to}».`);
      input.check?.(lead); await unqueue(c, lead, now); await move(c, lead, to, "dueno", now, input.reason ? redactScoutText(input.reason, 200) : "sin motivo"); return one(c, owner, id, now);
    }),
    setRules: (owner: string, id: string, rules: "allowed" | "forbidden", now: number, day: string) => run(async c => { const lead = await one(c, owner, id, now, true); if (rules === "allowed" && !lead.partner && (await groupOf(c, owner, lead.canonical_url, lead.group_name))?.excluded) throw new ScoutError("GRUPO_EXCLUIDO", EXCLUDED); await c.query("UPDATE scout_leads SET rules_state = $3, rules_note = $4 WHERE id = $1 AND owner_user_id = $2", [id, owner, rules, `Las leyó Robert el ${day}.`]); return one(c, owner, id, now); }),
    setPartner: (owner: string, id: string, change: { email?: string | null; contact_url?: string | null; checked?: ScoutPartner["checked"]; /** Its site was looked at for an address. */ seen?: boolean }, now: number) => run(async c => { const lead = await one(c, owner, id, now, true); if (!lead.partner) throw new ScoutError("NO_ES_ALIADO", "Ese lead no es un negocio.");
      await c.query("UPDATE scout_partners SET email = $2, contact_url = $3, checked = $4, checked_at = $5, contact_seen_at = CASE WHEN $6 THEN $7 ELSE contact_seen_at END WHERE lead_id = $1", [id, change.email === undefined ? lead.partner.email : change.email, change.contact_url === undefined ? lead.partner.contact_url : change.contact_url, change.checked ?? lead.partner.checked, change.checked ? new Date(now) : lead.partner.checked_at, change.seen === true, new Date(now)]); return one(c, owner, id, now); }),
    /** What the machine read on its site, up to a minute ago. He may have written an address, or tapped, meanwhile: only what is still empty is filled, and only while nobody has decided on the lead. */
    fillPartner: (owner: string, id: string, found: { checked: ScoutPartner["checked"]; email: string | null; contact: string | null }, now: number) => run(async c => { await one(c, owner, id, now, true);
      await c.query(`UPDATE scout_partners p SET email = CASE WHEN p.contact_seen_at IS NULL THEN COALESCE(p.email, $3) ELSE p.email END, contact_url = CASE WHEN p.contact_seen_at IS NULL THEN COALESCE(p.contact_url, $4) ELSE p.contact_url END,
        contact_seen_at = CASE WHEN $5 = 'viva' OR p.checked = 'viva' THEN COALESCE(p.contact_seen_at, $6) ELSE p.contact_seen_at END, checked_at = CASE WHEN p.checked = 'sin_comprobar' THEN $6 ELSE p.checked_at END, checked = CASE WHEN p.checked = 'sin_comprobar' THEN $5 ELSE p.checked END
        FROM scout_leads l WHERE l.id = p.lead_id AND p.lead_id = $1 AND l.owner_user_id = $2 AND l.state = 'encontrado'`, [id, owner, found.email, found.contact, found.checked, new Date(now)]); }),
    groups: (owner: string) => run(async c => (await c.query("SELECT key, name, rules_state, excluded, member, note, checked_at FROM scout_groups WHERE owner_user_id = $1 ORDER BY name", [owner])).rows as ScoutGroup[]),
    /** The rules he read, as his own data. Leads that are still waiting follow them at once. */
    setGroups: (owner: string, groups: readonly Omit<ScoutGroup, "checked_at">[], now: number) => run(async c => { let changed = 0;
      for (const group of groups) { await c.query("INSERT INTO scout_groups(owner_user_id, key, name, rules_state, excluded, member, note, checked_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (owner_user_id, key) DO UPDATE SET name = EXCLUDED.name, rules_state = EXCLUDED.rules_state, excluded = EXCLUDED.excluded, member = EXCLUDED.member, note = EXCLUDED.note, checked_at = EXCLUDED.checked_at", [owner, group.key, group.name, group.excluded ? "forbidden" : group.rules_state, group.excluded, group.member, group.note, new Date(now)]);
        for (const row of (await c.query("SELECT l.id, l.canonical_url, l.group_name FROM scout_leads l LEFT JOIN scout_partners p ON p.lead_id = l.id WHERE l.owner_user_id = $1 AND p.lead_id IS NULL AND l.state IN ('encontrado','aprobado')", [owner])).rows) if ((row.canonical_url && scoutGroupKey(row.canonical_url) === group.key) || (row.group_name && scoutGroupName(row.group_name) === scoutGroupName(group.name))) { await c.query("UPDATE scout_leads SET rules_state = $2, rules_note = $3 WHERE id = $1", [row.id, group.excluded ? "forbidden" : group.rules_state, group.note]); changed++; } }
      return { groups: groups.length, leads: changed }; }),
    /** Takes back a tap that has not gone out. */
    undoSend: (owner: string, id: string, now: number) => run(async c => { await settings(c, owner, true); const lead = await one(c, owner, id, now, true); if (lead.last_send?.result !== "queued") throw new ScoutError("YA_SALIO", lead.last_send?.result === "cancelled" ? "Ya estaba deshecho." : "Ya no se puede deshacer."); await unqueue(c, lead, now); if (lead.state === "aprobado") await move(c, lead, "encontrado", "deshacer", now); return one(c, owner, id, now); }),
    /** For good: the mark stays when the lead is deleted. */
    optOut: (owner: string, id: string, now: number) => run(async c => { const lead = await one(c, owner, id, now, true), own = await settings(c, owner); const marks = [lead.partner?.email, lead.partner?.website && new URL(lead.partner.website).hostname.replace(/^www\./, ""), lead.canonical_url && scoutThreadKey(lead.canonical_url)].filter((item): item is string => !!item);
      for (const item of marks) await c.query("INSERT INTO scout_seen(owner_user_id, kind, hash, at) VALUES ($1,'baja',$2,$3) ON CONFLICT DO NOTHING", [owner, mark(own.salt, item), new Date(now)]);
      if (lead.last_send?.result === "queued") await unqueue(c, lead, now); if (!lead.opted_out) { if (lead.state !== "descartado") await move(c, lead, "descartado", "baja", now, "pidió no recibir más"); else await event(c, id, "descartado", "descartado", "baja", now); } return one(c, owner, id, now); }),
    facts: (owner: string) => run(async c => (await settings(c, owner)).facts_json),
    words: (owner: string) => run(async c => (await settings(c, owner)).words_json),
    /** With another list, what was held back deserves another try. */
    setWords: (owner: string, words: ScoutWordRule[]) => run(async c => { await settings(c, owner); await c.query("UPDATE scout_settings SET words_json = $2::jsonb WHERE owner_user_id = $1", [owner, JSON.stringify(words)]); await c.query("UPDATE scout_leads SET draft_held = NULL WHERE owner_user_id = $1 AND draft_held IS NOT NULL", [owner]); return words; }),
    holdDraft: (owner: string, id: string, why: string) => run(async c => { await c.query("UPDATE scout_leads SET draft_held = $3, draft_asked = false WHERE id = $1 AND owner_user_id = $2", [id, owner, why]); }),
    /** He asked for it where there is no key: the office writes it at its next turn, before the others. */
    askDraft: (owner: string, id: string, now: number) => run(async c => { if ((await c.query("SELECT count(*)::int AS n FROM scout_spend WHERE owner_user_id = $1 AND purpose = 'borrador:' || $2 AND created_at > $3", [owner, id, new Date(now - SCOUT_DAY_MS)])).rows[0].n >= ASKED_TRIES) throw new ScoutError("YA_PROBADO", "La oficina ya lo probó varias veces hoy y no salió. Escríbelo tú o pídelo mañana."); await c.query("UPDATE scout_leads SET draft_asked = true, draft_held = NULL WHERE id = $1 AND owner_user_id = $2 AND state = 'encontrado'", [id, owner]); }),
    setFacts: (owner: string, facts: string[]) => run(async c => { await settings(c, owner); await c.query("UPDATE scout_settings SET facts_json = $2::jsonb WHERE owner_user_id = $1", [owner, JSON.stringify(facts)]); return facts; }),
    stopped: (owner: string) => run(async c => (await settings(c, owner)).stopped),
    setStopped: (owner: string, stopped: boolean) => run(async c => { await settings(c, owner, true); await c.query("UPDATE scout_settings SET stopped = $2 WHERE owner_user_id = $1", [owner, stopped]); return stopped; }),

    // ---- the daily round ----
    openRun: (owner: string, day: string, plan: () => Promise<string[]>, now: number) => run(async c => { let row = (await c.query(`${RUN} WHERE owner_user_id = $1 AND day_miami = $2`, [owner, day])).rows[0]; if (!row) { await c.query("INSERT INTO scout_runs(id, owner_user_id, day_miami, started_at, state, report_json) VALUES ($1,$2,$3,$4,'corriendo',$5::jsonb) ON CONFLICT DO NOTHING", [randomUUID(), owner, day, new Date(now), JSON.stringify(emptyProgress(await plan()))]); row = (await c.query(`${RUN} WHERE owner_user_id = $1 AND day_miami = $2`, [owner, day])).rows[0]; } return runOf(row); }),
    runs: (owner: string, where: "last" | "open" | "unreported") => run(async c => (await c.query(`${RUN} WHERE owner_user_id = $1 ${where === "open" ? "AND finished_at IS NULL" : where === "unreported" ? "AND finished_at IS NOT NULL AND report_sent_at IS NULL" : ""} ORDER BY day_miami ${where === "last" ? "DESC LIMIT 1" : "ASC LIMIT 400"}`, [owner])).rows.map(runOf)),
    /** Changes the round under its own lock. Returning false = nothing was changed. */
    changeRun: (owner: string, id: string, change: (run: ScoutRunRow, c: ScoutClient) => Promise<boolean | void> | boolean | void) => run(async c => { const row = (await c.query(`${RUN} WHERE owner_user_id = $1 AND id = $2 FOR UPDATE`, [owner, id])).rows[0]; if (!row) throw Error("SCOUT_RUN_MISSING"); const current = runOf(row); if (await change(current, c) === false) return { run: runOf(row), changed: false };
      await c.query("UPDATE scout_runs SET finished_at = $2, state = $3, sources_json = $4::jsonb, report_json = $5::jsonb, report_sent_at = $6, cost_usd = (SELECT COALESCE(SUM(COALESCE(actual_micro_usd, maximum_micro_usd)), 0) / 1000000.0 FROM scout_spend WHERE owner_user_id = $7 AND day_miami = $8) WHERE id = $1", [id, current.finished_at, current.state, JSON.stringify(current.sources), JSON.stringify(current.progress), current.report_sent_at, owner, current.day]); return { run: current, changed: true }; }),
    /** One piece of work, with its leads, exactly once: a late copy of it finds that the round has moved on. */
    addWithin: add,
    pendingDrafts: (owner: string, minimum: number, limit: number, now: number) => run(async c => (await c.query(`${LEAD} WHERE l.owner_user_id = $1 AND l.state = 'encontrado' AND l.rules_state = 'allowed' AND (l.fit_score >= $2 OR l.draft_asked) AND d.text IS NULL AND l.draft_held IS NULL AND (p.lead_id IS NULL OR p.checked = 'viva') AND (SELECT count(*) FROM scout_spend x WHERE x.owner_user_id = l.owner_user_id AND x.purpose = 'borrador:' || l.id AND x.created_at > $4) < (CASE WHEN l.draft_asked THEN ${ASKED_TRIES} ELSE 2 END) ORDER BY l.draft_asked DESC, l.fit_score DESC, l.found_at DESC LIMIT $3`, [owner, minimum, limit, new Date(now - SCOUT_DAY_MS)])).rows.map(row => leadOf(row, now))),
    /** Written by the machine under older rules, and he has not touched them nor tapped on them. Once each: whatever comes out, they are not asked for again. */
    staleDrafts: (owner: string, limit: number, now: number) => run(async c => (await c.query(`${LEAD} WHERE l.owner_user_id = $1 AND l.state = 'encontrado' AND l.rules_state = 'allowed' AND d.text IS NOT NULL AND NOT d.edited_by_owner AND d.rules < $3 AND s.id IS NULL AND (p.lead_id IS NULL OR p.checked = 'viva') AND NOT EXISTS (SELECT 1 FROM scout_drafts o WHERE o.lead_id = l.id AND o.edited_by_owner) ORDER BY l.fit_score DESC, l.found_at DESC LIMIT $2`, [owner, limit, DRAFT_RULES])).rows.map(row => leadOf(row, now))),
    notAgain: (owner: string, id: string) => run(async c => { await c.query("UPDATE scout_drafts SET rules = $3 WHERE lead_id = (SELECT id FROM scout_leads WHERE id = $1 AND owner_user_id = $2)", [id, owner, DRAFT_RULES]); }),
    uncheckedPartners: (owner: string, limit: number, now: number) => run(async c => (await c.query(`${LEAD} WHERE l.owner_user_id = $1 AND l.state = 'encontrado' AND ((p.checked = 'sin_comprobar' AND (p.checked_at IS NULL OR p.checked_at <= $3)) OR (p.checked = 'viva' AND p.email IS NULL AND p.contact_seen_at IS NULL)) ORDER BY p.checked_at NULLS FIRST, l.found_at LIMIT $2`, [owner, limit, new Date(now - SCOUT_DAY_MS)])).rows.map(row => leadOf(row, now))),
    recentDrafts: (owner: string, now: number, but: string | null = null) => run(async c => (await c.query("SELECT d.text FROM scout_drafts d JOIN scout_leads l ON l.id = d.lead_id WHERE l.owner_user_id = $1 AND d.created_at > $2 AND l.id IS DISTINCT FROM $3::uuid ORDER BY d.created_at DESC LIMIT 1000", [owner, new Date(now - SCOUT_KEEP_DAYS * SCOUT_DAY_MS), but])).rows.map(row => row.text as string)),
    /** First machine text and the text the owner left, of the ones he let go out. */
    edits: (owner: string, language: string | null, limit = 50, /** Only to businesses, or only to people. */ partner: boolean | null = null) => run(async c => (await c.query("SELECT b.text AS before, a.text AS after FROM scout_leads l JOIN LATERAL (SELECT text FROM scout_drafts WHERE lead_id = l.id AND edited_by_owner ORDER BY version DESC LIMIT 1) a ON true JOIN LATERAL (SELECT text FROM scout_drafts WHERE lead_id = l.id AND NOT edited_by_owner ORDER BY version LIMIT 1) b ON true WHERE l.owner_user_id = $1 AND l.state IN ('aprobado','enviado','respondio','entro_kong') AND ($2::text IS NULL OR l.language = $2) AND ($4::boolean IS NULL OR EXISTS (SELECT 1 FROM scout_partners p WHERE p.lead_id = l.id) = $4) ORDER BY l.state_changed_at DESC LIMIT $3", [owner, language, limit, partner])).rows as Array<{ before: string; after: string }>),
    /** Also with the scouts switched off: what people wrote does not stay longer because of that. Makes no table. */
    purgeWhileOff: (owner: string, now: number) => tx(async c => (await c.query("SELECT to_regclass('scout_leads') AS leads")).rows[0].leads ? (await marked(c) && await c.query("UPDATE scout_settings SET web_seen_at = NULL WHERE owner_user_id = $1 AND web_seen_at IS NOT NULL", [owner]), purge(c, owner, now)) : 0),
    /** The website, switched on, was here. */
    markWeb: (owner: string, now: number) => run(async c => { await settings(c, owner); await c.query("UPDATE scout_settings SET web_seen_at = $2 WHERE owner_user_id = $1", [owner, new Date(now)]); }),
    /** What the website left written, for the office's machine. Makes no table: where the scouts never ran there is nothing. */
    webMark: (owner: string) => tx(async c => { if (!await marked(c)) return { seenAt: null, stopped: false }; const row = (await c.query("SELECT web_seen_at, stopped FROM scout_settings WHERE owner_user_id = $1", [owner])).rows[0]; return { seenAt: row?.web_seen_at ? new Date(row.web_seen_at).getTime() : null, stopped: row?.stopped === true }; }),
    purge: (owner: string, now: number) => run(c => purge(c, owner, now)),
    /** Went out in the last seven days of Miami, by place. */
    posted: (owner: string, now: number) => run(async c => (await c.query("SELECT to_char(x.at AT TIME ZONE 'America/New_York', 'YYYY-MM-DD') AS day, l.source, l.group_name, count(*)::int AS count FROM scout_leads l JOIN LATERAL (SELECT at FROM scout_events WHERE lead_id = l.id AND to_state = 'enviado' AND actor <> 'deshacer' ORDER BY seq DESC LIMIT 1) x ON true WHERE l.owner_user_id = $1 AND l.state IN ('enviado','respondio','entro_kong') AND x.at > $2 GROUP BY 1, 2, 3 ORDER BY 1 DESC, 4 DESC LIMIT 200", [owner, new Date(now - 7 * SCOUT_DAY_MS)])).rows as Array<{ day: string; source: string; group_name: string | null; count: number }>),
    totals: (owner: string) => run(async c => { const totals: Record<ScoutState, number> = { encontrado: 0, aprobado: 0, enviado: 0, respondio: 0, entro_kong: 0, descartado: 0 }; for (const row of (await c.query("SELECT state, count(*)::int AS n FROM scout_leads WHERE owner_user_id = $1 GROUP BY state", [owner])).rows) totals[row.state as ScoutState] = row.n; return totals; }),
    /** What really stands: a step that was undone does not count. */
    counts: (owner: string, from: number, to: number) => run(async c => { const row = (await c.query(`SELECT count(DISTINCT l.id) FILTER (WHERE e.from_state IS NULL)::int AS found, count(DISTINCT l.id) FILTER (WHERE e.from_state IS NULL AND p.lead_id IS NOT NULL)::int AS partners,
      count(DISTINCT l.id) FILTER (WHERE e.to_state = 'enviado' AND e.actor <> 'deshacer' AND l.state IN ('enviado','respondio','entro_kong','descartado') AND NOT EXISTS (SELECT 1 FROM scout_events u WHERE u.lead_id = l.id AND u.actor = 'deshacer' AND u.from_state = 'enviado' AND u.seq > e.seq))::int AS sent,
      count(DISTINCT l.id) FILTER (WHERE e.to_state = 'respondio' AND e.actor <> 'deshacer' AND NOT EXISTS (SELECT 1 FROM scout_events u WHERE u.lead_id = l.id AND u.actor = 'deshacer' AND u.from_state = 'respondio' AND u.seq > e.seq))::int AS replied,
      count(DISTINCT l.id) FILTER (WHERE e.to_state = 'entro_kong' AND e.actor <> 'deshacer' AND NOT EXISTS (SELECT 1 FROM scout_events u WHERE u.lead_id = l.id AND u.actor = 'deshacer' AND u.from_state = 'entro_kong' AND u.seq > e.seq))::int AS joined,
      count(DISTINCT l.id) FILTER (WHERE e.to_state = 'entro_kong' AND e.actor = 'dueno' AND l.state = 'entro_kong')::int AS joined_by_hand
      FROM scout_events e JOIN scout_leads l ON l.id = e.lead_id LEFT JOIN scout_partners p ON p.lead_id = l.id WHERE l.owner_user_id = $1 AND e.at >= $2 AND e.at < $3`, [owner, new Date(from), new Date(to)])).rows[0]; return { ...row, people: row.found - row.partners } as { found: number; people: number; partners: number; sent: number; replied: number; joined: number; joined_by_hand: number }; }),
  };
}
let configured: ScoutStore | undefined;
export async function getScoutStore(): Promise<ScoutStore> { return configured ??= createScoutStore(await (await import("./agent-council-store")).createCouncilPool("scouts") as unknown as ScoutPool); }

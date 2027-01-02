// The send door of "Scouts KONG": one tap of the owner = one lead = the exact text on his screen. This file is the only one that can
// send, and only the web door asks it to (server/scouts-kong-routes.ts): the daily round, the model and the page of a lead never
// reach it. Who receives it comes from the stored address of the lead, never from a text or from the request.
// Real sending is off until its own switch is on; meanwhile the same tap copies the text and opens the conversation.
//
// A tap does not leave at once: it waits ten seconds in the database, so that it can be undone, and then it goes also if he closed
// the page. Where a site has no official way in, the approved text waits in the same place, up to 72 hours, for whoever posts it with
// him (GET /api/scouts/outbox). Waiting is never called sent, and what does not go out comes back to him with its reason.
import { randomUUID } from "node:crypto";
import { saysRelativeDay } from "@shared/scouts-kong-people";
import { onDomain, redactScoutText, saysKongIsMine, scoutDay, scoutSha, scoutThreadKey } from "@shared/scouts-kong";
import { blueskySession, scoutSiteBlocked } from "./scouts-kong-sources";
import { scoutWordsToConfirm, type ScoutWordRule } from "@shared/scouts-kong-words";
import { listProblem, scoutAgeProblem, ScoutError, type ScoutClient, type ScoutLeadRow, type ScoutStore } from "./scouts-kong-store";

type Env = Readonly<Record<string, string | undefined>>;
type Fetch = typeof fetch;
export type ScoutSendMode = "directo" | "asistido" | "correo" | "cola";
export type ScoutSendView = { mode: ScoutSendMode; can: boolean; why: string | null; label: "Enviar" | "Enviar (sale en la próxima tanda)" | "Copiar y abrir"; open_url: string | null; footer: string | null; /** Of a mail: he sees all that goes out. */ subject: string | null; max_length: number; last: { result: string; at: string } | null; /** Until when it can be undone for sure. */ undo_until: string | null };
/** Seconds to undo, hours that an approval lasts. */
export const SCOUT_UNDO_MS = 10_000, SCOUT_QUEUE_MS = 72 * 3_600_000;
/** Brakes, so that no site or group takes him for spam. Fixed in code. */
export const SCOUT_BRAKES = Object.freeze({ sitePerDay: 10, groupPerDay: 2, secondsBetween: 60, mailPerDay: 20 });
const host = (url: string | null) => { try { return url ? new URL(url).hostname.replace(/^www\./, "") : ""; } catch { return ""; } };
const set = (env: Env, ...names: string[]) => names.every(name => !!env[name]?.trim());
const youtube = (lead: ScoutLeadRow) => host(lead.canonical_url) === "youtube.com" ? new URL(lead.canonical_url!).searchParams.get("lc")?.split(".")[0] ?? null : null;
const bluesky = (lead: ScoutLeadRow) => host(lead.canonical_url) === "bsky.app" ? /^\/profile\/(did:[a-z]+:[\w.:%-]{5,120})\/post\/([\w-]{5,30})$/.exec(new URL(lead.canonical_url!).pathname) : null;
const mailReady = (env: Env) => env.SCOUTS_SEND_ENABLED === "true" && env.SCOUTS_SEND_PARTNER_EMAIL_ENABLED === "true" && set(env, "RESEND_API_KEY", "SCOUTS_EMAIL_SIGNATURE", "SCOUTS_POSTAL_ADDRESS") && !!sender(env);
const sender = (env: Env) => env.REVENUE_ENGINE_FROM_EMAIL?.trim() || env.RESEND_FROM_EMAIL?.trim() || "";
const STOP: Record<string, string> = { es: "Si no quieres que te escriba más, responde BAJA y no lo haré.", en: "If you don't want to hear from me again, reply STOP and I won't write.", pt: "Se não quiser receber mais mensagens, responda SAIR e não escrevo mais." };
const subjectOf = (lead: ScoutLeadRow) => lead.language === "es" ? `Propuesta de KONG para ${lead.partner!.name}` : lead.language === "pt" ? `Proposta do KONG para ${lead.partner!.name}` : `Partnership proposal from KONG for ${lead.partner!.name}`;
const footer = (env: Env, lead: ScoutLeadRow) => `${env.SCOUTS_EMAIL_SIGNATURE!.trim()}\n${env.SCOUTS_POSTAL_ADDRESS!.trim()}\n${STOP[lead.language ?? "en"] ?? STOP.en}`;

export function scoutSendMode(lead: ScoutLeadRow, env: Env): ScoutSendMode {
  if (lead.partner) return lead.partner.email && mailReady(env) ? "correo" : "asistido";
  if (env.SCOUTS_SEND_ENABLED !== "true") return "asistido";
  if (bluesky(lead)) return env.SCOUTS_SEND_BLUESKY_ENABLED === "true" && set(env, "SCOUTS_BLUESKY_HANDLE", "SCOUTS_BLUESKY_APP_PASSWORD") ? "directo" : "asistido";
  if (host(lead.canonical_url) === "youtube.com") return youtube(lead) && env.SCOUTS_SEND_YOUTUBE_ENABLED === "true" && set(env, "SCOUTS_YOUTUBE_OAUTH_CLIENT_ID", "SCOUTS_YOUTUBE_OAUTH_CLIENT_SECRET", "SCOUTS_YOUTUBE_OAUTH_REFRESH_TOKEN") ? "directo" : "asistido";
  // Reddit is never opened by anybody but him, and sites that forbid it stay out of the queue too. Facebook groups are in it.
  const site = host(lead.canonical_url); return env.SCOUTS_SEND_QUEUE_ENABLED === "true" && site && (onDomain(site, "facebook.com") || !scoutSiteBlocked(site)) ? "cola" : "asistido";
}
const siteOf = (lead: ScoutLeadRow, mode: ScoutSendMode) => mode === "correo" ? "correo" : lead.partner ? host(lead.partner.website) : host(lead.canonical_url);
const groupOf = (lead: ScoutLeadRow) => scoutSha(lead.partner ? host(lead.partner.website) : host(lead.canonical_url) === "youtube.com" ? new URL(lead.canonical_url!).searchParams.get("v") ?? "" : bluesky(lead)?.[1] ?? lead.group_name?.toLowerCase() ?? (lead.canonical_url ? scoutThreadKey(lead.canonical_url) : lead.id));
/** What went out in the last 24 hours, by site and by group. */
export type ScoutTraffic = { site: Record<string, number>; group: Record<string, number>; last: Record<string, number> };
export async function readScoutTraffic(c: ScoutClient, owner: string, now: number): Promise<ScoutTraffic> {
  const traffic: ScoutTraffic = { site: {}, group: {}, last: {} };
  for (const row of (await c.query("SELECT site, group_key, count(*)::int AS n, max(COALESCE(started_at, release_at, created_at)) AS last FROM scout_sends WHERE owner_user_id = $1 AND COALESCE(ended_at, created_at) > $2 AND state IN ('queued','sending','sent','unconfirmed','opened') GROUP BY site, group_key", [owner, new Date(now - 86_400_000)])).rows) { const group = `${row.site}|${row.group_key}`; traffic.site[row.site] = (traffic.site[row.site] ?? 0) + row.n; traffic.group[group] = (traffic.group[group] ?? 0) + row.n; traffic.last[row.site] = Math.max(traffic.last[row.site] ?? 0, new Date(row.last).getTime()); }
  return traffic;
}
function brake(lead: ScoutLeadRow, mode: ScoutSendMode, traffic: ScoutTraffic): ScoutError | null {
  // Opened and not published yet: it is already counted, and opening it again is not one more.
  if (["opened", "queued"].includes(lead.last_send?.result ?? "")) return null; const site = siteOf(lead, mode);
  if (mode === "correo" && (traffic.site.correo ?? 0) >= SCOUT_BRAKES.mailPerDay) return new ScoutError("TOPE_CORREO", `Ya salieron ${SCOUT_BRAKES.mailPerDay} correos en 24 horas. Sigue mañana.`);
  if (mode !== "correo" && (traffic.site[site] ?? 0) >= SCOUT_BRAKES.sitePerDay) return new ScoutError("FRENO_SITIO", `Ya van ${SCOUT_BRAKES.sitePerDay} en ese sitio en 24 horas. Más parecería spam.`);
  if ((traffic.group[`${site}|${groupOf(lead)}`] ?? 0) >= SCOUT_BRAKES.groupPerDay) return new ScoutError("FRENO_GRUPO", `Ya escribiste ${SCOUT_BRAKES.groupPerDay} veces hoy en ese mismo grupo. Espera a mañana.`);
  return null;
}
/** Everything that does not depend on the text or on the traffic. */
function obstacle(lead: ScoutLeadRow, stopped: boolean, now: number): ScoutError | null {
  if (stopped) return new ScoutError("PARADO", "Todo está parado. Quita la parada para seguir.");
  if (lead.opted_out) return new ScoutError("BAJA", "Pidió no recibir más. No se le escribe.");
  if (!["encontrado", "aprobado"].includes(lead.state)) return new ScoutError(lead.state === "descartado" ? "CAMBIO_INVALIDO" : "YA_ENVIADO", lead.state === "descartado" ? "Este lead está descartado." : "A este lead ya se le escribió.");
  if (lead.rules_state !== "allowed") return new ScoutError(lead.rules_state === "forbidden" ? "REGLAS_PROHIBEN" : "REGLAS_SIN_LEER", lead.rules_state === "forbidden" ? "Las reglas de ese grupo no dejan hablar de un negocio propio." : "Primero di si las reglas del grupo lo permiten.");
  if (lead.partner && lead.partner.checked !== "viva") return new ScoutError("SIN_COMPROBAR", "La página de ese negocio todavía no está comprobada.");
  const age = scoutAgeProblem(lead, now); if (age) return age;
  if (lead.draft?.stale) return new ScoutError("OFERTA_VIEJA", `${lead.draft.stale} Escríbelo de nuevo o espera: la oficina lo cambia en su próxima vuelta.`);
  if (lead.last_send?.result === "unconfirmed") return new ScoutError("SIN_CONFIRMAR", "Ya se intentó y no sé si llegó. No se repite: míralo y, si salió, márcalo como enviado.");
  return lead.partner || lead.canonical_url ? null : new ScoutError("SIN_ENLACE", "Este lead no tiene enlace: copia el texto y publícalo donde lo encontraste.");
}
const maxLength = (lead: ScoutLeadRow) => bluesky(lead) ? 300 : 3000;
const length = (text: string) => [...new Intl.Segmenter().segment(text)].length;
export function scoutSendView(lead: ScoutLeadRow, env: Env, stopped: boolean, traffic: ScoutTraffic, now: number): ScoutSendView {
  const mode = scoutSendMode(lead, env), why = obstacle(lead, stopped, now) ?? brake(lead, mode, traffic);
  return { mode, can: !why, why: why?.message ?? null, label: mode === "asistido" ? "Copiar y abrir" : mode === "cola" ? "Enviar (sale en la próxima tanda)" : "Enviar", open_url: lead.partner ? lead.partner.contact_url ?? lead.partner.website : lead.canonical_url, footer: mode === "correo" ? footer(env, lead) : null, subject: mode === "correo" ? subjectOf(lead) : null, max_length: maxLength(lead), last: lead.last_send ? { result: lead.last_send.result, at: lead.last_send.at } : null, undo_until: lead.last_send?.result === "queued" ? lead.last_send.release_at : null };
}
/** Before anything is claimed or sent, and again when approving. */
export function scoutTextProblem(lead: ScoutLeadRow, text: string): ScoutError | null {
  if (!text.trim()) return new ScoutError("FALTA_TEXTO", "No hay texto que mandar.");
  if (length(text) > maxLength(lead)) return new ScoutError("LARGO", `El texto pasa de ${maxLength(lead)} letras.`);
  return saysKongIsMine(text) ? null : new ScoutError("FALTA_DECIR_QUE_ES_TUYA", "El texto tiene que decir que KONG es tuya, por ejemplo: «KONG es mi app».");
}

/** A word he asked never to use: in his own text he decides, but with one more tap that says so. */
export function scoutWordsConsent(text: string, words: readonly ScoutWordRule[], post: string, agreed: boolean): ScoutError | null {
  const found = agreed ? [] : scoutWordsToConfirm(text, words, post); return found.length ? new ScoutError("PALABRA_SIN_CONFIRMAR", `Lleva ${found.map(item => `«${item.word}»`).join(", ")}, que pediste no usar. Cámbiala o confirma que la quieres así.`) : null;
}
/** "refused" = it certainly did not go out. Anything else without a clear yes is "unconfirmed", and is never repeated. */
export type ScoutSendResult = "sent" | "refused" | "unconfirmed";
export type ScoutPost = (input: { lead: ScoutLeadRow; text: string; id: string; footer: string | null }) => Promise<ScoutSendResult>;
async function last(request: Fetch, url: string, init: RequestInit, ok: (body: any) => boolean): Promise<ScoutSendResult> {
  let response: Response; try { response = await request(url, { ...init, method: "POST", redirect: "error", signal: AbortSignal.timeout(20_000) }); } catch { return "unconfirmed"; }
  const body = await response.json().catch(() => null); return response.ok ? ok(body) ? "sent" : "unconfirmed" : response.status >= 400 && response.status < 500 && ![408, 409, 425].includes(response.status) ? "refused" : "unconfirmed";
}
export function configuredScoutPosts(env: Env, request: Fetch = fetch, now: () => number = Date.now): Record<"correo" | "youtube" | "bluesky", ScoutPost> {
  return {
    correo: ({ lead, text, id, footer }) => last(request, "https://api.resend.com/emails", { headers: { Authorization: `Bearer ${env.RESEND_API_KEY!.trim()}`, "Content-Type": "application/json", "Idempotency-Key": `scouts-${id}` }, body: JSON.stringify({ from: sender(env), to: [lead.partner!.email], subject: subjectOf(lead), text: `${text}\n\n${footer}` }) }, body => typeof body?.id === "string"),
    youtube: async ({ lead, text }) => {
      let token: unknown; try { const response = await request("https://oauth2.googleapis.com/token", { method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000), headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", client_id: env.SCOUTS_YOUTUBE_OAUTH_CLIENT_ID!.trim(), client_secret: env.SCOUTS_YOUTUBE_OAUTH_CLIENT_SECRET!.trim(), refresh_token: env.SCOUTS_YOUTUBE_OAUTH_REFRESH_TOKEN!.trim() }).toString() }); token = (await response.json() as any)?.access_token; } catch { return "refused"; }
      if (typeof token !== "string") return "refused";
      return last(request, "https://www.googleapis.com/youtube/v3/comments?part=snippet", { headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ snippet: { parentId: youtube(lead), textOriginal: text } }) }, body => typeof body?.id === "string");
    },
    bluesky: async ({ lead, text }) => {
      const [, did, rkey] = bluesky(lead)!; let session: Awaited<ReturnType<typeof blueskySession>>, parent: any;
      try { session = await blueskySession({ fetch: request }, env); const response = await request(`https://bsky.social/xrpc/app.bsky.feed.getPosts?${new URLSearchParams({ uris: `at://${did}/app.bsky.feed.post/${rkey}` })}`, { headers: { Authorization: `Bearer ${session.token}` }, redirect: "error", signal: AbortSignal.timeout(15_000) }); parent = (await response.json() as any)?.posts?.[0]; } catch { return "refused"; }
      if (parent?.uri !== `at://${did}/app.bsky.feed.post/${rkey}` || typeof parent.cid !== "string") return "refused";
      const own = { uri: parent.uri, cid: parent.cid }, facets = [...text.matchAll(/https:\/\/kongnightlife\.com\/\S+/g)].map(match => { const byteStart = Buffer.byteLength(text.slice(0, match.index)); return { index: { byteStart, byteEnd: byteStart + Buffer.byteLength(match[0]) }, features: [{ $type: "app.bsky.richtext.facet#link", uri: match[0] }] }; });
      return last(request, "https://bsky.social/xrpc/com.atproto.repo.createRecord", { headers: { Authorization: `Bearer ${session.token}`, "Content-Type": "application/json" }, body: JSON.stringify({ repo: session.did, collection: "app.bsky.feed.post", record: { $type: "app.bsky.feed.post", text, createdAt: new Date(now()).toISOString(), reply: { root: parent.record?.reply?.root ?? own, parent: own }, ...(facets.length ? { facets } : {}) } }) }, body => typeof body?.uri === "string");
    },
  };
}

const REFUSED = "El sitio no lo aceptó, así que no salió. Puedes probar otra vez más tarde.";
export type ScoutSent = { mode: ScoutSendMode; result: "queued" | "sent" | "unconfirmed" | "opened"; text: string; open_url: string | null; undo_until: string | null; lead: ScoutLeadRow; already: boolean };
export type ScoutSendDeps = { owner: string; store: ScoutStore; env: Env; now: () => number; posts: Record<"correo" | "youtube" | "bluesky", ScoutPost> };
const addressOf = (lead: ScoutLeadRow) => lead.partner ? lead.partner.contact_url ?? lead.partner.website : lead.canonical_url;
/** His tap. One waiting row for each lead: a double tap, a request that the browser repeats and a second phone find the same one. */
export async function sendScoutLead(deps: Omit<ScoutSendDeps, "posts">, id: string, input: { text: string; draft_version: number; idempotency_key: string; /** The small button: he copies and posts it himself. */ copy?: boolean; /** He saw the warning about his own words and tapped once more. */ words_ok?: boolean }): Promise<ScoutSent> {
  const { owner, store, env } = deps, at = deps.now(), text = input.text.trim();
  const mode = await store.run(async c => {
    const own = await store.settings(c, owner, true), lead = await store.one(c, owner, id, at, true), past = lead.last_send, way = input.copy ? "asistido" as const : scoutSendMode(lead, env);
    const row = (await c.query("SELECT state, mode, text_sha, reason FROM scout_sends WHERE lead_id = $1 AND idempotency_key = $2 ORDER BY seq DESC LIMIT 1", [lead.id, input.idempotency_key])).rows[0];
    if (row?.state === "cancelled") throw new ScoutError("DESHECHO", "Lo deshiciste: no salió. Vuelve a tocar Enviar si lo quieres mandar.");
    if (row && ["refused", "failed", "expired"].includes(row.state)) throw new ScoutError("NO_SALIO", row.reason ?? REFUSED);
    // Already tapped: whatever it is doing, it does it once.
    if (row && row.state !== "opened") return null; if (past && ["queued", "sending", "sent"].includes(past.result)) return null; if (row && row.text_sha === scoutSha(text) && lead.state === "aprobado") return null;
    const traffic = await readScoutTraffic(c, owner, at), stop = obstacle(lead.draft?.stale && lead.draft.text !== text ? { ...lead, draft: { ...lead.draft, stale: null } } : lead, own.stopped, at) ?? scoutTextProblem(lead, text) ?? (lead.partner ? null : listProblem(lead, text, await store.agendaIn(c, owner), at)) ?? scoutWordsConsent(text, own.words_json, lead.ask_summary, input.words_ok === true) ?? brake(lead, way, traffic); if (stop) throw stop;
    // The exact words on his screen: the latest text, or the ones he has just changed, which are kept first. That version is what goes out.
    store.fresh(lead, input.draft_version); let version = lead.draft?.version ?? 0; if (lead.draft?.text !== text) version = await store.addDraft(c, lead, text, true, at);
    if (await saidNo(c, store, owner, own.salt, lead)) throw new ScoutError("BAJA", GOODBYE);
    if (lead.state === "encontrado") await store.move(c, lead, "aprobado", "dueno", at); if (past?.result === "opened") await c.query("DELETE FROM scout_sends WHERE id = $1", [past.id]);
    // A minute between two on the same site, so he can tap one after another and they do not leave all together.
    const site = siteOf(lead, way), last = way === "asistido" || way === "cola" ? 0 : (traffic.last[site] ?? 0) + SCOUT_BRAKES.secondsBetween * 1000;
    await c.query("INSERT INTO scout_sends(id, owner_user_id, lead_id, mode, site, group_key, text_sha, draft_version, idempotency_key, state, created_at, release_at, ended_at, address) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)", [randomUUID(), owner, id, way, site, groupOf(lead), scoutSha(text), version, input.idempotency_key, way === "asistido" ? "opened" : "queued", new Date(at), way === "asistido" ? null : new Date(Math.max(at + SCOUT_UNDO_MS, last)), way === "asistido" ? new Date(at) : null, way === "correo" ? lead.partner!.email : null]);
    return way;
  });
  const lead = await store.lead(owner, id, at), sent = lead.last_send!; return { mode: sent.mode as ScoutSendMode, result: sent.result === "sending" ? "queued" : sent.result as ScoutSent["result"], text: lead.draft?.text ?? text, open_url: addressOf(lead), undo_until: sent.result === "queued" ? sent.release_at : null, lead, already: mode === null };
}

const GOODBYE = "Pidió no recibir más. No se le escribe.";
/** The same mail, site or conversation as somebody who said no, also if he said it in another lead. */
async function saidNo(c: ScoutClient, store: ScoutStore, owner: string, salt: string, lead: ScoutLeadRow): Promise<boolean> {
  const marks = [lead.partner?.email, host(lead.partner?.website ?? null), lead.canonical_url && scoutThreadKey(lead.canonical_url)].filter((item): item is string => !!item).map(item => store.mark(salt, item));
  return (await c.query("SELECT 1 FROM scout_seen WHERE owner_user_id = $1 AND kind = 'baja' AND hash = ANY($2) LIMIT 1", [owner, marks])).rows.length > 0;
}
type Waiting = { id: string; lead_id: string; mode: ScoutSendMode; draft_version: number; text_sha: string; site: string; group_key: string; created_at: Date; release_at: Date; approved: string | null; address: string | null };
const WAITING = "SELECT s.*, d.text AS approved FROM scout_sends s LEFT JOIN scout_drafts d ON d.lead_id = s.lead_id AND d.version = s.draft_version WHERE s.owner_user_id = $1 AND s.state = 'queued'";
/** Ends a waiting one that did not go out: the lead goes back to the top of his list, with the reason, and needs a new tap. */
async function giveBack(c: ScoutClient, store: ScoutStore, owner: string, row: { id: string; lead_id: string }, from: "queued" | "sending" | "unconfirmed", state: "refused" | "failed" | "expired", reason: string, now: number): Promise<boolean> {
  // The lead first, in the same order as everybody else; then only if nobody has moved it meanwhile.
  const lead = await store.one(c, owner, row.lead_id, now, true); if (!(await c.query("UPDATE scout_sends SET state = $2, reason = $3, ended_at = $4 WHERE id = $1 AND state = $5 RETURNING id", [row.id, state, reason, new Date(now), from])).rows.length) return false;
  if (lead.state === "aprobado") await store.move(c, lead, "encontrado", "motor", now); return true;
}
/** What may no longer go out although he approved it. */
async function spoiled(c: ScoutClient, store: ScoutStore, owner: string, salt: string, row: Waiting, lead: ScoutLeadRow, now: number): Promise<string | null> {
  const stop = obstacle({ ...lead, last_send: null }, false, now); if (stop) return stop.message; if (row.approved === null || scoutSha(row.approved) !== row.text_sha) return "El texto aprobado cambió.";
  if (!lead.partner) { const closed = listProblem(lead, row.approved, await store.agendaIn(c, owner), now); if (closed) return closed.message; if (saysRelativeDay(row.approved) && scoutDay(new Date(row.created_at).getTime()) !== scoutDay(now)) return "Decía «hoy», «mañana» o algo así, y ya es otro día. Escríbelo con la fecha."; }
  if (row.mode === "correo" && (!row.address || row.address !== lead.partner?.email)) return "La dirección de correo cambió después de tu toque, así que no salió. Míralo y vuelve a enviarlo."; return await saidNo(c, store, owner, salt, lead) ? GOODBYE : null;
}
/** When this one may leave: a minute after the last on its site, and never past the day's limits, whatever it waited for. Null = now. */
async function waitFor(c: ScoutClient, owner: string, row: Waiting, now: number): Promise<Date | null> {
  const day = 86_400_000, out = (await c.query("SELECT group_key, started_at FROM scout_sends WHERE owner_user_id = $1 AND site = $2 AND started_at > $3 AND state IN ('sending','sent','unconfirmed') ORDER BY started_at", [owner, row.site, new Date(now - day)])).rows as Array<{ group_key: string; started_at: Date }>, at = (item: { started_at: Date }) => new Date(item.started_at).getTime();
  const room = (list: typeof out, most: number) => list.length >= most ? at(list[list.length - most]) + day : 0, limit = row.mode === "correo" ? SCOUT_BRAKES.mailPerDay : SCOUT_BRAKES.sitePerDay;
  const when = Math.max(out.length ? at(out.at(-1)!) + SCOUT_BRAKES.secondsBetween * 1000 : 0, room(out, limit), room(out.filter(item => item.group_key === row.group_key), SCOUT_BRAKES.groupPerDay)); return when > now ? new Date(when) : null;
}
/** An approval lasts 72 hours: after that he is asked again. What the rules, a goodbye or a change of text stopped comes back at once,
 * and what was taken and never answered is unconfirmed. */
export const expireScoutQueue = (deps: Pick<ScoutSendDeps, "owner" | "store" | "now">) => deps.store.run(async c => { const { owner, store } = deps, now = deps.now(), { salt } = await store.settings(c, owner, true); let back = 0;
  await c.query("UPDATE scout_sends SET state = 'unconfirmed', ended_at = $2 WHERE owner_user_id = $1 AND state = 'sending' AND started_at < (CASE WHEN mode = 'cola' THEN $3 ELSE $4 END)::timestamptz", [owner, new Date(now), new Date(now - 30 * 60_000), new Date(now - 3 * 60_000)]);
  for (const row of (await c.query(`${WAITING} ORDER BY s.lead_id`, [owner])).rows as Waiting[]) { const old = now - new Date(row.created_at).getTime() >= SCOUT_QUEUE_MS, bad = old ? null : await spoiled(c, store, owner, salt, row, await store.one(c, owner, row.lead_id, now), now); if (old || bad) { back++; await giveBack(c, store, owner, row, "queued", old ? "expired" : "failed", bad ?? "Pasaron 72 horas y no salió. ¿Lo mandamos todavía?", now); } }
  return back; });
/** Sends what he tapped and did not undo, by the official ways only. Each one is taken from the queue before it leaves. */
export async function releaseScoutSends(deps: ScoutSendDeps, limit = 5): Promise<number> {
  const { owner, store, env, now } = deps; await expireScoutQueue(deps); let out = 0, seen = 0;
  for (; out < limit; out++) {
    const next = await store.run(async c => { const at = now(), own = await store.settings(c, owner, true); if (own.stopped) return null; const row = (await c.query(`${WAITING} AND s.mode IN ('directo','correo') AND s.release_at <= $2 ORDER BY s.release_at, s.id LIMIT 1`, [owner, new Date(at)])).rows[0] as Waiting | undefined; if (!row) return null;
      // He may have undone or discarded it while this waited for the lead. What he was told is what counts: read again, now that nobody else can change it.
      const lead = await store.one(c, owner, row.lead_id, at, true); if (lead.last_send?.id !== row.id || lead.last_send.result !== "queued") return { row, lead, go: false as const };
      const bad = await spoiled(c, store, owner, own.salt, row, lead, at) ?? (scoutSendMode(lead, env) !== row.mode ? "Ese canal ya no está encendido." : null); if (bad) { await giveBack(c, store, owner, row, "queued", "failed", bad, at); return { row, lead, go: false as const }; }
      // After a sleep or a stop many are due at once: each one waits for its own minute and for the day's limit.
      const wait = await waitFor(c, owner, row, at); if (wait) { await c.query("UPDATE scout_sends SET release_at = $2 WHERE id = $1 AND state = 'queued'", [row.id, wait]); return { row, lead, go: false as const }; }
      const taken = (await c.query("UPDATE scout_sends SET state = 'sending', started_at = $2 WHERE id = $1 AND state = 'queued' RETURNING id", [row.id, new Date(at)])).rows.length === 1; return { row, lead, go: taken }; });
    if (!next) break; if (!next.go) { seen++; if (seen > 200) break; out--; continue; } const { row, lead } = next;
    let result: ScoutSendResult; try { result = await deps.posts[row.mode === "correo" ? "correo" : bluesky(lead) ? "bluesky" : "youtube"]({ lead, text: row.approved!, id: row.id, footer: row.mode === "correo" ? footer(env, lead) : null }); } catch { result = "unconfirmed"; }
    await store.run(async c => { const at = now(), current = await store.one(c, owner, row.lead_id, at, true); if (result === "refused") { await giveBack(c, store, owner, row, "sending", "refused", REFUSED, at); return; } await c.query("UPDATE scout_sends SET state = $2, ended_at = $3 WHERE id = $1 AND state IN ('sending','unconfirmed')", [row.id, result, new Date(at)]); if (result === "sent" && current.state === "aprobado") await store.move(c, current, "enviado", "motor", at); });
  }
  return out;
}

export type ScoutOutboxItem = { id: string; group_name: string | null; open_url: string; text: string; rules_note: string | null; approved_at: string; expires_at: string };
/** What is approved and waits to be posted with him, slowly: never more at once than the site and the group can take in a day. */
export async function scoutOutbox(deps: Pick<ScoutSendDeps, "owner" | "store" | "now">): Promise<{ stopped: boolean; items: ScoutOutboxItem[]; waiting: number }> {
  const { owner, store, now } = deps; await expireScoutQueue(deps);
  return store.run(async c => { const at = now(), { stopped, salt } = await store.settings(c, owner), rows = (await c.query(`${WAITING} AND s.mode = 'cola' ORDER BY s.created_at, s.id`, [owner])).rows as Waiting[], items: ScoutOutboxItem[] = [], site: Record<string, number> = {}, group: Record<string, number> = {};
    for (const row of (await c.query("SELECT site, group_key, count(*)::int AS n FROM scout_sends WHERE owner_user_id = $1 AND (state IN ('sending','unconfirmed') OR (state IN ('sent','opened') AND ended_at > $2)) AND COALESCE(ended_at, started_at, created_at) > $2 GROUP BY 1, 2", [owner, new Date(at - 86_400_000)])).rows) { site[row.site] = (site[row.site] ?? 0) + row.n; group[row.site + row.group_key] = row.n; }
    for (const row of rows) { const lead = await store.one(c, owner, row.lead_id, at), key = row.site + row.group_key; if (stopped || new Date(row.release_at).getTime() > at || (site[row.site] ?? 0) >= SCOUT_BRAKES.sitePerDay || (group[key] ?? 0) >= SCOUT_BRAKES.groupPerDay || await spoiled(c, store, owner, salt, row, lead, at)) continue; site[row.site] = (site[row.site] ?? 0) + 1; group[key] = (group[key] ?? 0) + 1;
      items.push({ id: row.lead_id, group_name: lead.group_name, open_url: lead.canonical_url!, text: row.approved!, rules_note: lead.rules_note, approved_at: new Date(row.created_at).toISOString(), expires_at: new Date(new Date(row.created_at).getTime() + SCOUT_QUEUE_MS).toISOString() }); }
    return { stopped, items, waiting: rows.length }; });
}
/** What happened with one of the queue. "started" takes it, before the page is touched: from then on, without an answer, nobody knows if it went out and it is not offered again. */
export async function scoutOutcome(deps: Pick<ScoutSendDeps, "owner" | "store" | "now">, id: string, result: "started" | "sent" | "failed" | "unconfirmed", reason: string | null): Promise<{ lead: ScoutLeadRow; text: string | null; already: boolean }> {
  const { owner, store, now } = deps; await expireScoutQueue(deps); const offered = result === "started" ? (await scoutOutbox(deps)).items.some(item => item.id === id.toLowerCase()) : true;
  const done = await store.run(async c => { const at = now(), own = await store.settings(c, owner, true), lead = await store.one(c, owner, id, at, true), past = lead.last_send; if (past?.mode !== "cola") throw new ScoutError("NO_EN_COLA", "Ese lead no está en la cola.");
    if (past.result === result) return { text: null, already: true }; const row = (await c.query(`SELECT s.*, d.text AS approved FROM scout_sends s LEFT JOIN scout_drafts d ON d.lead_id = s.lead_id AND d.version = s.draft_version WHERE s.id = $1`, [past.id])).rows[0] as Waiting;
    if (result === "started") { if (past.result !== "queued" || !offered || own.stopped || await spoiled(c, store, owner, own.salt, row, lead, at)) throw new ScoutError("NO_TOCA", "Ese no se puede publicar ahora."); if (!(await c.query("UPDATE scout_sends SET state = 'sending', started_at = $2 WHERE id = $1 AND state = 'queued' RETURNING id", [past.id, new Date(at)])).rows.length) throw new ScoutError("NO_TOCA", "Ese no se puede publicar ahora."); return { text: row.approved, already: false }; }
    // Only what was taken first has an outcome. One that was lost may still be cleared up.
    if (!["sending", "unconfirmed"].includes(past.result)) throw new ScoutError("NO_TOCA", "Primero hay que tomarlo de la cola."); if (lead.state !== "aprobado") throw new ScoutError("CAMBIO_INVALIDO", "Ese lead ya cambió.");
    if (result === "failed") await giveBack(c, store, owner, row, (await c.query("SELECT state FROM scout_sends WHERE id = $1", [row.id])).rows[0].state, "failed", redactScoutText(reason ?? "", 200) || "No se pudo publicar.", at); else { await c.query("UPDATE scout_sends SET state = $2, ended_at = $3 WHERE id = $1", [past.id, result, new Date(at)]); if (result === "sent") await store.move(c, lead, "enviado", "tanda", at); }
    return { text: null, already: false }; });
  return { ...done, lead: await store.lead(owner, id, now()) };
}
/** Small numbers for the strip: what waits, and what came back. */
export const scoutQueueCounts = (deps: Pick<ScoutSendDeps, "owner" | "store" | "now">) => deps.store.run(async c => { const row = (await c.query("SELECT count(*) FILTER (WHERE s.state IN ('queued','sending') AND s.mode = 'cola')::int AS cola, count(*) FILTER (WHERE s.state IN ('queued','sending') AND s.mode <> 'cola')::int AS saliendo, min(s.created_at) FILTER (WHERE s.state = 'queued') AS oldest FROM scout_sends s WHERE s.owner_user_id = $1", [deps.owner])).rows[0]; return { waiting: row.cola as number, leaving: row.saliendo as number, expires_at: row.oldest ? new Date(new Date(row.oldest).getTime() + SCOUT_QUEUE_MS).toISOString() : null }; });
/** The next one that may leave by itself, so that this server lets it out at its minute while it is awake. */
export const nextScoutRelease = (deps: Pick<ScoutSendDeps, "owner" | "store">) => deps.store.run(async c => { const at = (await c.query("SELECT min(release_at) AS at FROM scout_sends WHERE owner_user_id = $1 AND state = 'queued' AND mode IN ('directo','correo')", [deps.owner])).rows[0].at; return at ? new Date(at).getTime() : null; });

import { splitConversations, type RoughAge } from "@shared/scouts-kong-people";
import type { ScoutWordRule } from "@shared/scouts-kong-words";
/** What the server of "Scouts KONG" answers, read with care: a missing number is null (not measured), never 0. */
export const SCOUT_STATES = ["encontrado", "aprobado", "enviado", "respondio", "entro_kong", "descartado"] as const;
export type ScoutState = typeof SCOUT_STATES[number];
export type ScoutRules = "allowed" | "forbidden" | "unknown";
export type ScoutLead = {
  id: string; source: string; url: string | null; group: string; rules: ScoutRules; rulesNote: string; ask: string; language: string; trip: string; party: string;
  state: ScoutState; discardReason: string; foundAt: string | null; draft: { text: string; version: number | null } | null; draftMissing: string; joinedBy: string; undoTo: ScoutState | null;
  /** `directo` and `correo` really send; `cola` waits to be posted with him in front; `asistido`, he copies and posts it himself. */ send: { mode: "directo" | "correo" | "cola" | "asistido"; /** The server's own words for the button. */ label: string; queued: boolean; /** His last tap ended without going out: the next one is a new one. */ over: boolean; undoUntil: string | null; ready: boolean; why: string; footer: string; subject: string; max: number | null }; unconfirmed: boolean; /** It came back: why, in plain words. */ attention: string | null;
  /** A business that brings groups, with its public data. */ partner: { name: string; website: string | null; contact: string | null; email: string; /** Its site was already looked at for an address. */ looked: boolean; checked: string } | null;
  /** With a date and something in KONG for it, without a date, or with a date for which KONG has nothing yet. */ bucket: "lista" | "fecha" | "espera" | "edad"; /** When it was written; null = nobody knows. */ posted: string | null; /** Only about. */ postedAbout: boolean; /** What KONG has for those dates. */ nights: { title: string; venue: string; day: string; list: string }[];
};
/** One text to paste in one group of Facebook, today. */
export type ScoutGroupPost = { key: string; name: string; url: string; rule: string; text: string; done: boolean };
export type ScoutSource = { source: string; state: string; reason: string; found: number | null };
export type ScoutSummary = {
  enabled: boolean; stopped: boolean; day: string; found: number | null; sent: number | null; replied: number | null; joined: number | null; goal: { target: number | null; why: string };
  budget: { allowed: number | null; spent: number | null; why: string }; totals: Record<ScoutState, number | null>; /** Waiting for the next round, and the ones that came back. */ outbox: number | null; attention: number | null; posted: { day: string; source: string; group: string; count: number }[] | null;
  run: { day: string; startedAt: string | null; finishedAt: string | null; state: string; sources: ScoutSource[] } | null;
  /** How many wait in each list. */ lists: { fecha: number; espera: number; edad: number; negocio: number; /** Businesses that he sent away together and are still kept. */ away: number }; sources: { id: string; label: string; on: boolean; steps: { text: string; url: string; detail: string }[] }[];
};
export type ScoutPage = { leads: ScoutLead[]; next: string | null; searched: boolean };
export type ScoutSite = { id: string; domain: string; why: string; terms: string; robots: string; state: string };
export type ScoutLearned = { today: string[]; rows: { dimension: string; value: string; score: number; counts: Record<string, unknown> }[]; sites: ScoutSite[] };

type Raw = Record<string, unknown>;
const raw = (value: unknown): Raw => value && typeof value === "object" && !Array.isArray(value) ? value as Raw : {};
const list = (value: unknown) => Array.isArray(value) ? value : [];
const text = (value: unknown) => typeof value === "string" ? value.trim() : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
const count = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
const stateOf = (value: unknown) => SCOUT_STATES.find(state => state === value) ?? null;

/** Only plain web links; one that hides another address behind a user name is refused. */
export function safeLink(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try { const url = new URL(value.trim()); return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.href : null; } catch { return null; }
}
export const linkHost = (url: string) => new URL(url).hostname.replace(/^www\./, "");

export function readLead(value: unknown): ScoutLead | null {
  const row = raw(value), id = text(row.id), state = stateOf(row.state); if (!id || !state) return null;
  const draft = raw(row.draft), draftText = typeof draft.text === "string" ? draft.text : "", rules = row.rules_state, send = raw(row.send), mode = send.mode === "directo" || send.mode === "correo" || send.mode === "cola" ? send.mode : "asistido", partner = raw(row.partner);
  return { id, state, source: text(row.source), url: safeLink(send.open_url) ?? safeLink(row.canonical_url), group: text(row.group_name), rules: rules === "allowed" || rules === "forbidden" ? rules : "unknown", rulesNote: text(row.rules_note),
    ask: text(row.ask_summary), language: text(row.language), trip: text(row.trip_when), party: text(row.party_size), discardReason: text(row.discard_reason), foundAt: text(row.found_at) || null,
    draft: draftText.trim() ? { text: draftText, version: count(draft.version) } : null, draftMissing: text(row.draft_missing), joinedBy: text(row.joined_by), undoTo: stateOf(row.undo_to),
    // A label that promises to send is never believed where nothing is sent.
    send: { mode, label: mode === "asistido" ? "Copiar y abrir" : text(send.label) || (mode === "cola" ? "Enviar (sale en la próxima tanda)" : "Enviar"), queued: raw(send.last).result === "queued", over: ["cancelled", "refused", "failed", "expired"].includes(text(raw(send.last).result)), undoUntil: text(send.undo_until) || null, ready: send.can !== false, why: text(send.why), footer: text(send.footer), subject: text(send.subject), max: count(send.max_length) }, unconfirmed: raw(send.last).result === "unconfirmed", attention: row.attention ? text(row.attention) || text(raw(row.attention).why) || "No salió y no se sabe por qué." : null,
    partner: row.kind === "aliado" ? { name: text(partner.name), website: safeLink(partner.website), contact: safeLink(partner.contact_url), email: text(partner.email), checked: text(partner.checked), looked: partner.contact_seen === true } : null,
    bucket: row.bucket === "fecha" || row.bucket === "espera" || row.bucket === "edad" ? row.bucket : "lista", posted: text(row.posted_at) || null, postedAbout: row.posted_about === true, nights: list(row.nights).map(raw).map(night => ({ title: text(night.title), venue: text(night.venue), day: text(night.day), list: text(night.list) })).filter(night => night.venue) };
}
const strange = () => new ScoutError(500, "RARO", "El servidor contestó algo que no entiendo.");
function readPage(body: Raw): ScoutPage {
  if (!Array.isArray(body.leads)) throw strange();
  return { leads: body.leads.map(readLead).filter((lead): lead is ScoutLead => !!lead), next: text(body.next_cursor) || null, searched: body.searched === true };
}
const miamiDay = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
export function readSummary(value: unknown): ScoutSummary {
  const body = raw(value), today = raw(body.today), totals = raw(body.totals), budget = raw(body.budget), goal = raw(body.goal), run = body.last_run ? raw(body.last_run) : null;
  return { enabled: body.enabled !== false, stopped: body.stopped === true, day: text(today.day) || miamiDay(), found: count(today.found), sent: count(today.sent), replied: count(today.replied), joined: count(today.joined), goal: { target: count(goal.target), why: text(goal.why) },
    budget: { allowed: count(budget.allowed_usd), spent: count(budget.spent_usd), why: text(budget.why) },
    totals: Object.fromEntries(SCOUT_STATES.map(state => [state, count(totals[state])])) as ScoutSummary["totals"], outbox: count(body.outbox) ?? count(raw(body.queue).waiting), attention: count(body.attention),
    posted: Array.isArray(body.posted) ? body.posted.map(raw).map(row => ({ day: text(row.day), source: text(row.source), group: text(row.group_name), count: count(row.count) ?? 0 })).filter(row => row.count > 0) : null,
    run: run && { day: text(run.day_miami), startedAt: text(run.started_at) || null, finishedAt: text(run.finished_at) || null, state: text(run.state), sources: list(run.sources).map(raw).map(row => ({ source: text(row.source) || "Una fuente", state: text(row.state), reason: text(row.reason), found: count(row.found) })) },
    lists: { fecha: count(raw(body.lists).fecha) ?? 0, espera: count(raw(body.lists).espera) ?? 0, edad: count(raw(body.lists).edad) ?? 0, negocio: count(raw(body.lists).negocio) ?? 0, away: count(raw(body.lists).negocios_fuera) ?? 0 }, sources: list(body.sources).map(raw).map(row => ({ id: text(row.id), label: text(row.label), on: row.on === true, steps: list(row.steps).map(raw).map(step => ({ text: text(step.text), url: safeLink(step.url) ?? "", detail: text(step.detail) })).filter(step => step.text) })) };
}
export function readLearned(value: unknown): ScoutLearned {
  const body = raw(value); if (!Array.isArray(body.rows) || !Array.isArray(body.proposals)) throw strange();
  return { today: list(body.learned).map(text).filter(Boolean),
    // Only what the server says has enough cases: with few, nothing is concluded.
    rows: body.rows.map(raw).filter(row => row.enough === true && text(row.value)).map(row => ({ dimension: text(row.dimension), value: text(row.value), score: typeof row.score === "number" ? row.score : 0, counts: raw(row.counts) })).sort((a, b) => b.score - a.score),
    sites: body.proposals.map(raw).filter(row => text(row.id) && text(row.domain)).map(row => ({ id: text(row.id), domain: text(row.domain), why: text(row.why), terms: text(row.terms_summary), robots: text(row.robots_state), state: text(row.state) })) };
}
const COUNTS = [["found", "encontrada", "encontradas"], ["sent", "enviada", "enviadas"], ["replied", "respondió", "respondieron"], ["joined", "entró", "entraron"]] as const;
export const learnedCounts = (counts: Record<string, unknown>) => COUNTS.flatMap(([key, one, many]) => { const n = count(counts[key]); return n === null ? [] : [`${n} ${n === 1 ? one : many}`]; }).join(", ");

/** What can be said about today's search: "0 new" is only said when something was really looked at. */
export function searchToday(summary: ScoutSummary) {
  const { run } = summary, today = !!run && run.day === summary.day, sources = today ? run!.sources : [], checked = sources.filter(row => row.state === "checked"), missed = sources.filter(row => row.state !== "checked");
  const found = summary.found || checked.length ? summary.found : null;
  return { today, running: today && !run!.finishedAt && run!.state !== "failed", checked, missed, found, partial: found !== null && (missed.length > 0 || !checked.length || !run!.finishedAt) };
}

/** From the third one on the same day, a group can take it as spam. */
export const MANY_IN_A_GROUP = 3;
const groupKey = (row: { source: string; group: string }) => `${row.source}|${row.group}`.toLowerCase().replace(/\s+/g, " ");
export const postedToday = (summary: ScoutSummary | undefined, lead: ScoutLead) => summary?.posted && lead.group ? summary.posted.filter(row => row.day === summary.day && groupKey(row) === groupKey(lead)).reduce((sum, row) => sum + row.count, 0) : null;

const SOURCE_NAMES: Record<string, string> = { reddit: "Reddit", facebook: "Facebook", tripadvisor: "Tripadvisor", manual: "Pegada por ti", pegado: "Pegada por ti" };
export const sourceName = (source: string) => SOURCE_NAMES[source.toLowerCase()] ?? source;
export const usd = (value: number) => `$${value.toFixed(2).replace(".", ",")}`;
export const plain = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** The same list as the server, from the same file. */
export { scoutWordsToConfirm, saysKongIsMine, type ScoutWordRule } from "@shared/scouts-kong-words";

/** One conversation per block, split by a line of dashes; the first lines may say the link, the group, the person and whether the rules were read. */
export type PastedBlock = { raw: string; problem: string; body: { text: string; url?: string; group_name?: string; person?: string; rules?: "allowed" | "forbidden" } };
export function readPasted(words: string): PastedBlock[] {
  return splitConversations(words).map(block => {
    // The link may come after what was written: it is the same as at the top.
    const given = block.split(/\r?\n/), last = given.length > 1 && /^\s*https?:\/\/\S+\s*$/i.test(given[given.length - 1]) && !given.slice(0, -1).some(line => /^\s*(?:(?:enlace|link)\s*:|https?:\/\/\S+\s*$)/i.test(line)), lines = last ? [given[given.length - 1], ...given.slice(0, -1)] : given, body: PastedBlock["body"] = { text: "" }; let problem = "", at = 0;
    for (; at < lines.length; at++) {
      const line = lines[at].trim(), named = /^(enlace|link|grupo|persona|reglas)\s*:\s*(.*)$/i.exec(line), bare = !named && /^https?:\/\/\S+$/i.test(line) && !body.url;
      if (!line) continue; if (!named && !bare) break;
      const name = bare ? "enlace" : plain(named![1]), value = bare ? line : named![2].trim(); if (!value) continue;
      if (name === "enlace" || name === "link") { const url = safeLink(value); if (url) body.url = url; else problem = "Ese enlace no sirve: tiene que empezar por https://"; }
      else if (name === "grupo") body.group_name = value; else if (name === "persona") body.person = value;
      else if (/^(si\b|deja|permite)/.test(plain(value))) body.rules = "allowed"; else if (/^(no\b|prohibe)/.test(plain(value))) body.rules = "forbidden"; else problem = "En “Reglas” escribe solo sí o no.";
    }
    body.text = lines.slice(at).join("\n").trim(); return { raw: block, body, problem: problem || (body.text ? "" : "Falta lo que escribió la persona.") };
  });
}

export class ScoutError extends Error {
  readonly status: number; readonly code: string; readonly lead: ScoutLead | null;
  constructor(status: number, code: string, message: string, lead: ScoutLead | null = null) { super(message); this.status = status; this.code = code; this.lead = lead; }
  /** Nobody knows whether the change was saved: no answer, or the server broke without saying why. */
  get unsure() { return this.status === 0 || (this.status >= 500 && !["APAGADO", "SIN_CUPO", "FALTA_FICHA", "NO_SALIO", "FALTA_FIRMA"].includes(this.code)); }
}
export const sayError = (error: unknown) => error instanceof ScoutError ? `${error.message}${error.unsure ? " No sé si se guardó; puedes intentarlo otra vez." : ""}` : "No se pudo.";
async function call(path: string, body?: unknown, signal?: AbortSignal, patience = 20_000): Promise<Raw> {
  const stop = new AbortController(), quit = () => stop.abort(), timer = setTimeout(quit, patience); signal?.addEventListener("abort", quit);
  try {
    let response: Response, answer: Raw;
    try {
      // keepalive: the phone may jump to the conversation while this is still going out.
      response = await fetch(`/api/scouts/${path}`, { credentials: "same-origin", signal: stop.signal, ...(body === undefined ? {} : { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
      answer = raw(await response.json().catch(error => { if (error instanceof SyntaxError) return null; throw error; }));
    } catch { throw new ScoutError(0, "SIN_CONEXION", "No hubo respuesta. Revisa tu conexión."); }
    if (response.ok && answer.ok === true) return answer;
    if (response.status === 401) throw new ScoutError(401, "SESION", "Tu sesión se cerró. Recarga la página y entra otra vez.");
    throw new ScoutError(response.ok ? 500 : response.status, text(answer.code), text(answer.message) || (response.status === 404 ? "El servidor de los scouts todavía no está encendido aquí." : "El servidor no pudo contestar."), readLead(answer.lead));
  } finally { clearTimeout(timer); signal?.removeEventListener("abort", quit); }
}
async function change(path: string, body: unknown, patience?: number) {
  const answer = await call(path, body, undefined, patience), lead = readLead(answer.lead); if (!lead) throw strange();
  return { lead, existing: answer.existing === true, result: text(answer.result) };
}
/** The answer the owner had in front: the server refuses the change if another device wrote a newer one. */
const seen = (lead: ScoutLead) => lead.draft?.version == null ? {} : { version: lead.draft.version };
const at = (lead: ScoutLead) => `leads/${encodeURIComponent(lead.id)}`;
export const scoutsApi = {
  /** Is it on in this server? The office shows its button only then. */
  enabled: async (signal?: AbortSignal) => (await call("enabled", undefined, signal)).enabled === true,
  summary: async (signal?: AbortSignal) => readSummary(await call("summary", undefined, signal)),
  leads: async (state: ScoutState | "fecha" | "edad" | null, q: string, cursor: string | null, signal?: AbortSignal) => {
    const query = new URLSearchParams(); if (state) query.set("state", state === "fecha" || state === "edad" ? "encontrado" : state); if (state === "fecha" || state === "edad") query.set("list", state); if (q) query.set("q", q); if (cursor) query.set("cursor", cursor); const tail = query.toString();
    return readPage(await call(`leads${tail ? `?${tail}` : ""}`, undefined, signal));
  },
  attention: async (signal?: AbortSignal) => readPage(await call("leads?attention=1", undefined, signal)).leads.filter(lead => lead.attention !== null || lead.unconfirmed),
  learned: async (signal?: AbortSignal) => readLearned(await call("learning", undefined, signal)),
  restorePartners: async () => count((await call("partners/discard", { undo: true }, undefined, 60_000)).restored) ?? 0,
  discardPartners: async () => count((await call("partners/discard", {}, undefined, 60_000)).discarded) ?? 0,
  posts: async (signal?: AbortSignal): Promise<{ posts: ScoutGroupPost[]; why: string }> => { const body = await call("posts", undefined, signal, 30_000); return { posts: list(body.posts).map(raw).flatMap(row => { const url = safeLink(row.url); return url && text(row.key) && text(row.text) ? [{ key: text(row.key), name: text(row.name) || "Grupo", url, rule: text(row.rule), text: text(row.text), done: row.done === true }] : []; }), why: text(body.why) || "Hoy no hay nada para publicar." }; },
  markPost: async (key: string, done: boolean) => { await call("posts", { key, done }, undefined, 30_000); },
  facts: async (signal?: AbortSignal): Promise<{ facts: string[]; words: ScoutWordRule[] }> => { const body = await call("facts", undefined, signal);
    return { facts: list(body.facts).map(text).filter(Boolean), words: list(body.words).map(raw).map(row => ({ never: list(row.never).map(text).filter(Boolean), say: { en: text(raw(row.say).en), es: text(raw(row.say).es) } })).filter(row => row.never.length) }; },
  saveWords: async (words: ScoutWordRule[]) => { await call("words", { words }); },
  saveFacts: async (facts: string[]) => { await call("facts", { facts }); },
  decide: async (id: string, approve: boolean) => { await call(`sources/${encodeURIComponent(id)}/decision`, { approve }); },
  stop: async (stopped: boolean) => { if ((await call("stop", { stopped })).stopped !== stopped) throw strange(); },
  paste: (body: PastedBlock["body"]) => change("leads", body),
  rules: (lead: ScoutLead, state: "allowed" | "forbidden") => change(`${at(lead)}/rules`, { state }),
  /** About when was it written? Nobody is written to without that. */
  age: (lead: ScoutLead, said: RoughAge) => change(`${at(lead)}/age`, { said }),
  write: (lead: ScoutLead) => change(`${at(lead)}/draft`, { generate: true }, 130_000),
  draft: (lead: ScoutLead, draft: string) => change(`${at(lead)}/draft`, { text: draft, ...seen(lead) }),
  state: (lead: ScoutLead, to: ScoutState, reason?: string, agreed = false) => change(`${at(lead)}/state`, { to, ...(reason ? { reason } : {}), ...(agreed ? { words_ok: true } : {}), ...seen(lead) }),
  /** That person is never proposed again. */
  optout: (lead: ScoutLead) => change(`${at(lead)}/optout`, {}),
  /** Takes back what has not gone out yet. */
  undo: (lead: ScoutLead) => change(`${at(lead)}/undo`, {}),
  /** One tap, one person, exactly this text. The server waits ten seconds before it leaves. `copy`: he posts it himself. */
  send: (lead: ScoutLead, words: string, base: number | null, key: string, copy = false, agreed = false) => change(`${at(lead)}/send`, { text: words, draft_version: base ?? 0, idempotency_key: key, ...(copy ? { copy: true } : {}), ...(agreed ? { words_ok: true } : {}) }),
};

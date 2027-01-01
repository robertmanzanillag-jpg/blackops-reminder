// The web door of "Scouts KONG", for the owner signed in and nobody else. Everything it gives or changes is his own.
import { scoutWordsProblem } from "@shared/scouts-kong-words";
import { randomUUID } from "node:crypto";
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { canonicalScoutUrl, detectScoutLanguage, isScoutState, mentionsMinors, redactScoutText, scoutDay, SCOUT_GOAL, type ScoutSourceResult } from "@shared/scouts-kong";
import { isAllowedRequestOrigin } from "./request-origin";
import { configuredScouts, scoutDayStart, scoutDraftMissing, readScoutTeam, scoutsEnabled, writeScoutDraft, type ScoutDeps } from "./scouts-kong";
import { readScoutLearning, scoutLessonLines, scoutStyle } from "./scouts-kong-learning";
import { ScoutMoneyError } from "./scouts-kong-money";
import { configuredScoutPosts, expireScoutQueue, readScoutTraffic, releaseScoutSends, scoutOutbox, scoutOutcome, scoutQueueCounts, scoutSendView, scoutTextProblem, scoutWordsConsent, nextScoutRelease, sendScoutLead, type ScoutPost, type ScoutTraffic } from "./scouts-kong-send";
import { SCOUT_SOURCES, scoutSiteBlocked } from "./scouts-kong-sources";
import { parseScoutGroups, ScoutError, type NewScoutLead, type ScoutLeadRow } from "./scouts-kong-store";
import { getAuthenticatedCurrentUserId, getSystemUserId } from "./user-context";

const optional = (max: number) => z.string().trim().max(max).nullish().transform(value => value || null);
const mail = z.string().trim().toLowerCase().max(200).email().nullish().or(z.literal("").transform(() => null));
const pasted = z.object({ kind: z.enum(["persona", "aliado"]).default("persona"), url: optional(1500), text: z.string().trim().min(3).max(8000), group_name: optional(200), rules: z.enum(["allowed", "forbidden"]).nullish(), person: optional(200), name: optional(120), email: mail, contact_url: optional(1500) });
const many = z.union([z.object({ items: z.array(z.unknown()).min(1).max(50) }), z.object({ bulk: z.string().min(3).max(200_000) })]);
/** Each conversation apart, by a line of three dashes. Its link, if it has one, is the first that appears. */
export const splitScoutPaste = (bulk: string) => bulk.split(/^\s*-{3,}\s*$/m).map(text => text.trim()).filter(Boolean).map(text => ({ text, url: /https?:\/\/[^\s<>"')]+/.exec(text)?.[0] ?? null }));
function pastedLead(item: z.infer<typeof pasted>, day: string): NewScoutLead {
  if (mentionsMinors(item.text)) throw new ScoutError("MENORES", "Parece que habla de menores. Ese no se guarda.", 400);
  const url = item.url ? canonicalScoutUrl(item.url) : null; if (item.url && !url) throw new ScoutError("ENLACE_INVALIDO", "Ese enlace no es una dirección web.", 400);
  const ask = redactScoutText(item.text, 400); if (ask.length < 3) throw new ScoutError("TEXTO_VACIO", "No queda texto después de quitar teléfonos, correos y enlaces.", 400);
  if (item.kind === "aliado") {
    if (!url || !item.name) throw new ScoutError("FALTA_NEGOCIO", "Un aliado necesita nombre y página web.", 400); const contact = item.contact_url ? canonicalScoutUrl(item.contact_url) : null;
    if (scoutSiteBlocked(new URL(url).hostname)) throw new ScoutError("ENLACE_INVALIDO", "Pon la web propia del negocio, no su página en una red social.", 400);
    return { kind: "aliado", source: "pegado", url, group_name: item.name, rules_state: "allowed", rules_note: "Es un negocio: se le escribe por su contacto público.", language: "en", ask_summary: ask, trip_when: null, party_size: null, fit_score: 80, person: null, traits: { fuente: "pegado", viaje: "aliado" }, partner: { name: item.name, website: url, contact_url: contact, email: item.email ?? null, checked: "sin_comprobar" } };
  }
  return { kind: "persona", source: "pegado", url, group_name: item.group_name, rules_state: item.rules ?? "unknown", rules_note: item.rules ? `Las leyó Robert el ${day}.` : "Nadie ha leído las reglas de ese grupo.", language: detectScoutLanguage(item.text), ask_summary: ask, trip_when: null, party_size: null, fit_score: 80, person: item.person ? `${url ? new URL(url).hostname : "pegado"}:${item.person}` : null, traits: { fuente: "pegado", ...(item.group_name ? { grupo: item.group_name } : {}) } };
}
const DIMENSION: Record<string, string> = { fuente: "source", grupo: "group", frase: "phrase", idioma: "language", ciudad: "origin", viaje: "trip" };

export function registerScoutsKongRoutes(app: Pick<Express, "get" | "post">, options: { env?: NodeJS.ProcessEnv; deps?: () => Promise<ScoutDeps>; owner?: (req: Request) => string | null; posts?: Record<"correo" | "youtube" | "bluesky", ScoutPost>; allowedOrigin?: (req: Request) => boolean } = {}) {
  const env = options.env ?? process.env, open = options.deps ?? (() => configuredScouts(env)); let made: Promise<ScoutDeps> | null = null; const deps = () => made ??= open().catch(error => { made = null; throw error; });
  const owner = options.owner ?? ((req: Request) => { const id = getAuthenticatedCurrentUserId(req); return id && id === getSystemUserId() ? id : null; }), same = options.allowedOrigin ?? ((req: Request) => { const origin = req.get("origin"); return !!origin && isAllowedRequestOrigin({ protocol: req.protocol, host: req.get("host") }, origin); });
  type Ready = { d: ScoutDeps; now: number; view: (lead: ScoutLeadRow) => Promise<Record<string, unknown>>; all: (leads: ScoutLeadRow[]) => Promise<Record<string, unknown>[]> };
  const door = (method: "get" | "post", path: string, work: (req: Request, ready: Ready) => Promise<Record<string, unknown>>) => app[method](path, async (req: Request, res: Response) => {
    res.set("Cache-Control", "no-store"); const no = (status: number, code: string, message: string, more: Record<string, unknown> = {}) => res.status(status).json({ ok: false, code, message, ...more });
    if (!owner(req)) return no(403, "SOLO_DUENO", "Solo el dueño puede ver esto.");
    if (!scoutsEnabled(env)) return no(503, "APAGADO", "Scouts KONG está apagado en este servidor.");
    // A tap in this app and not in a page that somebody else made.
    if (method === "post" && (!same(req) || !req.is("application/json"))) return no(403, "ORIGEN", "Ese pedido no vino de la oficina.");
    try {
      const d = await deps(), now = d.now(); if (owner(req) !== d.owner) return no(403, "SOLO_DUENO", "Solo el dueño puede ver esto.");
      const all: Ready["all"] = async leads => { const [stopped, facts, words, traffic] = await Promise.all([d.store.stopped(d.owner), d.store.facts(d.owner), d.store.words(d.owner), d.store.run(c => readScoutTraffic(c, d.owner, now)) as Promise<ScoutTraffic>]);
        return leads.map(({ owner_user_id: _owner, last_send: _send, opted_out: _out, ...lead }, index) => ({ ...lead, attention: lead.attention && { why: lead.attention, at: _send!.ended_at ?? _send!.at }, send: scoutSendView(leads[index], env, stopped, traffic), draft_missing: scoutDraftMissing(leads[index], facts, words) })); };
      return res.json({ ok: true, ...await work(req, { d, now, all, view: async lead => (await all([lead]))[0] }) });
    } catch (error) {
      if (error instanceof ScoutError) { let lead: unknown; if (error.status === 409 && typeof req.params.id === "string") try { const d = await deps(); const row = await d.store.lead(d.owner, req.params.id, d.now()), stopped = await d.store.stopped(d.owner), traffic = await d.store.run(c => readScoutTraffic(c, d.owner, d.now())); const { owner_user_id: _o, last_send: _s, opted_out: _b, ...rest } = row; lead = { ...rest, attention: rest.attention && { why: rest.attention, at: _s!.ended_at ?? _s!.at }, send: scoutSendView(row, env, stopped, traffic), draft_missing: row.draft ? null : row.draft_held }; } catch { /* the answer is enough without it */ } return no(error.status, error.code, error.message, lead ? { lead } : {}); }
      if (error instanceof ScoutMoneyError) return no(409, error.code === "NO_MONEY" ? "SIN_CUPO" : "NO_SALIO", `No se pudo escribir: ${error.message}.`);
      if (error instanceof z.ZodError) return no(400, "DATOS_INVALIDOS", "Falta algo o no tiene la forma correcta.");
      return no(503, "NO_DISPONIBLE", "No pude leer o guardar ahora. Prueba otra vez.");
    }
  });
  /** For the office's button, also while the scouts are off. Says nothing else. */
  app.get("/api/scouts/enabled", (req: Request, res: Response) => { res.set("Cache-Control", "no-store"); if (!owner(req)) return void res.status(403).json({ ok: false, code: "SOLO_DUENO" }); res.json({ ok: true, enabled: scoutsEnabled(env) }); });
  const id = (req: Request) => String(req.params.id), version = z.number().int().min(0).optional();

  door("get", "/api/scouts/summary", async (_req, { d, now }) => {
    void release(d); await expireScoutQueue(d); const queue = await scoutQueueCounts(d), attention = (await d.store.leads(d.owner, { attention: true, limit: 100 }, now)).leads.length;
    const [totals, runs, stopped, counts, money, posted] = await Promise.all([d.store.totals(d.owner), d.store.runs(d.owner, "last"), d.store.stopped(d.owner), d.store.counts(d.owner, scoutDayStart(now), now + 1), d.money.budget(), d.store.posted(d.owner, now)]), run = runs[0] ?? null;
    const last = run && { day_miami: run.day, started_at: run.started_at, finished_at: run.finished_at, state: run.state, sources: run.sources as ScoutSourceResult[] };
    return { enabled: true, stopped, queue, outbox: queue.waiting, attention, today: { day: scoutDay(now), found: counts.found, people: counts.people, partners: counts.partners, sent: counts.sent, replied: counts.replied, joined: counts.joined }, goal: { target: SCOUT_GOAL, found: counts.found }, totals, last_run: last, posted,
      budget: { allowed_usd: money.allowedMicroUsd / 1e6, spent_usd: money.spentMicroUsd / 1e6, why: money.why, code: money.code }, sources: SCOUT_SOURCES.map(source => ({ id: source.id, label: source.label, on: source.off(env) === null, why: source.off(env) })),
      report: run?.progress.report ? { day: run.day, text: run.progress.report.text, state: run.progress.delivery?.state ?? "not_sent" } : null, team: await readScoutTeam(d.store, d.owner, now) };
  });
  door("get", "/api/scouts/leads", async (req, { d, now, all }) => { const state = req.query.state || undefined, q = typeof req.query.q === "string" ? req.query.q.trim() : ""; if (state !== undefined && !isScoutState(state)) throw new ScoutError("ESTADO_INVALIDO", "Ese estado no existe.", 400); await expireScoutQueue(d); const page = await d.store.leads(d.owner, { state, q, attention: req.query.attention === "1" || undefined, cursor: typeof req.query.cursor === "string" && req.query.cursor ? req.query.cursor : undefined }, now); return { leads: await all(page.leads), next_cursor: page.next, ...(q ? { searched: true } : {}) }; });
  door("post", "/api/scouts/leads", async (req, { d, now, view, all }) => {
    const save = async (raw: unknown) => { const lead = pastedLead(pasted.parse(raw), scoutDay(now)), saved = await d.store.addLead(d.owner, lead, now), known = saved.id ?? saved.existing; if (!known) throw new ScoutError(saved.why === "grupo" ? "GRUPO_EXCLUIDO" : saved.why === "persona" ? "MISMA_PERSONA" : "YA_VISTO", saved.why === "grupo" ? "Ese grupo no acepta páginas de negocio o es solo para mujeres. No se escribe ahí." : saved.why === "persona" ? "A esa persona ya la tienes en otro lead." : "Esa conversación ya pasó por aquí."); return { lead: await d.store.lead(d.owner, known, now), existing: !saved.id }; };
    const bulk = many.safeParse(req.body); if (!bulk.success) { const { lead, existing } = await save(req.body); return { lead: await view(lead), ...(existing ? { existing } : {}) }; }
    const items = "items" in bulk.data ? bulk.data.items : splitScoutPaste(bulk.data.bulk); if (items.length > 50) throw new ScoutError("DEMASIADAS", "Pega como mucho 50 de una vez.", 400);
    const results: Record<string, unknown>[] = [], leads: ScoutLeadRow[] = [];
    for (const item of items) try { const { lead, existing } = await save(item); leads.push(lead); results.push({ ok: true, id: lead.id, ...(existing ? { existing } : {}) }); } catch (error) { if (!(error instanceof ScoutError) && !(error instanceof z.ZodError)) throw error; results.push({ ok: false, code: error instanceof ScoutError ? error.code : "DATOS_INVALIDOS", message: error instanceof ScoutError ? error.message : "A esta le falta algo." }); }
    return { leads: await all(leads), results };
  });
  door("post", "/api/scouts/leads/:id/draft", async (req, { d, now, view }) => {
    const input = z.union([z.object({ generate: z.literal(true) }), z.object({ text: z.string().trim().min(1).max(3000), version })]).parse(req.body);
    if ("text" in input) return { lead: await view(await d.store.saveDraft(d.owner, id(req), input.text, input.version, now)) };
    const lead = await d.store.lead(d.owner, id(req), now); if (!lead.draft) { if (await d.store.stopped(d.owner)) throw new ScoutError("PARADO", "Todo está parado. Quita la parada para seguir."); if (lead.state !== "encontrado") throw new ScoutError("CAMBIO_INVALIDO", "Ese lead ya no espera un texto."); try { await writeScoutDraft(d, lead); } catch (error) { if (!(error instanceof ScoutMoneyError) || error.code !== "NO_KEY") throw error; await d.store.askDraft(d.owner, lead.id, now); } }
    return { lead: await view(await d.store.lead(d.owner, id(req), d.now())) };
  });
  door("post", "/api/scouts/leads/:id/state", async (req, { d, now, view }) => {
    const input = z.object({ to: z.string(), reason: z.string().max(500).nullish(), version, words_ok: z.boolean().optional() }).parse(req.body), words = await d.store.words(d.owner); if (!isScoutState(input.to)) throw new ScoutError("ESTADO_INVALIDO", "Ese estado no existe.", 400);
    return { lead: await view(await d.store.changeState(d.owner, id(req), input.to, { reason: input.reason ?? undefined, version: input.version, check: lead => { if (input.to !== "aprobado") return; if (lead.rules_state !== "allowed") throw new ScoutError(lead.rules_state === "forbidden" ? "REGLAS_PROHIBEN" : "REGLAS_SIN_LEER", lead.rules_state === "forbidden" ? "Las reglas de ese grupo no dejan hablar de un negocio propio." : "Primero di si las reglas del grupo lo permiten."); const text = lead.draft?.text ?? "", problem = scoutTextProblem(lead, text) ?? scoutWordsConsent(text, words, lead.ask_summary, input.words_ok === true); if (problem) throw problem; } }, now)) };
  });
  // The ten seconds are counted here and written in the database: closing the page changes nothing. If this server sleeps in them, the next
  // request of the screen or the office's clock lets it out.
  const posts = options.posts ?? configuredScoutPosts(env), deps0 = (d: ScoutDeps) => ({ owner: d.owner, store: d.store, env, now: d.now, posts }); let alarm: ReturnType<typeof setTimeout> | null = null;
  const release = async (d: ScoutDeps): Promise<void> => { try { await releaseScoutSends(deps0(d)); const next = await nextScoutRelease(d); if (next !== null && next - d.now() < 30 * 60_000) later(d, next); } catch { /* the next visit tries again */ } };
  // One alarm, for the first that is due; letting it out sets the next.
  const later = (d: ScoutDeps, until: number) => { if (alarm) clearTimeout(alarm); alarm = setTimeout(() => { alarm = null; void release(d); }, Math.max(0, until - d.now()) + 50); alarm.unref(); };
  door("post", "/api/scouts/leads/:id/send", async (req, { d, view }) => { const input = z.object({ text: z.string().min(1).max(3000), draft_version: z.number().int().min(0), idempotency_key: z.string().min(8).max(200), copy: z.boolean().optional(), words_ok: z.boolean().optional() }).parse(req.body), { lead, already, ...sent } = await sendScoutLead({ owner: d.owner, store: d.store, env, now: d.now }, id(req), input); if (sent.mode !== "cola" && sent.undo_until) { const next = await nextScoutRelease(d); if (next !== null) later(d, next); } return { ...sent, lead: await view(lead), ...(already ? { already } : {}) }; });
  door("post", "/api/scouts/leads/:id/undo", async (req, { d, now, view }) => ({ lead: await view(await d.store.undoSend(d.owner, id(req), now)) }));
  door("get", "/api/scouts/outbox", async (_req, { d }) => { void release(d); const outbox = await scoutOutbox(d); return { ...outbox, queue: await scoutQueueCounts(d) }; });
  door("post", "/api/scouts/leads/:id/outcome", async (req, { d, view }) => { const input = z.object({ result: z.enum(["started", "sent", "failed", "unconfirmed"]), reason: z.string().max(500).nullish() }).parse(req.body), done = await scoutOutcome(d, id(req), input.result, input.reason ?? null); return { lead: await view(done.lead), ...(done.text !== null ? { text: done.text } : {}), ...(done.already ? { already: true } : {}) }; });
  door("post", "/api/scouts/leads/:id/rules", async (req, { d, now, view }) => ({ lead: await view(await d.store.setRules(d.owner, id(req), z.object({ state: z.enum(["allowed", "forbidden"]) }).parse(req.body).state, now, scoutDay(now))) }));
  door("post", "/api/scouts/leads/:id/optout", async (req, { d, now, view }) => ({ lead: await view(await d.store.optOut(d.owner, id(req), now)) }));
  door("post", "/api/scouts/leads/:id/partner", async (req, { d, now, view }) => { const input = z.object({ email: mail, contact_url: optional(1500) }).partial().parse(req.body), contact = input.contact_url ? canonicalScoutUrl(input.contact_url) : input.contact_url; if (input.contact_url && !contact) throw new ScoutError("ENLACE_INVALIDO", "Ese enlace no es una dirección web.", 400); return { lead: await view(await d.store.setPartner(d.owner, id(req), { /* he decided: the machine does not fill it any more */ seen: true, ...("email" in req.body ? { email: input.email ?? null } : {}), ...("contact_url" in req.body ? { contact_url: contact ?? null } : {}) }, now)) }; });
  door("post", "/api/scouts/stop", async (req, { d }) => ({ stopped: await d.store.setStopped(d.owner, z.object({ stopped: z.boolean() }).parse(req.body).stopped) }));
  /** The rules of his groups: his data, never in the code. `table` = the same table as in the private file. */
  door("get", "/api/scouts/groups", async (_req, { d }) => ({ groups: await d.store.groups(d.owner) }));
  door("post", "/api/scouts/groups", async (req, { d, now }) => { const groups = parseScoutGroups(z.object({ table: z.string().min(10).max(100_000) }).parse(req.body).table); if (!groups.length) throw new ScoutError("TABLA_VACIA", "No encontré ningún grupo en esa tabla.", 400); return { saved: await d.store.setGroups(d.owner, groups, now), groups: await d.store.groups(d.owner) }; });
  door("get", "/api/scouts/facts", async (_req, { d }) => ({ facts: await d.store.facts(d.owner), words: await d.store.words(d.owner) }));
  door("post", "/api/scouts/words", async (req, { d }) => { const word = z.string().trim().min(1).max(40), { words } = z.object({ words: z.array(z.object({ never: z.array(word).min(1).max(12), say: z.object({ en: z.string().trim().max(80).default(""), es: z.string().trim().max(80).default("") }) })).max(30) }).parse(req.body), problem = scoutWordsProblem(words); if (problem) throw new ScoutError("PALABRAS", problem, 400); return { words: await d.store.setWords(d.owner, words) }; });
  door("post", "/api/scouts/facts", async (req, { d }) => ({ facts: await d.store.setFacts(d.owner, z.object({ facts: z.array(z.string().trim().min(3).max(300)).max(20) }).parse(req.body).facts) }));
  door("get", "/api/scouts/learning", async (_req, { d, now }) => {
    const { learning, before } = await readScoutLearning(d.store, d.owner, now), facts = await d.store.facts(d.owner), proposals = await d.store.run(async c => (await c.query("SELECT id, domain, why, terms_summary, robots_state, state, decided_at FROM scout_source_proposals WHERE owner_user_id = $1 ORDER BY state = 'pending' DESC, created_at DESC LIMIT 50", [d.owner])).rows);
    return { learned: scoutLessonLines(learning, before, scoutStyle(await d.store.edits(d.owner, null), facts).note), proposals, rows: [...learning.lessons.values()].sort((a, b) => Number(b.enough) - Number(a.enough) || (b.score ?? 0) - (a.score ?? 0)).slice(0, 200).map(row => ({ dimension: DIMENSION[row.dimension] ?? row.dimension, value: row.value, score: row.score, enough: row.enough, counts: { found: row.counts.encontrado ?? 0, approved: row.counts.aprobado ?? 0, discarded: row.counts.descartado ?? 0, sent: row.counts.enviado ?? 0, replied: row.counts.respondio ?? 0, joined: row.counts.entro_kong ?? 0 } })) };
  });
  /** A site that he wants looked at: his data. It waits like any other and nothing switches it on. */
  door("post", "/api/scouts/sources", async (req, { d, now }) => { const input = z.object({ domain: z.string().trim().min(4).max(200), why: z.string().trim().min(3).max(300) }).parse(req.body), url = canonicalScoutUrl(`https://${input.domain.replace(/^https?:\/\//i, "").split("/")[0]}`), domain = url ? new URL(url).hostname : ""; if (!domain || scoutSiteBlocked(domain)) throw new ScoutError("ENLACE_INVALIDO", "Ese sitio no se puede proponer.", 400);
    return { proposal: await d.store.run(async c => { await c.query("INSERT INTO scout_source_proposals(id, owner_user_id, domain, why, terms_summary, robots_state, state, created_at) VALUES ($1,$2,$3,$4,$5,'unknown','pending',$6) ON CONFLICT DO NOTHING", [randomUUID(), d.owner, domain, redactScoutText(input.why, 160), "Sin leer. Hay que leer sus términos y reglas antes de usarlo.", new Date(now)]); return (await c.query("SELECT id, domain, why, terms_summary, robots_state, state, decided_at FROM scout_source_proposals WHERE owner_user_id = $1 AND domain = $2", [d.owner, domain])).rows[0]; }) }; });
  door("post", "/api/scouts/sources/:id/decision", async (req, { d, now }) => { const { approve } = z.object({ approve: z.boolean() }).parse(req.body); if (!/^[0-9a-f-]{36}$/i.test(id(req))) throw new ScoutError("NO_EXISTE", "Ese sitio no existe.", 404);
    const proposal = await d.store.run(async c => (await c.query("UPDATE scout_source_proposals SET state = $3, decided_at = $4 WHERE id = $1 AND owner_user_id = $2 RETURNING id, domain, why, terms_summary, robots_state, state, decided_at", [id(req), d.owner, approve ? "approved" : "rejected", new Date(now)])).rows[0]); if (!proposal) throw new ScoutError("NO_EXISTE", "Ese sitio no existe.", 404);
    return { proposal, message: approve ? "Aprobado. Sigue apagado hasta que se lean sus términos y se construya su entrada." : "Rechazado." }; });
}

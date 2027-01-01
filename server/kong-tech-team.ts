// Runs one round of "Equipo técnico de KONG" inside the office's existing 15-minute schedule.
// Watcher → incidents → existing KONG repair journal → owner report. It never publishes, merges,
// calls a paid model or creates a GitHub issue: the existing repair flow decides all of that.
import { createHash, randomUUID } from "node:crypto";
import { applyKongTechPass, buildKongTechReport, describeKongTechIncident, kongTechDay, kongTechReportDue, kongTechStateSchema, keepKongTechMessages, kongTechTarget, kongTechUrgent, nextKongTechNotice, openKongTechIncidents, parseKongTechState, readKongAreas, readKongLegalChecks,
  KONG_TECH_BOUNDS, KONG_TECH_INTERVAL_MS, KONG_TECH_STALE_MS, type KongTechChange, type KongTechFlow, type KongTechIncident, type KongTechOps, type KongTechOrg, type KongTechPass, type KongTechReady, type KongTechState } from "@shared/kong-tech-team";
import { kongTestsDropped, kongApiCheckAccounts, kongApiCheckNamespace, parseKongApiCheckState } from "@shared/kong-api-check";
import { isKongPublishReport, kongPublishLines } from "@shared/kong-publish-report";
import { readKongCloudCheck, readKongPublishChecks, type KongCloudChecks } from "./kong-publish-checks";
import { KONG_REPAIR_REPOSITORY, repairKey, type createKongRepairBridge, type KongRepairPayload, type RepairStore } from "./kong-repair-bridge";
import type { KongTechHealth } from "@shared/kong-watch-health";
import type { KongDailyNumbers } from "@shared/kong-watch-numbers";
import type { KongPending, KongRelease } from "@shared/kong-watch-release";
import { emptyKongWatchState, parseKongWatchState, type KongWatchState } from "@shared/kong-watch-alerts";
import { KONG_WATCH_REPORT_MAX, kongWatchCriticalLines, kongWatchNotices, kongWatchReport } from "@shared/kong-watch-view";
import { joinKongReport, KONG_PEAK_INTERVAL_MS, kongAreasCriticalLines, kongAreasNotices, kongAreasReport, kongPeakHour, parseKongAreasState, type KongAreasState } from "@shared/kong-watch-areas";
import { KONG_SIGNALS_PREFIX, kongSignalsNamespace } from "@shared/kong-watch-signals";
import { kongAreasNamespace, kongWatchAreas, runKongAreas } from "./kong-watch-areas";
import { kongPlaceOf } from "./kong-incident-place";
import { createKongWatchGithub, type KongWatchGithub } from "./kong-watch-github";
import { configuredKongDoors, probeKongDoors } from "./kong-watch-security";
import { kongWasPublished, kongWatchNamespace, kongWatchV2, runKongWatchV2, type KongWatchRound } from "./kong-watch-v2";
import { kongWatchSignals, parseKongSignalsState, saveKongSignals } from "./kong-watch-signals";
import { kongReleaseBranch, kongRepairBranchOrNull, kongRepairLaneV2 } from "./kong-release-lane";

export const kongTechNamespace = (owner: string) => JSON.stringify(["kong-tech-team-v1", owner]);
type Env = Readonly<Record<string, string | undefined>>;
type Bridge = Pick<ReturnType<typeof createKongRepairBridge>, "receive" | "view">;
export interface KongTechGithub {
  /** What `head` has that `base` does not, summarized by merged pull request. */
  changes(base: string, head: string): Promise<{ count: number; headSha: string; changes: KongTechChange[]; complete: boolean }>;
  branchHead(branch: string): Promise<string>;
}
export type KongTechDeps = {
  owner: string; store: RepairStore; env: Env; now: () => number; watch: () => Promise<KongTechPass>;
  readOps?: () => Promise<{ bugs: Array<{ summary: string; affectedUsers: number; occurrences: number }> | null; techHealth: KongTechHealth | null; dailyNumbers?: KongDailyNumbers; release?: KongRelease | null; signals?: unknown; briefAt?: string | null;
    agents?: Parameters<typeof readKongLegalChecks>[0]; legalChecks?: Parameters<typeof readKongLegalChecks>[2] }>;
  readAcademy?: () => Promise<KongTechOrg["academy"]>; lastReview?: () => Promise<string | null>;
  github?: KongTechGithub; bridge?: () => Promise<Bridge | undefined>;
  pull?: () => Promise<{ sourceConnected: boolean; errorCode: string; sourceTotal: number }>;
  /** Has the release review approved this repair? Only then is it the owner's turn. */
  repairReviewed?: (key: string, prNumber: number) => Promise<boolean>;
  awaitingApproval?: () => Promise<number>;
  /** Every city, its content and its images (KONG_WATCH_AREAS). */
  readAreas?: (until: number) => Promise<KongAreasState>;
  /** Second watch only: absent while its flag is off. */
  watchGithub?: KongWatchGithub;
  probeDoors?: KongWatchRound["probeDoors"]; probeReady?: Parameters<typeof kongWasPublished>[0]["probe"]; sleep?: (ms: number) => Promise<void>;
  deliver?: (message: string, tag: string) => Promise<boolean>;
  /** Measure nothing: only send what is already stored and due. */
  storedOnly?: boolean;
};
/** The cities stop here, counted from the start of the round: the step that runs all this has five minutes. */
const AREAS_UNTIL_MS = 150_000;
const on = (env: Env, key: string) => env[key] === "true";
const failure = (error: unknown) => { const code = (error as { code?: unknown })?.code; return typeof code === "string" && /^[A-Z][A-Z0-9_]{1,50}$/.test(code) ? code : "UNAVAILABLE"; };

/** The existing repair contract, filled only with what was observed. No file or line is invented. */
export function kongTechRepairPayload(row: KongTechIncident): KongRepairPayload {
  const target = kongTechTarget(row.target)!, http = /^HTTP_(\d{3})$/.exec(row.evidence[0]?.code || "")?.[1], id = `vigilante:${row.cause}`;
  return { company: "kong", repository: KONG_REPAIR_REPOSITORY, sourceTaskId: id, errorId: id, fingerprint: createHash("sha256").update(row.cause).digest("hex"), generation: row.occurrences,
    summary: `Vigilante: ${describeKongTechIncident({ ...row, evidence: row.evidence.slice(0, 1) })}`.slice(0, 500), regressionScenario: "unsupported", reportedAt: row.openedAt,
    evidence: { route: target.id === "js" ? "/_expo/static/js/web" : target.path.split("?")[0], httpMethod: "GET", ...(http ? { httpStatus: Number(http) } : {}),
      errorClass: row.kind === "lento" ? "SlowResponse" : row.kind === "pesado" ? "HeavyResponse" : "WatchFailure",
      message: `External check. First observation: ${row.evidence.slice(0, 1).map(item => `${item.at} code=${item.code || "OK"} ms=${item.ms} bytes=${item.bytes}`).join("")}. No source location is known.`, locations: [] } };
}

/** The first watch alone keeps its text. With the second one: can KONG be published, then the day, always within the limit. */
function buildReport(state: KongTechState, ran: "off" | "ran" | "failed", watched: KongWatchState, now: number, first: string, areas: string[] = []) {
  if (ran === "off") return buildKongTechReport(state, now);
  const report = buildKongTechReport(state, now, undefined, true);
  const extra = joinKongReport(ran === "ran" ? kongWatchReport(watched, now, false).lines : ["La segunda vigilancia falló en la última revisión: errores internos, números, seguridad y publicación sin medir."], areas, KONG_WATCH_REPORT_MAX, 3796 - first.length - report.text.length);
  // He asked for one summary every night, also when there is nothing new.
  return { ...report, quiet: false, text: `${first}\n\n${report.text.slice(0, 3796 - first.length - extra.length).trimEnd()}\n\n${extra}` };
}
/** A report that goes out after midnight tells its own day, but whether KONG can be published is what is true now. */
function lateReport(stored: KongTechState["reports"][number] | undefined, day: string, now: number, first: string): KongTechState["reports"][number] {
  const date = new Intl.DateTimeFormat("es", { day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
  const own = stored ? isKongPublishReport(stored.text) ? stored.text.slice(stored.text.indexOf("\n\n") + 2) : stored.text : `KONG · Informe del ${date}\nEse día no se hizo ninguna revisión; no sé cómo estuvo KONG.`;
  return { day, quiet: false, builtAt: stored?.builtAt ?? new Date(now).toISOString(), text: `${first}\n\n${own}`.slice(0, 3800) };
}

const FINISHED = ["verified", "superseded_unclaimed", "superseded_old_branch"];
/** Repaired and checked, and seen failing after that: the repair did not hold, and nobody may read that it is fixed. */
export function kongCameBack(row: Pick<KongTechIncident, "open" | "lastSeenAt">, entry: { status: string; verifiedAt?: string }): boolean {
  return entry.status === "verified" && row.open && (!entry.verifiedAt || Date.parse(row.lastSeenAt) > Date.parse(entry.verifiedAt));
}
/** "Falta que publiques" only when the change is positively among what is merged and not published. */
function publicationState(entry: { status: string; prNumber?: number }, pending: Set<number> | null): string {
  if (entry.status !== "awaiting_deployment") return entry.status;
  return !pending || !entry.prNumber ? "merged_unconfirmed" : pending.has(entry.prNumber) ? "awaiting_deployment" : "not_pending";
}

async function readFlow(deps: KongTechDeps, state: KongTechState, entries: Awaited<ReturnType<Bridge["view"]>>["entries"] | null, at: string): Promise<KongTechFlow> {
  const blockers: KongTechFlow["blockers"] = [], journal: Record<string, number> = {};
  const add = (code: string, text: string) => blockers.push({ code, text });
  for (const entry of entries || []) journal[entry.status] = (journal[entry.status] || 0) + 1;
  const branch = kongRepairBranchOrNull(deps.env), base = branch ? await deps.github?.branchHead(branch).catch(() => null) ?? null : null;
  if (!branch) add("RELEASE_BRANCH_REQUIRED", "Falta indicar qué rama de KONG se publica; el reparador se detiene para no trabajar sobre código viejo.");
  else if (!base || !state.sha) add("BASE_NOT_MEASURED", "No pude comprobar sobre qué versión del código trabaja el reparador.");
  else if (base !== state.sha) {
    if (!deps.watchGithub) {
      if (kongRepairLaneV2(deps.env)) add("UNPUBLISHED_CHANGES", "Hay cambios de KONG fusionados y sin publicar; un arreglo nuevo saldría encima de ellos y espera a que publiques.");
      else add("BASE_OUTDATED", "El reparador trabaja sobre una copia antigua del código de KONG, distinta de la publicada; ningún arreglo suyo podría publicarse.");
    } else {
      const between = (from: string, to: string) => deps.watchGithub!.pending(from, to).catch(() => null), numbers = (rows: Array<{ pr: number }>) => rows.length ? ` (${rows.slice(0, 5).map(row => `#${row.pr}`).join(", ")}${rows.length > 5 ? ` y ${rows.length - 5} más` : ""})` : "";
      const total = (row: KongPending) => `${row.complete ? "" : "al menos "}${row.changes.length + row.direct}${numbers(row.changes)}`;
      // What the running version has and the repairer's copy does not. Nothing = the copy is ahead, not behind.
      const behind = await between(base, state.sha), lacks = !!behind && behind.changes.length + behind.direct > 0;
      if (!kongRepairLaneV2(deps.env)) add("BASE_OUTDATED", `El reparador trabaja sobre una copia antigua de KONG${lacks ? `. Cambios ya publicados que le faltan: ${total(behind!)}` : ""}. Ningún arreglo suyo podría publicarse. Falta ${kongReleaseBranch(deps.env) ? "" : "indicar la rama que se publica (KONG_RELEASE_BRANCH) y "}activar KONG_REPAIR_LANE_V2.`);
      else if (lacks) add("BASE_OUTDATED", `La rama configurada como publicada no es la que está en marcha. Cambios publicados que le faltan: ${total(behind!)}. Falta corregir KONG_RELEASE_BRANCH.`);
      else { const ahead = await between(state.sha, base); add("UNPUBLISHED_CHANGES", `Cambios de KONG sin publicar: ${ahead ? total(ahead) : "no medido"}. Un arreglo nuevo saldría encima de ellos. Falta que publiques KONG.`); }
    }
  }
  if (!entries) add("JOURNAL_NOT_READ", "No pude leer el registro de reparaciones.");
  const pull = await deps.pull?.().catch(() => null) ?? null;
  if (!pull) add("SOURCE_NOT_MEASURED", "No pude comprobar si KONG está entregando errores a la fábrica.");
  else if (!pull.sourceConnected) add("SOURCE_NOT_CONNECTED", `La fábrica no está recibiendo los errores de KONG (${pull.errorCode === "NONE" ? "la última lectura es vieja" : pull.errorCode}).`);
  else if (!pull.sourceTotal && state.ops?.bugs?.open) add("NO_REPAIRABLE_SOURCE", `KONG registra ${state.ops.bugs.open} errores, pero no entrega ninguno al reparador.`);
  if (journal.blocked_insufficient_evidence) add("NO_CODE_LOCATION", `Hay ${journal.blocked_insufficient_evidence} casos sin archivo ni línea del fallo: el reparador automático solo acepta errores que digan dónde está el problema en el código.`);
  return { checkedAt: at, canRepair: !blockers.length, blockers, journal, sourceTotal: pull?.sourceTotal ?? null };
}

export async function runKongTechTeam(deps: KongTechDeps) {
  if (!on(deps.env, "KONG_TECH_TEAM_ENABLED")) return { state: "disabled" as const };
  const namespace = kongTechNamespace(deps.owner), started = deps.now();
  // An unreadable state stops the round; it is never overwritten.
  const mutate = async (change: (state: KongTechState) => KongTechState | void) =>
    parseKongTechState(await deps.store.transact(namespace, async raw => { const state = parseKongTechState(raw); return JSON.stringify(kongTechStateSchema.parse(change(state) || state)); }));
  // On peak nights every visit of the office is a round.
  const areasOn = kongWatchAreas(deps.env), interval = areasOn && kongPeakHour(started) ? KONG_PEAK_INTERVAL_MS : KONG_TECH_INTERVAL_MS;
  // Owner messages: claimed before sending, so a lost acknowledgement is never sent twice.
  let messages = 0;
  const deliver = on(deps.env, "KONG_TECH_TEAM_MESSAGES_ENABLED") ? deps.deliver : undefined;
  const send = async (choose: (current: KongTechState) => { key: string; group: string; text: string; kind: KongTechState["messages"][number]["kind"] } | null) => {
    if (!deliver) return false;
    const claim = randomUUID(); let item: ReturnType<typeof choose> = null;
    await mutate(current => {
      item = choose(current); if (!item) return;
      const { key, group, kind } = item;
      current.messages = [...current.messages.filter(row => row.key !== key), { key, group, kind, state: "sending" as const, claim, at: new Date(deps.now()).toISOString() }];
      current.messages = keepKongTechMessages(current, deps.now());
    });
    const chosen = item as ReturnType<typeof choose>; if (!chosen) return false;
    let result: "sent" | "unavailable" | "unknown" = "unknown";
    try { result = await deliver(chosen.text, createHash("sha256").update(chosen.key).digest("hex").slice(0, 32)) ? "sent" : "unavailable"; } catch { /* unknown is never replayed */ }
    if (result === "sent") messages++;
    await mutate(current => { const row = current.messages.find(entry => entry.claim === claim); if (row) row.state = result; });
    return true;
  };
  const tellUrgent = async (watchV2: "off" | "ran" | "failed", watched: KongWatchState, areas: KongAreasState | null) => {
    for (let index = 0; index < KONG_TECH_BOUNDS.urgentPerDay + 1; index++) if (!await send(current => watchV2 === "off" ? nextKongTechNotice(current, kongTechUrgent(current), deps.now())
      : nextKongTechNotice(current, [...kongWatchNotices(watched, current.messages, deps.now()), ...(areas ? kongAreasNotices(areas, current.messages) : []), ...kongTechUrgent(current, true)], deps.now(), [...kongWatchCriticalLines(watched), ...(areas ? kongAreasCriticalLines(areas) : [])]))) break;
  };
  const tellReport = async (stored: boolean) => {
    // The stored report was written during its own day; a late delivery never mixes in what happened afterwards.
    const day = kongTechReportDue(started);
    if (day) await send(current => {
      // Between rounds, only a report finished inside its own window: before 22:00 it still lacks the tests of each change.
      if (stored && (!current.ready || kongTechReportDue(Date.parse(current.ready.checkedAt)) !== day)) return null;
      const report = current.reports.find(item => item.day === day), prior = current.messages.find(row => row.key === `diario:${day}`);
      if (!report || report.quiet || (prior && !(prior.state === "unavailable" && deps.now() - Date.parse(prior.at) >= 60 * 60_000))) return null;
      return { key: `diario:${day}`, group: "diario", text: report.text, kind: "diario" };
    });
  };
  // Whoever has messages on delivers, whoever measured: another runner may take every turn with its messages off.
  const deliverStored = async () => {
    if (!deliver) return messages;
    const second = kongWatchV2(deps.env), watched: KongWatchState = second ? parseKongWatchState(await deps.store.read(kongWatchNamespace(deps.owner))) : emptyKongWatchState(), read = (key: string) => deps.store.read(key).catch(() => null);
    // Told with the same data as the round that measured, so that the same case has the same name and is not told twice.
    const signals = kongWatchSignals(deps.env) ? parseKongSignalsState(await read(kongSignalsNamespace(deps.owner))) : null; if (signals && signals.at === watched.at) watched.signals = signals; else watched.alerts = watched.alerts.filter(row => !row.id.startsWith(KONG_SIGNALS_PREFIX));
    let areas: KongAreasState | null = null; if (areasOn) try { areas = parseKongAreasState(await read(kongAreasNamespace(deps.owner))); } catch { /* unreadable: nothing of the cities is told */ }
    await tellUrgent(second ? "ran" : "off", watched, areas?.at && started - Date.parse(areas.at) <= KONG_TECH_STALE_MS ? areas : null); await tellReport(true);
    return messages;
  };
  if (deps.storedOnly) return { state: "not_due" as const, messagesSent: await deliverStored() };
  let due = false;
  await mutate(state => { due = !state.lastCheckAt || started - Date.parse(state.lastCheckAt) >= interval; if (due) state.lastCheckAt = new Date(started).toISOString(); });
  // Between rounds, a publish is checked at once instead of waiting for its turn.
  const justPublished = !due && !!deps.probeReady && kongWatchV2(deps.env) && await kongWasPublished({ owner: deps.owner, store: deps.store, probe: deps.probeReady, sleep: deps.sleep });
  if (!due) { if (!justPublished) return { state: "not_due" as const, messagesSent: await deliverStored() }; await mutate(state => { state.lastCheckAt = new Date(started).toISOString(); }); }

  const pass = await deps.watch(), at = new Date(pass.at).toISOString();
  let state = await mutate(current => applyKongTechPass(current, pass));

  // Read-only context. Each source fails on its own and is then reported as not measured.
  let ops: KongTechOps = { checkedAt: at, ok: false, errorCode: "NOT_CONFIGURED", bugs: null, techHealth: null };
  let org: KongTechOrg = { checkedAt: at, kongRead: false, briefAt: null, legal: readKongLegalChecks([], started), legalAt: null, areas: {}, repairAt: null, reviewAt: await deps.lastReview?.().catch(() => null) ?? null, academy: await deps.readAcademy?.().catch(() => null) ?? null };
  let health: KongTechHealth | null = null, numbers: KongDailyNumbers = null, release: KongRelease | null = null, ownSignals: unknown = null;
  if (deps.readOps) try {
    const read = await deps.readOps(), agents = read.agents || [], stamp = (value: string | null | undefined) => value ? new Date(value).toISOString() : null;
    health = read.techHealth; numbers = read.dailyNumbers ?? null; release = read.release ?? null; ownSignals = read.signals ?? null;
    org = { ...org, kongRead: true, briefAt: stamp(read.briefAt), legal: readKongLegalChecks(agents, started, read.legalChecks), legalAt: stamp(agents.find(agent => agent.id === "legal_audit")?.lastRunAt), areas: readKongAreas(agents) };
    ops = { checkedAt: at, ok: true, errorCode: null, techHealth: null, bugs: read.bugs && { open: read.bugs.length, affectedUsers: read.bugs.reduce((sum, bug) => sum + bug.affectedUsers, 0),
      top: [...read.bugs].sort((a, b) => b.affectedUsers - a.affectedUsers || b.occurrences - a.occurrences).slice(0, 5).map(bug => bug.summary.slice(0, 200)) } };
  } catch (error) { ops = { ...ops, errorCode: failure(error) }; }
  state.ops = ops;
  // Before the second watch, which reads that row. Its failure stops nothing.
  if (kongWatchSignals(deps.env)) await saveKongSignals({ owner: deps.owner, store: deps.store, now: started, raw: ownSignals }).catch(() => undefined);
  const branch = kongReleaseBranch(deps.env), awaitingApproval = await deps.awaitingApproval?.().catch(() => null) ?? null;
  const ready: KongTechReady = { checkedAt: at, measured: false, reason: null, headSha: null, count: 0, changes: [], awaitingApproval, awaitingDeployment: [] };
  let pending: Set<number> | null = null;
  if (!deps.github) ready.reason = "sin acceso de lectura al código de KONG";
  else if (!branch) ready.reason = "falta indicar qué rama se publica";
  else if (!state.sha) ready.reason = "KONG no dijo qué versión tiene publicada";
  else try { const diff = await deps.github.changes(state.sha, branch); Object.assign(ready, { measured: true, headSha: diff.headSha, count: diff.count, changes: diff.changes.slice(0, KONG_TECH_BOUNDS.ready) }); if (diff.complete) pending = new Set(diff.changes.flatMap(item => item.pr ? [item.pr] : [])); }
  catch { ready.reason = "GitHub no respondió"; }
  const published = new Map<string, KongTechChange[]>();
  for (const version of state.versions.filter(item => !item.changes).slice(-2)) if (deps.github)
    try { published.set(version.sha, (await deps.github.changes(version.previous, version.sha)).changes.slice(0, KONG_TECH_BOUNDS.ready)); } catch { /* stays "no medido" */ }

  // Second watch, behind its own flag. Its failure never stops the first one.
  let watchV2: "off" | "ran" | "failed" = "off", watched: KongWatchState = emptyKongWatchState();
  let steps: KongPending["changes"] = [], tip: string | null = null;
  if (kongWatchV2(deps.env)) try { watched = await runKongWatchV2({ owner: deps.owner, store: deps.store, now: started, sha: pass.sha, bootAt: pass.bootAt ?? null, health, numbers, probeDoors: deps.probeDoors, doors: configuredKongDoors(deps.env), reportsSent: state.messages.filter(row => row.kind === "diario" && row.state !== "unavailable").map(row => ({ day: row.key.slice(7), text: state.reports.find(report => `diario:${report.day}` === row.key)?.text ?? "" })), release, branch, github: deps.watchGithub, onPending: pending => { steps = pending.changes; tip = pending.headSha; } }); watchV2 = "ran"; } catch { watchV2 = "failed"; }
  // Incidents → existing repair journal. That flow keeps its evidence rules, capacity, budget and review.
  const bridge = await deps.bridge?.().catch(() => undefined);
  let entries = await bridge?.view().then(view => view.entries).catch(() => null) ?? null, sent = 0;
  const links = new Map<string, NonNullable<KongTechIncident["repair"]>>();
  if (on(deps.env, "KONG_TECH_TEAM_REPAIRS_ENABLED") && bridge && entries) {
    const today = new Date(started).toISOString().slice(0, 10);
    const own = entries.filter(entry => entry.payload.sourceTaskId.startsWith("vigilante:"));
    let used = own.filter(entry => entry.receivedAt.slice(0, 10) === today).length, total = own.length;
    for (const row of openKongTechIncidents(state)) {
      if (row.target === "site") { links.set(row.cause, { state: "owner_only", key: null, sentAt: null, prNumber: null }); continue; }
      // KONG recorded the same failure and knows where it is: that repair is followed, no second one is opened.
      if (kongPlaceOf(row, entries)) continue;
      const payload = kongTechRepairPayload(row), key = repairKey(payload);
      // One open card per cause: a failure that comes and goes does not fill the journal shared with KONG's own errors.
      if (own.some(entry => entry.key === key || (entry.payload.sourceTaskId === payload.sourceTaskId && !FINISHED.includes(entry.status)))) continue;
      if (total >= KONG_TECH_BOUNDS.repairsTotal) { links.set(row.cause, { state: "journal_limit", key: null, sentAt: null, prNumber: null }); continue; }
      if (used >= KONG_TECH_BOUNDS.repairsPerDay) { links.set(row.cause, { state: "daily_limit", key: null, sentAt: null, prNumber: null }); continue; }
      const issued = deps.now();
      try {
        await bridge.receive({ schemaVersion: "1", eventType: "software_repair_request", eventId: randomUUID(), correlationId: `${payload.sourceTaskId}:${payload.generation}`, taskId: payload.sourceTaskId,
          issuedAt: new Date(issued).toISOString(), expiresAt: new Date(issued + 300_000).toISOString(), nonce: randomUUID(), idempotencyKey: key, payload });
        used++; total++; sent++;
      } catch { /* not accepted: the incident stays "sin enviar" and is retried next round */ }
    }
    entries = await bridge.view().then(view => view.entries).catch(() => entries);
  }
  // Status is always read back from the journal, also for causes sent in earlier rounds.
  const personOnly = new Set(await bridge?.view().then(view => "personOnly" in view ? view.personOnly as string[] : []).catch(() => []) ?? []);
  for (const row of state.incidents) {
    const mine = (entries || []).filter(item => item.payload.sourceTaskId === `vigilante:${row.cause}`);
    // An older card counts while it is unfinished; a finished one never explains a new episode.
    const entry = kongPlaceOf(row, entries || []) || mine.find(item => item.payload.generation === row.occurrences) || mine.filter(item => !FINISHED.includes(item.status)).at(-1);
    if (entry) links.set(row.cause, { state: kongCameBack(row, entry) ? "came_back" : personOnly.has(entry.key) && !entry.prNumber ? "person_only" : publicationState(entry, pending), key: entry.key, sentAt: entry.receivedAt, prNumber: entry.prNumber ?? null });
  }
  ready.awaitingDeployment = (entries || []).filter(entry => publicationState(entry, pending) === "awaiting_deployment").map(entry => entry.key).slice(0, 20);
  // Tests are read once a report is due, only for what the second watch found pending, and never again after it went out.
  const reportDay = kongTechReportDue(started), reporting = watchV2 !== "off" && !!reportDay && !state.messages.some(row => row.key === `diario:${reportDay}` && row.state !== "unavailable");
  // KONG's checks in the cloud (server/kong-api-checks.ts). Off = as if they did not exist. On = all of it together must have been run too.
  const cloud: KongCloudChecks | null = reporting && on(deps.env, "KONG_API_CHECKS_ENABLED") ? await deps.store.read(kongApiCheckNamespace(deps.owner)).then(raw => ({ state: parseKongApiCheckState(raw), accounts: kongApiCheckAccounts(deps.env) }), () => null).catch(() => null) : null;
  const wanted = reporting && on(deps.env, "KONG_API_CHECKS_ENABLED"), together = wanted ? (tip ? await readKongCloudCheck(deps.watchGithub, cloud, tip) : null) ?? "error" as const : null;
  const checks = reporting && watched.release?.measured ? await readKongPublishChecks(deps.watchGithub, steps.filter(step => watched.release!.missing.some(row => row.pr === step.pr)), branch, deps.now, cloud) : null, approvals: number[] = [];
  if (watchV2 !== "off" && deps.repairReviewed) for (const entry of (entries || []).filter(item => item.prNumber && item.status.startsWith("awaiting_") && item.status !== "awaiting_deployment").slice(-10)) if (await deps.repairReviewed(entry.key, entry.prNumber!).catch(() => false)) approvals.push(entry.prNumber!);
  const first = kongPublishLines({ release: watched.release, failed: watchV2 === "failed", now: started, checks, approvals, together, dropped: kongTestsDropped(cloud?.state ?? null, watched.release?.sha ?? null, tip ?? null) }).join("\n").slice(0, 1700);
  const flow = await readFlow(deps, state, entries, at);
  org.repairAt = (entries || []).map(entry => entry.verifiedAt || "").sort().at(-1) || null;
  // Written before the cities are read, with what is known of them, so that a round that dies there leaves its report.
  let areas: KongAreasState | null = null; const cityLines = async (read: KongAreasState | null) => kongAreasReport(read ?? parseKongAreasState(await deps.store.read(kongAreasNamespace(deps.owner))), started);
  let areaLines: string[] = areasOn ? await cityLines(null).catch(() => []) : [];
  const keepReport = (current: KongTechState) => {
    const today = kongTechDay(started);
    if (reporting && reportDay !== today && current.reports.length) { const late = lateReport(current.reports.find(item => item.day === reportDay), reportDay!, started, first); current.reports = [...current.reports.filter(item => item.day !== reportDay), late].sort((a, b) => a.day.localeCompare(b.day)); }
    // With the second watch on, a report that went out stays as it was sent: what it said is what counts as told.
    if (watchV2 !== "off" && current.reports.some(item => item.day === today) && current.messages.some(row => row.key === `diario:${today}` && row.state !== "unavailable")) return;
    current.reports = [...current.reports.filter(item => item.day !== today), buildReport(current, watchV2, watched, started, first, areaLines)].slice(-KONG_TECH_BOUNDS.reports);
  };
  state = await mutate(current => {
    Object.assign(current, { ops, org, ready, flow });
    for (const row of current.incidents) { const link = links.get(row.cause); if (link) row.repair = link; }
    for (const version of current.versions) version.changes ??= published.get(version.sha) ?? null;
    keepReport(current);
  });

  await tellUrgent(watchV2, watched, null);
  // Every city and its content, behind its own flag, once what is urgent has gone out. With KONG itself down there is nothing
  // to add; a round that is already long leaves them for the next one; and a failure here stops nothing.
  if (areasOn) {
    const down = pass.checks.filter(check => !check.ok).length >= Math.max(1, pass.checks.length * 0.6), until = started + AREAS_UNTIL_MS;
    try { areas = down || deps.now() >= until ? null : await deps.readAreas?.(until) ?? null; areaLines = await cityLines(areas); } catch { areaLines = ["La vigilancia por ciudades falló en la última revisión: ciudades y fotos sin medir."]; }
    state = await mutate(current => { keepReport(current); });
    if (areas) await tellUrgent(watchV2, watched, areas);
  }
  await tellReport(false);
  return { state: "ran" as const, checks: pass.checks.length, failed: pass.checks.filter(check => !check.ok).length, skipped: pass.skipped.length, open: openKongTechIncidents(state).length,
    repairsSent: sent, messagesSent: messages, watchV2, ...(areasOn ? { areas: areas ? "ran" as const : "not_measured" as const } : {}), notMeasured: [...(ops.ok ? [] : ["ops"]), ...(ready.measured ? [] : ["ready"])], blockers: flow.blockers.map(item => item.code) };
}

/** GET-only client for the fixed private KONG repository. */
export function createKongTechGithub(token: string, request: typeof fetch = fetch): KongTechGithub {
  const get = async (path: string) => {
    const response = await request(`https://api.github.com/repos/${KONG_REPAIR_REPOSITORY}/${path}`, { method: "GET", redirect: "error", signal: AbortSignal.timeout(20_000),
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" } });
    if (!response.ok) throw Error("GITHUB_READ_FAILED");
    return response.json();
  };
  const branchHead = async (branch: string) => {
    const sha = (await get(`git/ref/heads/${branch.split("/").map(encodeURIComponent).join("/")}`))?.object?.sha;
    if (typeof sha !== "string" || !/^[a-f0-9]{40}$/.test(sha)) throw Error("GITHUB_READ_INVALID");
    return sha;
  };
  return { branchHead, async changes(base, head) {
    const headSha = /^[a-f0-9]{40}$/.test(head) ? head : await branchHead(head);
    if (headSha === base) return { count: 0, headSha, changes: [], complete: true };
    const diff = await get(`compare/${base}...${headSha}?per_page=100`), commits: Array<{ commit?: { message?: unknown } }> = Array.isArray(diff?.commits) ? diff.commits : [];
    const rows = commits.map(row => { const lines = String(row.commit?.message ?? "").replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ").split("\n").map(line => line.trim()).filter(Boolean), pr = /^Merge pull request #(\d{1,9}) from /.exec(lines[0] || "")?.[1], squash = /\(#(\d{1,9})\)$/.exec(lines[0] || "")?.[1];
      return { pr: pr || squash ? Number(pr || squash) : null, title: ((pr ? lines[1] : lines[0]) || "Cambio sin título").slice(0, 160) }; });
    const merged = rows.filter(row => row.pr);
    // With merges, the count is of merged changes; otherwise GitHub's own count of commits.
    return { headSha, count: merged.length || Number(diff?.ahead_by) || 0, changes: (merged.length ? merged : rows).reverse(), complete: Number(diff?.ahead_by) === commits.length };
  } };
}

/** The office wiring: council store, read-only KONG snapshot, repair journal and the existing owner channel. */
/** `limited`: the round's own store, which stops writing when its time is over (server/kong-round.ts). */
export async function configuredKongTechTeam(env: NodeJS.ProcessEnv = process.env, limited?: RepairStore): Promise<KongTechDeps> {
  const [{ getCouncilStore }, { getSystemUserId }, { runKongTechWatch }] = await Promise.all([import("./agent-council-store"), import("./user-context"), import("./kong-tech-watch")]);
  const owner = getSystemUserId(), store = limited ?? await getCouncilStore(), githubToken = env.KONG_FACTORY_GITHUB_TOKEN?.trim();
  return { owner, store, env, now: Date.now, watch: () => runKongTechWatch(),
    ...(env.KONG_OFFICE_READ_TOKEN ? { readOps: async () => (await import("./office-kong")).readOfficeKongTech() } : {}),
    ...(githubToken ? { github: createKongTechGithub(githubToken), ...(kongWatchV2(env) ? { watchGithub: createKongWatchGithub(githubToken) } : {}) } : {}),
    probeReady: async () => (await import("./kong-tech-watch")).readKongReady(),
    probeDoors: doors => probeKongDoors(doors),
    ...(kongWatchAreas(env) ? { readAreas: until => runKongAreas({ owner, store, now: Date.now, until }) } : {}),
    bridge: async () => (await import("./kong-repair-runtime")).getKongRepairBridge(),
    pull: async () => (await import("./kong-repair-pull")).readRepairPullStatus(store, owner, Date.now()),
    awaitingApproval: async () => { const raw = await store.read(JSON.stringify(["kong-mirror-reports-v1", owner])); return raw ? (JSON.parse(raw).entries as Array<{ status?: string }>).filter(entry => entry.status === "carded").length : 0; },
    repairReviewed: async (key, prNumber) => { const decision = await (await import("./kong-repair-release")).readKongReleaseDecision(key); return !!decision?.reviewed && decision.prNumber === prNumber; },
    lastReview: async () => { const raw = await store.read(JSON.stringify(["kong-mirror-reports-v1", owner])); return raw ? (JSON.parse(raw).entries as Array<{ receivedAt: string }>).map(entry => entry.receivedAt).sort().at(-1) ?? null : null; },
    readAcademy: async () => {
      const raw = await store.read(owner); if (!raw) return null;
      const { graduationEvidence } = await import("@shared/agent-company");
      const trainees = JSON.parse(raw).company?.trainees; if (!Array.isArray(trainees)) return null;
      const graduates = trainees.filter(item => item.graduatedAt), unexamined = graduates.filter(item => graduationEvidence([item]).withoutAssessment === 1);
      const exams = trainees.flatMap(item => Array.isArray(item.assessments) ? item.assessments.map((exam: { completedAt?: string }) => Date.parse(exam.completedAt || "")) : []).filter(Number.isFinite);
      return { examAt: exams.length ? new Date(Math.max(...exams)).toISOString() : null, withExam: graduates.length - unexamined.length, withoutExam: unexamined.map(item => String(item.nickname || item.role).slice(0, 80)).slice(0, 50) };
    },
    deliver: async (message, tag) => (await import("./kong-repair-release")).ownerDelivery(owner, message, tag, "KONG · Equipo técnico") };
}

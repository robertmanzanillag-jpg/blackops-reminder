// Pure shaping for script/office-status.ts. No database access, no env loading and no logging.
// Output is meant for PUBLIC logs: only fixed enum values, counts, dates and ages ever leave here.
// Every string that reaches the report is checked against an allow-list or a strict code pattern.
import { PENDING_OFFICE_ROLES, sourceDigest } from "../server/office-role-snapshots";
import { parseRoleWork } from "../server/office-role-work";
import { parseCapabilityTraining } from "../server/office-capability-training";
import { WEB_SOURCE_ROLES } from "../server/office-web-role-sources";
import { OFFICE_SOURCE_DOCUMENT_KINDS } from "../server/office-source-documents";
import { observeRoleAudits, SELF_HEAL_ALLOWLIST, SELF_HEAL_REPOSITORY, SELF_HEAL_DATA_ABSENCE_CODES } from "../server/office-self-heal";
import { roleAcademySummary, parseRoleAcademy } from "../server/office-role-academy";
import { graduationEvidence } from "../shared/agent-company";
import { academyCreditHold, creditPacerView, parseCreditPacerState, taskEfficiency } from "../server/credit-pacer";

/** Daily credit pacer: static numbers, the mode enum and per-task-type average cost only. */
export function shapeCreditPacer(raw: unknown, now: number) {
  const view = creditPacerView(raw, now);
  if (!view.present) return view;
  let efficiency: Array<{ taskType: string; runs: number; avgUsd: number; trend: string }> = [];
  try {
    const ledger = Object.values(parseCreditPacerState(raw).ledgers).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
    efficiency = taskEfficiency(ledger, view.day).map(e => ({ taskType: e.taskType, runs: e.count, avgUsd: Math.round(e.avgMicroUsd / 100) / 10_000, trend: e.trend }));
  } catch { efficiency = []; }
  return { ...view, efficiency };
}

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const code = /^[A-Z][A-Z0-9_]{1,60}$/;

export const todayUtc = (now: number) => new Date(now).toISOString().slice(0, 10);
export const monthUtc = (now: number) => new Date(now).toISOString().slice(0, 7);

/** Counts values by status; anything outside the allow-list is folded into "other" so free text never leaks. */
export function countByStatus(values: unknown[], allowed: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const value of values) {
    const key = typeof value === "string" && allowed.includes(value) ? value : "other";
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

const pick = (value: unknown, allowed: readonly string[]) => (typeof value === "string" && allowed.includes(value) ? value : value === undefined ? null : "other");
const codes = (values: unknown[]) => [...new Set(values.filter((v): v is string => typeof v === "string" && code.test(v)))].sort();

const JOB_STATUSES = ["running", "completed", "blocked", "unknown"] as const;
const JOB_REASONS = ["source_unavailable", "lease_or_generation_changed", "expired_no_automatic_retry", "web_export_missing", "web_export_unverified"] as const;

function journalValid(check: () => unknown): boolean { try { check(); return true; } catch { return false; } }

export function shapeRoleWork(raw: unknown, owner: string, now: number) {
  const today = todayUtc(now);
  const jobs = object(raw) ? list(raw.jobs).filter(object) : [];
  const roles = Object.fromEntries(PENDING_OFFICE_ROLES.map(role => {
    const mine = jobs.filter(job => job.role === role);
    const job = mine.find(item => item.slot === today);
    const slots = mine.map(item => item.slot).filter((s): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s)).sort();
    const audit = job && object(job.webAudit) ? list(job.webAudit.diagnostics) : job && object(job.audit) ? list(job.audit.findings).map(f => (object(f) ? f.code : undefined)) : [];
    return [role, job
      ? { today: true, status: pick(job.status, JOB_STATUSES), reason: pick(job.reason, JOB_REASONS), diagnostics: codes(audit) }
      : { today: false, status: "none", lastSlot: slots.at(-1) ?? null }];
  }));
  return { present: raw !== undefined, valid: journalValid(() => parseRoleWork(raw, owner)), jobs: jobs.length, today, roles };
}

const RUN_STATUSES = ["running", "completed", "unknown", "cancelled"] as const;
const POLICY_STATUSES = ["active", "candidate", "probation", "rejected", "superseded"] as const;

export function shapeCapabilityTraining(raw: unknown, owner: string, now: number) {
  const today = todayUtc(now);
  const runs = object(raw) ? list(raw.runs).filter(object) : [];
  const policies = object(raw) ? list(raw.policies).filter(object) : [];
  return {
    present: raw !== undefined,
    valid: journalValid(() => parseCapabilityTraining(raw, owner)),
    runsToday: countByStatus(runs.filter(r => typeof r.startedAt === "string" && r.startedAt.slice(0, 10) === today).map(r => r.status), RUN_STATUSES),
    runsTotal: countByStatus(runs.map(r => r.status), RUN_STATUSES),
    policies: countByStatus(policies.map(p => p.status), POLICY_STATUSES),
  };
}

export function shapeReviewerAcademy(company: unknown) {
  const jobs = object(company) ? list(company.academyJobs).filter(object) : [];
  return {
    academyJobs: countByStatus(jobs.map(j => j.status), JOB_STATUSES),
    trainees: object(company) && Array.isArray(company.trainees) ? company.trainees.length : 0,
  };
}

export function shapeTokens(raw: unknown, now: number) {
  const month = monthUtc(now);
  const reservations = object(raw) ? list(raw.reservations).filter(object) : [];
  return { month, reservations: countByStatus(reservations.filter(r => r.month === month).map(r => r.status), ["reserved", "accounted", "released"]) };
}

/** Role academy: enums, fixed codes, counts and dates per role. */
export function shapeRoleAcademy(raw: unknown, creditPacer: unknown, now: number) {
  if (!journalValid(() => parseRoleAcademy(raw))) return { valid: false as const };
  return { valid: true as const, creditHold: academyCreditHold(creditPacer, now), roles: Object.fromEntries(roleAcademySummary(raw).map(row => [row.role, {
    status: row.status, reasonCode: row.reasonCode, paused: row.paused, completedPairs: row.completedPairs, attempts: row.attempts,
    attemptsExhausted: row.attemptsExhausted, lastEvaluationAt: row.lastEvaluationAt, lastAttemptAt: row.lastAttemptAt, nextAttemptAfter: row.nextAttemptAfter,
    before: row.result.before, after: row.result.after, appliedInProduction: row.appliedInProduction }])) };
}

const isoOrNull = (value: unknown) => {
  const date = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? date.toISOString() : null;
};

/** Rows come from a SELECT that never projects the worker id, only a cloud flag. */
export function shapeWorkers(rows: Array<{ cloud: unknown; last_seen_at: unknown }>) {
  return rows.map(row => ({ kind: row.cloud === true ? "cloud" as const : "other" as const, lastSeenAt: isoOrNull(row.last_seen_at) }));
}

const PROVENANCE_KINDS = ["news_state", "products", "suppliers", "marketing_learning", "social_metrics", "clip_reports", "clip_metrics", "blackroom_remote"] as const;
const PROVENANCE_STATUSES = ["present", "missing", "invalid", "limit"] as const;

export function shapeWebSources(rows: Array<{ role: unknown; observed_at: unknown; provenance: unknown }>, now: number) {
  return Object.fromEntries(WEB_SOURCE_ROLES.map(role => {
    const row = rows.find(item => item.role === role);
    if (!row) return [role, { stored: false }];
    const observedAt = isoOrNull(row.observed_at);
    return [role, {
      stored: true,
      ageSeconds: observedAt ? Math.round((now - Date.parse(observedAt)) / 1000) : null,
      provenance: list(row.provenance).filter(object).map(p => ({ kind: pick(p.kind, PROVENANCE_KINDS), status: pick(p.status, PROVENANCE_STATUSES) })),
    }];
  }));
}

const DOCUMENT_STATUSES = ["present", "invalid", "limit"] as const;
const count = (value: unknown) => { const n = Number(value); return Number.isSafeInteger(n) && n >= 0 ? n : 0; };

/** office_source_documents per kind for the configured owner (status counts and latest write), plus how many
 * documents of each kind exist under OTHER owner keys (count only, never the keys). A kind absent for the owner but
 * present elsewhere means the producer wrote under a different user than DEFAULT_USER_ID. */
export function shapeSourceDocuments(own: Array<{ kind: unknown; status: unknown; count: unknown; latest: unknown }>, others: Array<{ kind: unknown; count: unknown }>) {
  return Object.fromEntries(OFFICE_SOURCE_DOCUMENT_KINDS.map(kind => {
    const rows = own.filter(row => row.kind === kind);
    const statuses: Record<string, number> = {};
    for (const row of rows) { const key = pick(row.status, DOCUMENT_STATUSES) ?? "other"; statuses[key] = (statuses[key] ?? 0) + count(row.count); }
    const latest = rows.map(row => isoOrNull(row.latest)).filter((v): v is string => !!v).sort().pop() ?? null;
    return [kind, { statuses, latestWrittenAt: latest, otherOwnerDocuments: others.filter(row => row.kind === kind).reduce((sum, row) => sum + count(row.count), 0) }];
  }));
}

/** office_web_role_sources is keyed by the JSON-string digest (sourceDigest), not the council key. */
export const webSourceOwnerKey = (owner: string) => sourceDigest(owner);

export function shapeCouncil(raw: string | null, owner: string, now: number) {
  if (raw === null) return { councilStateFound: false as const };
  const state = JSON.parse(raw) as Record<string, unknown>;
  const execution = object(state.officeExecution) ? state.officeExecution : undefined;
  return {
    councilStateFound: true as const,
    officeExecutionPresent: !!execution,
    roleWork: shapeRoleWork(execution?.roleWork, owner, now),
    capabilityTraining: shapeCapabilityTraining(execution?.capabilityTraining, owner, now),
    reviewerAcademy: shapeReviewerAcademy(state.company),
    graduations: graduationEvidence(object(state.company) ? list(state.company.trainees).filter(object) as never[] : []),
    roleAcademy: shapeRoleAcademy(execution?.roleAcademy, execution?.creditPacer, now),
    tokens: shapeTokens(execution?.tokens, now),
    creditPacer: shapeCreditPacer(execution?.creditPacer, now),
    selfHeal: shapeSelfHeal(execution?.selfHeal),
    selfHealCandidates: shapeSelfHealCandidates(execution?.roleWork),
    companyOrders: shapeCompanyOrders(state.company, now),
    ceoRemedy: shapeCeoRemedy(execution?.ceoRemedy),
  };
}

const REMEDY_CAUSES = new Set(["code_bug", "missing_integration", "config", "stale_source"]);
const REMEDY_ACTIONS = new Set(["factory_order", "auto_fixed", "robert", "rewarm"]);
/** CEO remediation: agent ids (KONG names collapse to "kong-agent"), cause/action enums, codes. No lines or text. */
export function shapeCeoRemedy(value: unknown) {
  if (!object(value) || !Array.isArray(value.items)) return { present: false as const };
  const digest = object(value.digest) ? value.digest : {};
  return { present: true as const, updatedAt: typeof value.updatedAt === "string" && !Number.isNaN(Date.parse(value.updatedAt)) ? value.updatedAt : null,
    items: value.items.slice(0, 60).map((i: any) => ({ company: i?.company === "kong" ? "kong" : "main",
      agent: i?.company !== "kong" && typeof i?.agent === "string" && ROLE_RE.test(i.agent) ? i.agent : typeof i?.key === "string" && /^kong:[a-z0-9_-]{1,60}$/.test(i.key) ? i.key : "kong-agent",
      cause: REMEDY_CAUSES.has(i?.cause) ? i.cause : "UNSPECIFIED", action: REMEDY_ACTIONS.has(i?.action) ? i.action : "UNSPECIFIED",
      codes: Array.isArray(i?.codes) ? i.codes.map(enumCode).slice(0, 8) : [], order: typeof i?.orderId === "string" && /^ord-ceo-[a-f0-9]{20}$/.test(i.orderId) })),
    digest: { lastSentDay: typeof digest.lastSentDay === "string" && /^\d{4}-\d{2}-\d{2}$/.test(digest.lastSentDay) ? digest.lastSentDay : null,
      pendingDelivery: object(value.outbox), resolved: Array.isArray(digest.resolved) ? digest.resolved.length : 0 } };
}

const CODE_RE = /^[A-Z0-9_:]{1,120}$/;
const ROLE_RE = /^[a-z0-9:-]{1,40}$/;
const enumCode = (v: unknown) => typeof v === "string" && CODE_RE.test(v) ? v : v === undefined ? undefined : "UNSPECIFIED";

/** Self-heal ledger: statuses, roles, codes, attempt counts and dates only (no record ids, no URLs). */
export function shapeSelfHeal(raw: unknown) {
  if (!object(raw)) return { present: false as const };
  const entries = Array.isArray(raw.entries) ? raw.entries.filter(object) : [];
  return {
    present: true as const,
    entries: entries.slice(0, 40).map(e => ({
      role: typeof e.role === "string" && ROLE_RE.test(e.role) ? e.role : "UNSPECIFIED",
      code: enumCode(e.code), status: enumCode(typeof e.status === "string" ? e.status.toUpperCase() : undefined), reason: enumCode(e.reason),
      attempts: Array.isArray(e.attempts) ? e.attempts.length : 0,
      lastAttemptAt: Array.isArray(e.attempts) && object(e.attempts.at(-1)) ? isoOrNull((e.attempts.at(-1) as Record<string, unknown>).createdAt) : null,
      detectedAt: isoOrNull(e.detectedAt), updatedAt: isoOrNull(e.updatedAt),
    })),
    notes: Array.isArray(raw.notes) ? raw.notes.filter(object).slice(0, 40).map(n => ({ role: typeof n.role === "string" && ROLE_RE.test(n.role) ? n.role : "UNSPECIFIED", code: enumCode(n.code) })) : [],
  };
}

/** Company orders: counts and dates; never order text. */
export function shapeCompanyOrders(company: unknown, now: number) {
  if (!object(company) || !Array.isArray(company.orders)) return { present: false as const };
  const orders = company.orders.filter(object);
  const open = orders.filter(o => !o.doneAt);
  return {
    present: true as const, total: orders.length, open: open.length,
    openSystem: open.filter(o => object(o.selfHeal)).length,
    openOwner: open.filter(o => !object(o.selfHeal)).length,
    openOldestAgeHours: open.map(o => Date.parse(String(o.at ?? o.createdAt ?? ""))).filter(Number.isFinite).map(t => Math.round((now - t) / 3_600_000)).sort((a, b) => b - a)[0] ?? null,
    newestAt: orders.map(o => isoOrNull(o.at ?? o.createdAt)).filter((v): v is string => !!v).sort().pop() ?? null,
  };
}

export function parseOwner(env: Record<string, string | undefined>): string {
  const owner = (env.DEFAULT_USER_ID ?? "").trim();
  if (!owner) throw new Error("DEFAULT_USER_ID_REQUIRED");
  if (owner.length > 500) throw new Error("OWNER_INVALID");
  return owner;
}


/** Why allow-listed findings do or do not become self-heal orders (counts per filter step only). */
export function shapeSelfHealCandidates(roleWork: unknown) {
  try {
    const audits = observeRoleAudits(roleWork);
    const latest = new Map<string, (typeof audits)[number]>();
    for (const a of audits) latest.set(a.role, a);
    const rows: Array<Record<string, unknown>> = [];
    for (const [role, audit] of latest) {
      const byCode = new Map<string, { total: number; noRecordId: number; notAllowed: number; noRecord: number; wrongRepo: number; notDraft: number; eligible: number }>();
      for (const f of audit.findings) {
        const c = byCode.get(f.code) ?? { total: 0, noRecordId: 0, notAllowed: 0, noRecord: 0, wrongRepo: 0, notDraft: 0, eligible: 0 };
        c.total++;
        const allowed = !!(SELF_HEAL_ALLOWLIST as Record<string, unknown>)[`${role}:${f.code}`] && !SELF_HEAL_DATA_ABSENCE_CODES.has(f.code);
        const record = f.recordId ? audit.records[f.recordId] : undefined;
        if (!allowed) c.notAllowed++;
        else if (!f.recordId) c.noRecordId++;
        else if (!record) c.noRecord++;
        else if (record.repo !== SELF_HEAL_REPOSITORY) c.wrongRepo++;
        else if (f.code === "PR_FAILING_CHECKS" && (record.draft !== true || !record.number)) c.notDraft++;
        else c.eligible++;
        byCode.set(f.code, c);
      }
      if ([...byCode.keys()].some(k => (SELF_HEAL_ALLOWLIST as Record<string, unknown>)[`${role}:${k}`]))
        rows.push({ role: ROLE_RE.test(role) ? role : "UNSPECIFIED", status: enumCode(audit.status.toUpperCase()), completedAt: isoOrNull(audit.completedAt), records: Object.keys(audit.records).length,
          codes: Object.fromEntries([...byCode].filter(([k]) => CODE_RE.test(k)).map(([k, v]) => [k, v])) });
    }
    return { audits: audits.length, roles: rows };
  } catch { return { error: "UNREADABLE" }; }
}

// Office wake: lets one trusted, always-on caller (KONG's 24/7 server) drive the bounded office cycle
// and nudge the Software Factory without GitHub Actions. Dependency-free on purpose (node built-ins only).
//
// Why a wake instead of an in-process timer: this web app is published as Autoscale, which only runs
// (and only bills) while a request is being served. The caller therefore starts a cycle with one signed
// POST and then calls `status` with `wait: true` while it is running. Each of those calls is held open
// for up to 15 seconds, so a request is in flight for practically the whole cycle: that is what keeps
// this instance alive and with CPU while the office works.
//
// Safety: off unless OFFICE_WAKE_ENABLED=true and OFFICE_WAKE_SECRET has 32+ characters. A request is an
// HMAC over "<timestamp>.<raw body>" with a five-minute clock window. A replayed request inside that
// window can only do what the original could: ask for a cycle that is single-flight and rate limited.
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

export const OFFICE_WAKE_PATH = "/api/integrations/office/wake";
export const OFFICE_WAKE_MAX_SKEW_MS = 5 * 60_000;
export const OFFICE_WAKE_MAX_BODY_BYTES = 1024;
/** `auto` wakes do not start a new office cycle sooner than this after the previous one ended. */
export const OFFICE_WAKE_MIN_INTERVAL_MS = 5 * 60_000;
/** `auto` wakes nudge the factory at most this often (the cloud workflow used the same two-hour cadence). */
export const OFFICE_WAKE_FACTORY_INTERVAL_MS = 2 * 60 * 60_000;
/** A `status` call with `wait: true` is held this long while a cycle runs (below the 30 s proxy timeout). */
export const OFFICE_WAKE_HOLD_MS = 15_000;

type Env = Readonly<Record<string, string | undefined>>;
export type OfficeWakeTarget = "auto" | "office" | "factory" | "both";
export type OfficeWakeAction = "wake" | "status";
export interface OfficeWakeRequest { action: OfficeWakeAction; target: OfficeWakeTarget; wait: boolean }

const TARGETS: readonly OfficeWakeTarget[] = ["auto", "office", "factory", "both"];
const SAFE_CODE = /^[A-Z][A-Z0-9_]{2,79}$/;

export function officeWakeSecret(env: Env): string | undefined {
  const secret = env.OFFICE_WAKE_SECRET?.trim();
  return secret && secret.length >= 32 ? secret : undefined;
}
export const officeWakeEnabled = (env: Env) => env.OFFICE_WAKE_ENABLED?.trim() === "true" && !!officeWakeSecret(env);

export function signOfficeWake(rawBody: string, timestampMs: number, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestampMs}.${rawBody}`).digest("hex")}`;
}

/** Throws a static code; never echoes the body, the signature or the secret. */
export function verifyOfficeWake(raw: unknown, signature: unknown, timestamp: unknown, secret: string | undefined, now: number): OfficeWakeRequest {
  if (!secret || secret.length < 32) throw Error("OFFICE_WAKE_NOT_CONFIGURED");
  if (!Buffer.isBuffer(raw) || raw.byteLength === 0 || raw.byteLength > OFFICE_WAKE_MAX_BODY_BYTES) throw Error("OFFICE_WAKE_BODY_INVALID");
  if (typeof timestamp !== "string" || !/^\d{13}$/.test(timestamp)) throw Error("OFFICE_WAKE_TIMESTAMP_INVALID");
  if (Math.abs(now - Number(timestamp)) > OFFICE_WAKE_MAX_SKEW_MS) throw Error("OFFICE_WAKE_TIMESTAMP_STALE");
  const body = raw.toString("utf8");
  const expected = Buffer.from(signOfficeWake(body, Number(timestamp), secret));
  const received = Buffer.from(typeof signature === "string" ? signature : "");
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) throw Error("OFFICE_WAKE_SIGNATURE_INVALID");
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { throw Error("OFFICE_WAKE_BODY_INVALID"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw Error("OFFICE_WAKE_BODY_INVALID");
  const { action, target, wait, ...rest } = parsed as Record<string, unknown>;
  if (Object.keys(rest).length > 0) throw Error("OFFICE_WAKE_BODY_INVALID");
  if (action !== "wake" && action !== "status") throw Error("OFFICE_WAKE_BODY_INVALID");
  const chosen = target === undefined ? "auto" : target;
  if (typeof chosen !== "string" || !TARGETS.includes(chosen as OfficeWakeTarget)) throw Error("OFFICE_WAKE_BODY_INVALID");
  if (wait !== undefined && typeof wait !== "boolean") throw Error("OFFICE_WAKE_BODY_INVALID");
  return { action, target: chosen as OfficeWakeTarget, wait: wait === true };
}

export interface OfficeCycleResult { reason: string; cycles?: number }
export interface OfficeWakeLast { runId: string; startedAt: string; endedAt: string; ok: boolean; reason: string; cycles?: number }
export interface OfficeWakeFactoryView { poked: boolean; operator: string }
export interface OfficeWakeView {
  state: "started" | "running" | "idle" | "cooldown" | "disabled";
  runId?: string;
  startedAt?: string;
  last?: OfficeWakeLast;
  factory?: OfficeWakeFactoryView;
}

export interface OfficeWakeDeps {
  env: Env;
  now: () => number;
  /** Runs one bounded office cycle and resolves with its final line; rejects with a static code. */
  runOffice: (signal: AbortSignal) => Promise<OfficeCycleResult>;
  /** Ends the factory loop's idle wait (same effect as a newly saved order) and reports the operator code. */
  pokeFactory?: () => OfficeWakeFactoryView | Promise<OfficeWakeFactoryView>;
  /** Read-only operator code for `status`. */
  factoryOperator?: () => string;
  log?: (message: string) => void;
}

const safeCode = (error: unknown, fallback: string) => {
  const message = error instanceof Error ? error.message : "";
  return SAFE_CODE.test(message) ? message : fallback;
};

export function createOfficeWake(deps: OfficeWakeDeps) {
  const log = deps.log ?? (() => {});
  let running: { runId: string; startedAt: string } | undefined;
  let last: OfficeWakeLast | undefined;
  let lastFactoryPokeAt: number | undefined;
  let controller: AbortController | undefined;
  let ended: Promise<void> | undefined;

  const view = (state: OfficeWakeView["state"], factory?: OfficeWakeFactoryView): OfficeWakeView => ({
    state,
    ...(running ? { runId: running.runId, startedAt: running.startedAt } : {}),
    ...(last ? { last } : {}),
    ...(factory ? { factory } : deps.factoryOperator ? { factory: { poked: false, operator: deps.factoryOperator() } } : {}),
  });

  function startOffice() {
    const startedAt = new Date(deps.now()).toISOString();
    const run = { runId: randomUUID(), startedAt };
    running = run;
    controller = new AbortController();
    const finish = (ok: boolean, reason: string, cycles?: number) => {
      last = { runId: run.runId, startedAt, endedAt: new Date(deps.now()).toISOString(), ok, reason, ...(cycles === undefined ? {} : { cycles }) };
      running = undefined;
      controller = undefined;
      log(`Office wake cycle ended: ${reason}`);
    };
    ended = Promise.resolve().then(() => deps.runOffice(controller!.signal)).then(
      result => finish(result.reason !== "unconfirmed", SAFE_CODE.test(result.reason.toUpperCase()) ? result.reason : "unknown",
        Number.isSafeInteger(result.cycles) ? result.cycles : undefined),
      error => finish(false, safeCode(error, "OFFICE_WAKE_CYCLE_FAILED")),
    );
  }

  return {
    status(): OfficeWakeView {
      if (!officeWakeEnabled(deps.env)) return { state: "disabled" };
      return view(running ? "running" : "idle");
    },
    async request(target: OfficeWakeTarget): Promise<OfficeWakeView> {
      if (!officeWakeEnabled(deps.env)) return { state: "disabled" };
      const now = deps.now();
      let factory: OfficeWakeFactoryView | undefined;
      const factoryDue = target === "factory" || target === "both"
        || (target === "auto" && (lastFactoryPokeAt === undefined || now - lastFactoryPokeAt >= OFFICE_WAKE_FACTORY_INTERVAL_MS));
      if (factoryDue && deps.pokeFactory) {
        try { factory = await deps.pokeFactory(); lastFactoryPokeAt = now; }
        catch { factory = { poked: false, operator: "FACTORY_OPERATOR_STATUS_UNAVAILABLE" }; }
      }
      if (target === "factory") return view(running ? "running" : "idle", factory);
      if (running) return view("running", factory);
      if (target === "auto" && last && now - Date.parse(last.endedAt) < OFFICE_WAKE_MIN_INTERVAL_MS) return view("cooldown", factory);
      startOffice();
      return view("started", factory);
    },
    /** Resolves when the running cycle ends; already resolved when none is running. */
    whenIdle(): Promise<void> { return running && ended ? ended : Promise.resolve(); },
    /** Server shutdown: asks the running cycle to settle (SIGTERM to the child). */
    stop() { controller?.abort(); },
  };
}

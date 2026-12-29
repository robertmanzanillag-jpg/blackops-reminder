/** Mac side of the owner's repair inbox (contract: docs/office-repair-link.md, protocol "ceo-private-v1").
 *
 * This module only moves signed messages. Nothing received is ever run, opened as a path or taken as a
 * permission, and it decides no repair: that belongs to the RepairExecutor given by the caller. The texts of an order are
 * untrusted data. The only thing an approval ever authorizes is DECISION_PURPOSE, for one candidate.
 *
 * Node built-ins only. Erasable TypeScript, so Node >= 22.18 can load it without a build. */
import { execFile } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import { join, resolve } from "node:path";

export const LINK_PATH = "/api/integrations/office-repairs/link";
export const PROTOCOL = "ceo-private-v1";
export const DECISION_PURPOSE = "apply_secondary_development";
export const STAGES = ["diagnosing", "repairing", "testing", "reviewing", "awaiting_approval", "applied", "failed", "reverted"] as const;
export type Stage = typeof STAGES[number];

/** Limits of the server. Checked here first, so a refused message is never sent. */
const MAX_BYTES = 16_384, MAX_REPLY = 32_768, MAX_EVENTS = 60, WORK_EVENTS = 52, MAX_EVIDENCE = 12, CLOCK_MS = 5 * 60_000;
const NEXT: Record<"none" | Stage, readonly Stage[]> = {
  none: ["diagnosing", "failed"],
  diagnosing: ["diagnosing", "repairing", "failed"],
  repairing: ["repairing", "testing", "failed"],
  testing: ["testing", "repairing", "reviewing", "failed"],
  reviewing: ["reviewing", "repairing", "awaiting_approval", "failed"],
  awaiting_approval: ["repairing", "applied", "failed"],
  applied: ["reverted"], failed: [], reverted: [],
};
const WORK: readonly Stage[] = ["diagnosing", "repairing", "testing", "reviewing"];
const KEPT_FINISHED = 100, MAX_FAULTS = 5;

/** Untrusted text written by a person. Never a command, a path or a permission. */
export type OrderText = Readonly<{ delivery: string; problem: string; expected: string }>;
export type Report = {
  stage: Stage; summary: string;
  tests?: { passed: number; failed: number };
  /** SHA-256 of the exact change. Required for awaiting_approval and applied. */
  candidate?: string;
  evidence?: Array<{ label: string; sha256: string }>;
};
export type Decision = Readonly<{
  delivery: string; candidate: string; value: "approved" | "rejected"; at: string; purpose: typeof DECISION_PURPOSE;
  /** True when an earlier call for this candidate started and its result was never saved: check before repeating. */
  resumed: boolean;
}>;
export type WorkContext = Readonly<{
  /** Aborted when the owner closes the order or the connector stops. */
  signal: AbortSignal;
  /** Work events (diagnosing..reviewing) still available. At 0 only a closing stage can be reported. */
  workEventsLeft: number;
}>;
export interface RepairExecutor {
  /** Keep the order durably. Called again with the same delivery after a crash. May return the digest (64 hex)
   * of its own durable record, which becomes the receipt. Throwing means "not received yet". */
  acceptOrder(order: OrderText, context: WorkContext): Promise<{ receipt?: string } | void>;
  /** What comes after `last`, or null when there is nothing new. May take as long as the work takes.
   * Never called twice at once for an order; after a restart it is called again with the same `last`. */
  nextReport(order: OrderText, last: Readonly<Report> | null, context: WorkContext): Promise<Report | null>;
  /** approved: apply exactly `candidate` in the second private copy, never in production, and return applied, failed
   * or repairing. rejected: return repairing or failed. Must be idempotent for the same candidate. */
  applyDecision(order: OrderText, decision: Decision, context: WorkContext): Promise<Report>;
  /** The order ended without the executor: leave it. */
  orderClosed?(delivery: string, reason: "closed_by_owner" | "unknown_to_office" | "halted"): void | Promise<void>;
}

/** Safe to log: codes and delivery ids, never order texts, keys, signatures or error messages. */
export type LinkEvent = { type: "online" | "offline" | "order_received" | "order_unknown" | "reported" | "finished" | "dropped" | "decision" | "decision_refused" | "executor_fault"; delivery?: string; stage?: Stage; code?: string; retryInMs?: number };
export type LinkOptions = {
  /** Origin of the office, for example https://example.com */
  url: string;
  /** Private directory for the key and the state. Created with mode 0700. */
  directory: string;
  executor: RepairExecutor;
  onEvent?: (event: LinkEvent) => void;
  /** Tests only: accept http:// for 127.0.0.1, [::1] and localhost. */
  allowHttpLoopback?: boolean;
  /** Orders repaired at the same time. */
  maxConcurrent?: number;
  /** An approval older than this is ignored until the owner renews it. */
  approvalMaxAgeMs?: number;
  idleMs?: number; activeMs?: number; probeMs?: number; requestTimeoutMs?: number;
  backoffBaseMs?: number; backoffMaxMs?: number; callbackGraceMs?: number; stopGraceMs?: number;
  now?: () => number;
};

export class OfficeLinkError extends Error {
  readonly code: string;
  readonly retryAfterMs: number;
  /** Nothing improves by retrying soon (signature, clock, setup). */
  readonly slow: boolean;
  constructor(code: string, options: { retryAfterMs?: number; slow?: boolean } = {}) {
    super(code); this.name = "OfficeLinkError"; this.code = code; this.retryAfterMs = options.retryAfterMs || 0; this.slow = !!options.slow;
  }
}
/** The office refused a message of one order for good. */
class Refused extends Error { readonly status: number; readonly code: string; constructor(status: number, code: string) { super(code); this.status = status; this.code = code; } }

type LinkedEvent = Report & { seq: number; evidence: Array<{ label: string; sha256: string }> };
type Order = {
  delivery: string; content: string; problem: string; expected: string; receipt: string;
  phase: "received" | "accepted" | "recorded" | "finished" | "dropped";
  events: LinkedEvent[]; sent: number; faults: number; applying?: string; ended?: number;
};
type State = { version: 1; recipient: string; orders: Order[] };
type Settled = { ok: true; value: any } | { ok: false };
type Job = { kind: string; abort: AbortController; settled?: Settled; done: Promise<void> };
type Json = Record<string, any>;

const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const isDigest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value) && !/^0+$/.test(value);
const isObject = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
const hasExactly = (value: unknown, keys: string[]): value is Json => isObject(value) && Object.keys(value).sort().join() === [...keys].sort().join();
const isText = (value: unknown, min: number, max: number): value is string => typeof value === "string" && value === value.trim() && value.length >= min && value.length <= max && !/[\u0000]|\p{Surrogate}/u.test(value);
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isOpen = (order: Order) => order.phase !== "finished" && order.phase !== "dropped";
const textOf = (order: Order): OrderText => Object.freeze({ delivery: order.delivery, problem: order.problem, expected: order.expected });
const requireReply = (ok: boolean) => { if (!ok) throw new OfficeLinkError("BAD_REPLY"); };

/** Fits a text written by the executor in the limit of the server without cutting an emoji. */
export function fitText(value: unknown, max: number): string {
  const clean = String(value ?? "").replace(/\p{Surrogate}/gu, "\uFFFD").replace(/\u0000/g, "").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd()}…`;
}
const pause = (ms: number, signal?: AbortSignal) => new Promise<void>(done => {
  if (signal?.aborted) return done();
  const end = () => { clearTimeout(timer); signal?.removeEventListener("abort", end); done(); };
  const timer = setTimeout(end, ms); signal?.addEventListener("abort", end, { once: true });
});

// ---- private files ----
async function privateDirectory(path: string) {
  const directory = resolve(path);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await fs.lstat(directory);
  if (!info.isDirectory() || info.mode & 0o022 || (process.getuid && info.uid !== process.getuid())) throw new OfficeLinkError("DIRECTORY_NOT_PRIVATE");
  return directory;
}
async function readPrivate(path: string): Promise<string | null> {
  let file;
  try { file = await fs.open(path, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (error: any) { if (error?.code === "ENOENT") return null; throw new OfficeLinkError("PRIVATE_FILE_UNREADABLE"); }
  try {
    const info = await file.stat();
    if (!info.isFile() || info.mode & 0o077 || (process.getuid && info.uid !== process.getuid())) throw new OfficeLinkError("PRIVATE_FILE_PERMISSIONS");
    return await file.readFile("utf8");
  } finally { await file.close(); }
}
/** The whole new file or the whole old one, also after a power cut. */
async function writePrivate(directory: string, name: string, text: string, exclusive = false) {
  const target = join(directory, name), temporary = join(directory, `.${name}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    const file = await fs.open(temporary, "wx", 0o600);
    try { await file.writeFile(text); await file.sync(); } finally { await file.close(); }
    if (exclusive) await fs.link(temporary, target); else await fs.rename(temporary, target);
  } finally { await fs.rm(temporary, { force: true }); }
  const parent = await fs.open(directory, "r");
  try { await parent.sync(); } finally { await parent.close(); }
}

async function loadIdentity(directory: string, create: boolean) {
  let pem = await readPrivate(join(directory, "private.pem"));
  if (pem === null) {
    if (!create) throw new OfficeLinkError("KEY_MISSING");
    const fresh = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    // Two first uses at once: only one key wins and both read that one.
    await writePrivate(directory, "private.pem", fresh, true).catch((error: any) => { if (error?.code !== "EEXIST") throw new OfficeLinkError("KEY_NOT_SAVED"); });
    pem = await readPrivate(join(directory, "private.pem"));
  }
  let key: KeyObject;
  try { key = createPrivateKey(pem!); } catch { throw new OfficeLinkError("KEY_INVALID"); }
  if (key.asymmetricKeyType !== "ed25519") throw new OfficeLinkError("KEY_INVALID");
  const open = createPublicKey(key);
  return { key, recipient: sha(open.export({ type: "spki", format: "der" })), publicKeyPem: open.export({ type: "spki", format: "pem" }).toString() };
}
/** Creates the key on first use. Returns only the public half: publicKeyPem is the value of OFFICE_REPAIR_LINK_PUBLIC_KEY. */
export async function prepareIdentity(path: string): Promise<{ publicKeyPem: string; recipient: string }> {
  const directory = await privateDirectory(path);
  const { publicKeyPem, recipient } = await loadIdentity(directory, await readPrivate(join(directory, "state.json")) === null);
  return { publicKeyPem, recipient };
}

/** Start time of a process, so a pid reused after a reboot is not taken for the old owner of the lock. */
const startedAt = (pid: number) => new Promise<number | null>(done => execFile("ps", ["-o", "lstart=", "-p", String(pid)], { env: { PATH: "/bin:/usr/bin", LC_ALL: "C", TZ: "UTC" } }, (error, out) => {
  const time = Date.parse(`${String(out).trim()} UTC`); done(error || Number.isNaN(time) ? null : time);
}));
async function lock(directory: string): Promise<() => Promise<void>> {
  const path = join(directory, "lock"), mine = JSON.stringify({ pid: process.pid, started: await startedAt(process.pid), id: randomBytes(8).toString("hex") });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await writePrivate(directory, "lock", mine, true);
      return async () => { if (await readPrivate(path).catch(() => null) === mine) await fs.rm(path, { force: true }); };
    } catch (error: any) { if (error?.code !== "EEXIST") throw new OfficeLinkError("LOCK_FAILED"); }
    const held = await readPrivate(path);
    if (held === null) continue;
    let owner: Json; try { owner = JSON.parse(held); } catch { throw new OfficeLinkError("LOCK_INVALID"); }
    if (!Number.isSafeInteger(owner?.pid) || owner.pid < 1) throw new OfficeLinkError("LOCK_INVALID");
    let alive = true; try { process.kill(owner.pid, 0); } catch (error: any) { alive = error?.code !== "ESRCH"; }
    if (alive) {
      const started = await startedAt(owner.pid);
      // Without a sure answer the lock is respected.
      if (started === null || typeof owner.started !== "number" || Math.abs(started - owner.started) <= 2000) throw new OfficeLinkError("ALREADY_RUNNING");
    }
    const stale = join(directory, `.lock.${randomBytes(6).toString("hex")}`);
    try { await fs.rename(path, stale); } catch { continue; }
    // Someone else took it over in between: give it back.
    if (await readPrivate(stale) !== held) { await fs.link(stale, path).catch(() => undefined); await fs.rm(stale, { force: true }); throw new OfficeLinkError("ALREADY_RUNNING"); }
    await fs.rm(stale, { force: true });
  }
  throw new OfficeLinkError("ALREADY_RUNNING");
}

function readState(raw: string | null, recipient: string): State {
  if (raw === null) return { version: 1, recipient, orders: [] };
  let state: any; try { state = JSON.parse(raw); } catch { throw new OfficeLinkError("STATE_INVALID"); }
  const okOrder = (o: any) => isObject(o) && isDigest(o.delivery) && isDigest(o.content) && isDigest(o.receipt) && typeof o.problem === "string" && typeof o.expected === "string"
    && ["received", "accepted", "recorded", "finished", "dropped"].includes(o.phase) && isCount(o.faults) && isCount(o.sent) && Array.isArray(o.events) && o.sent <= o.events.length && o.events.length - o.sent <= 1
    && o.events.every((e: any, i: number) => isObject(e) && e.seq === i + 1 && STAGES.includes(e.stage) && typeof e.summary === "string" && Array.isArray(e.evidence));
  if (!isObject(state) || state.version !== 1 || !Array.isArray(state.orders) || !state.orders.every(okOrder)) throw new OfficeLinkError("STATE_INVALID");
  if (state.recipient !== recipient) throw new OfficeLinkError("STATE_OF_ANOTHER_KEY");
  return state as State;
}

function endpoint(raw: string, httpLoopback: boolean) {
  let url: URL; try { url = new URL(raw); } catch { throw new OfficeLinkError("URL_INVALID"); }
  const loopback = httpLoopback && url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (url.protocol !== "https:" && !loopback) throw new OfficeLinkError("HTTPS_REQUIRED");
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") throw new OfficeLinkError("URL_INVALID");
  return url.origin + LINK_PATH;
}

/** Shape and rules of a report. Throws when the executor broke them. */
function linkedEvent(raw: unknown, order: Order, allowed: readonly Stage[], candidate?: string): LinkedEvent {
  const bad = (code: string): never => { throw new OfficeLinkError(code); };
  if (!isObject(raw) || !STAGES.includes(raw.stage)) return bad("REPORT_INVALID");
  const seq = order.events.length + 1, stage = raw.stage as Stage, current = order.events.at(-1)?.stage;
  if (!allowed.includes(stage) || !NEXT[current || "none"].includes(stage)) return bad("REPORT_STAGE_INVALID");
  const summary = fitText(raw.summary, 500), evidence = raw.evidence ?? [], tests = raw.tests;
  if (!summary || !Array.isArray(evidence) || evidence.length > MAX_EVIDENCE) return bad("REPORT_INVALID");
  const items = evidence.map((item: any) => { const label = fitText(item?.label, 80); return label && isDigest(item?.sha256) ? { label, sha256: item.sha256 as string } : bad("REPORT_INVALID"); });
  if (tests !== undefined && !(isObject(tests) && isCount(tests.passed) && isCount(tests.failed))) return bad("REPORT_INVALID");
  if (raw.candidate !== undefined && !isDigest(raw.candidate)) return bad("REPORT_INVALID");
  if (stage === "awaiting_approval" && (!raw.candidate || !tests || tests.passed < 1 || tests.failed > 0 || !items.length)) return bad("REPORT_EVIDENCE_REQUIRED");
  if (stage === "applied" && raw.candidate !== candidate) return bad("REPORT_CANDIDATE_CHANGED");
  if ((WORK.includes(stage) && seq > WORK_EVENTS) || (stage === "awaiting_approval" && seq > MAX_EVENTS - 2)) return bad("EVENTS_EXHAUSTED");
  return { seq, stage, summary, ...(tests ? { tests: { passed: tests.passed, failed: tests.failed } } : {}), ...(raw.candidate ? { candidate: raw.candidate } : {}), evidence: items };
}

export class OfficeLink {
  readonly publicKeyPem: string;
  readonly recipient: string;
  #key: KeyObject; #url: string; #directory: string; #state: State; #unlock: () => Promise<void>; #executor: RepairExecutor;
  #o: Required<Omit<LinkOptions, "url" | "directory" | "executor" | "allowHttpLoopback">>;
  #jobs = new Map<string, Job>(); #probed = new Map<string, number>(); #retryAt = new Map<string, number>();
  #stop = new AbortController(); #busy = false; #running = false; #closed?: Promise<void>; #writes: Promise<void> = Promise.resolve();

  private constructor(options: LinkOptions, url: string, directory: string, identity: Awaited<ReturnType<typeof loadIdentity>>, state: State, unlock: () => Promise<void>) {
    this.#key = identity.key; this.publicKeyPem = identity.publicKeyPem; this.recipient = identity.recipient;
    this.#url = url; this.#directory = directory; this.#state = state; this.#unlock = unlock; this.#executor = options.executor;
    const given = Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined));
    this.#o = { onEvent: () => undefined, maxConcurrent: 1, approvalMaxAgeMs: 24 * 3_600_000, idleMs: 30_000, activeMs: 5_000, probeMs: 60_000, requestTimeoutMs: 45_000,
      backoffBaseMs: 5_000, backoffMaxMs: 5 * 60_000, callbackGraceMs: 250, stopGraceMs: 5_000, now: Date.now, ...given };
  }
  /** One connector per directory. Refuses to start with a damaged state, a missing key or loose permissions. */
  static async open(options: LinkOptions): Promise<OfficeLink> {
    const url = endpoint(options.url, options.allowHttpLoopback === true), directory = await privateDirectory(options.directory), unlock = await lock(directory);
    try {
      for (const name of await fs.readdir(directory)) if (/^\.state\.json\.[0-9a-f]+\.tmp$/.test(name)) await fs.rm(join(directory, name), { force: true });
      const raw = await readPrivate(join(directory, "state.json"));
      const identity = await loadIdentity(directory, raw === null);
      return new OfficeLink(options, url, directory, identity, readState(raw, identity.recipient), unlock);
    } catch (error) { await unlock(); throw error; }
  }

  /** Works until the signal is aborted, then closes. Network and server failures never end it; a local disk failure does. */
  async run(signal: AbortSignal): Promise<void> {
    if (this.#running) throw new OfficeLinkError("ALREADY_RUNNING");
    this.#running = true;
    const stop = () => this.#stop.abort();
    if (signal.aborted) stop(); else signal.addEventListener("abort", stop, { once: true });
    let failures = 0;
    try {
      while (!this.#stop.signal.aborted) {
        let wait: number;
        try {
          const { active } = await this.tick();
          if (failures) this.#emit({ type: "online" });
          failures = 0; wait = active ? this.#o.activeMs : this.#o.idleMs;
        } catch (error) {
          if (this.#stop.signal.aborted) break;
          if (!(error instanceof OfficeLinkError) || error.code === "STATE_NOT_SAVED") throw error;
          const { backoffBaseMs: base, backoffMaxMs: max } = this.#o, step = error.slow ? max : Math.min(max, base * 2 ** Math.min(failures, 20));
          failures++;
          wait = Math.round(Math.min(max, Math.max(step * (0.5 + Math.random() / 2), error.retryAfterMs)));
          this.#emit({ type: "offline", code: error.code, retryInMs: wait });
        }
        await pause(wait, this.#stop.signal);
      }
    } finally { signal.removeEventListener("abort", stop); await this.close(); }
  }

  /** Stops, waits briefly for the executor and releases the directory. Safe to repeat. */
  close(): Promise<void> {
    return this.#closed ??= (async () => {
      this.#stop.abort();
      for (const job of this.#jobs.values()) job.abort.abort();
      const patience = new AbortController();
      await Promise.race([Promise.all([...this.#jobs.values()].map(job => job.done)), pause(this.#o.stopGraceMs, patience.signal)]);
      patience.abort();
      while (this.#busy) await pause(5);
      await this.#writes.catch(() => undefined);
      await this.#unlock();
    })();
  }

  /** The executor undid an applied change. Saved now and sent on the next round. */
  async reportReverted(delivery: string, summary: string): Promise<void> {
    if (this.#stop.signal.aborted) throw new OfficeLinkError("STOPPED");
    const order = this.#find(delivery);
    if (!order || order.phase === "dropped" || order.sent < order.events.length || order.events.at(-1)?.stage !== "applied") throw new OfficeLinkError("NOT_APPLIED");
    order.events.push(linkedEvent({ stage: "reverted", summary }, order, ["reverted"]));
    order.phase = "recorded"; await this.#save();
  }

  /** One round: send what is saved, one poll, check for closed orders, let the executor advance. */
  async tick(): Promise<{ active: boolean }> {
    if (this.#stop.signal.aborted) throw new OfficeLinkError("STOPPED");
    if (this.#busy) throw new OfficeLinkError("BUSY");
    this.#busy = true;
    try {
      for (const order of this.#open()) await this.#guard(order, () => this.#flush(order));
      const received = await this.#poll();
      for (const order of this.#open()) await this.#guard(order, () => this.#probe(order));
      let slots = this.#o.maxConcurrent - [...this.#jobs.values()].filter(job => job.kind === "work" && !job.settled).length;
      for (const order of this.#open()) {
        const last = order.events.at(-1);
        if (order.phase !== "recorded" || order.sent < order.events.length || last?.stage === "awaiting_approval" || last?.stage === "applied") continue;
        if (!this.#jobs.has(order.delivery) && slots-- <= 0) continue;
        await this.#guard(order, () => this.#work(order));
      }
      return { active: received || this.#open().some(order => order.phase !== "recorded" || order.sent < order.events.length || order.events.at(-1)?.stage !== "awaiting_approval" || this.#jobs.has(order.delivery)) };
    } finally { this.#busy = false; }
  }

  #open() { return this.#state.orders.filter(isOpen); }
  #find(delivery: string) { return this.#state.orders.find(order => order.delivery === delivery); }
  #emit(event: LinkEvent) { try { this.#o.onEvent(event); } catch { /* a broken logger must not stop the link */ } }
  #save(): Promise<void> {
    const finished = this.#state.orders.filter(order => !isOpen(order)).sort((a, b) => (a.ended || 0) - (b.ended || 0));
    const old = new Set(finished.slice(0, Math.max(0, finished.length - KEPT_FINISHED)));
    this.#state.orders = this.#state.orders.filter(order => !old.has(order));
    const text = JSON.stringify(this.#state);
    return this.#writes = this.#writes.then(() => writePrivate(this.#directory, "state.json", text)).catch(() => { throw new OfficeLinkError("STATE_NOT_SAVED"); });
  }

  // ---- signed request ----
  async #send(message: Json): Promise<Json> {
    const body = Buffer.from(JSON.stringify({ protocol: PROTOCOL, at: new Date(this.#o.now()).toISOString(), nonce: randomBytes(32).toString("hex"), message }), "utf8");
    if (body.length > MAX_BYTES) throw new Refused(400, "MESSAGE_TOO_LARGE");
    let response: Response, text: string;
    try {
      response = await fetch(this.#url, { method: "POST", body, redirect: "error", signal: AbortSignal.any([this.#stop.signal, AbortSignal.timeout(this.#o.requestTimeoutMs)]),
        // A new connection each time: a kept one can stay tied to an instance that is shutting down.
        headers: { connection: "close", "content-type": "application/json", "x-ceo-link-signature": sign(null, body, this.#key).toString("base64") } });
      text = await readLimited(response);
    } catch (error) { throw error instanceof OfficeLinkError ? error : new OfficeLinkError("NETWORK"); }
    let json: unknown; try { json = JSON.parse(text); } catch { json = undefined; }
    if (response.status === 200) { if (!isObject(json) || typeof json.type !== "string") throw new OfficeLinkError("BAD_REPLY"); return json; }
    // Only a refusal written by the inbox itself counts; a page from a proxy proves nothing about an order.
    const code = isObject(json) && typeof json.code === "string" && /^REPAIR_[A-Z_]{1,60}$/.test(json.code) ? json.code : "";
    const seconds = Number(response.headers.get("retry-after")), retryAfterMs = seconds > 0 ? seconds * 1000 : 0;
    if (code && message.type !== "poll" && [400, 403, 404, 409, 410, 422].includes(response.status)) throw new Refused(response.status, code);
    throw new OfficeLinkError(code || `HTTP_${response.status}`, { retryAfterMs, slow: response.status < 500 && response.status !== 429 && code !== "REPAIR_LINK_REPLAYED" });
  }
  /** A refusal concerns only its order: the others go on. */
  async #guard(order: Order, work: () => Promise<void>): Promise<void> {
    if (!isOpen(order)) return;
    try { await work(); } catch (error) {
      if (!(error instanceof Refused)) throw error;
      const reason = error.status === 410 && error.code === "REPAIR_ORDER_CLOSED" ? "closed_by_owner" as const : error.status === 404 && error.code === "REPAIR_DELIVERY_UNKNOWN" ? "unknown_to_office" as const : "halted" as const;
      await this.#end(order, "dropped");
      this.#emit({ type: "dropped", delivery: order.delivery, code: error.code });
      try { await this.#executor.orderClosed?.(order.delivery, reason); } catch { this.#emit({ type: "executor_fault", delivery: order.delivery, code: "ORDER_CLOSED" }); }
    }
  }
  async #end(order: Order, phase: "finished" | "dropped") {
    order.phase = phase; order.ended = this.#o.now(); delete order.applying;
    const job = this.#jobs.get(order.delivery); job?.abort.abort(); if (job?.settled) this.#jobs.delete(order.delivery);
    this.#probed.delete(order.delivery); this.#retryAt.delete(order.delivery);
    await this.#save();
  }

  // ---- messages ----
  async #poll(): Promise<boolean> {
    const reply = await this.#send({ type: "poll" });
    if (reply.type === "empty") { requireReply(hasExactly(reply, ["type"])); return false; }
    if (reply.type === "offer") {
      const p = reply.payload;
      requireReply(hasExactly(reply, ["type", "payload"]) && hasExactly(p, ["delivery", "recipient", "content", "problem", "expected"]) && isDigest(p.delivery) && p.recipient === this.recipient
        && isText(p.problem, 10, 1500) && isText(p.expected, 5, 600) && p.content === sha(JSON.stringify([p.problem, p.expected])));
      let order = this.#find(p.delivery);
      // The same delivery with another text is not the same order: what was saved first stays.
      if (order) requireReply(order.content === p.content);
      else {
        order = { delivery: p.delivery, content: p.content, problem: p.problem, expected: p.expected, receipt: randomBytes(32).toString("hex"), phase: "received", events: [], sent: 0, faults: 0 };
        this.#state.orders.push(order); await this.#save();
        this.#emit({ type: "order_received", delivery: order.delivery });
      }
      await this.#guard(order, () => this.#receive(order));
      return isOpen(order);
    }
    if (reply.type === "check") {
      const c = reply.challenge;
      requireReply(hasExactly(reply, ["type", "challenge"]) && hasExactly(c, ["delivery", "recipient", "content"]) && isDigest(c.delivery) && isDigest(c.content) && c.recipient === this.recipient);
      const order = this.#find(c.delivery);
      if (!order) {
        // This computer never kept it, so it must not claim that it did.
        this.#emit({ type: "order_unknown", delivery: c.delivery });
        const answer = await this.#send({ type: "witness", delivery: c.delivery, value: null }).catch(error => { if (error instanceof Refused) return null; throw error; });
        requireReply(!answer || (answer.type === "pending" && answer.delivery === c.delivery));
        return false;
      }
      requireReply(order.content === c.content);
      await this.#guard(order, () => this.#receive(order));
      return isOpen(order);
    }
    if (reply.type === "decision") { await this.#decision(reply); return true; }
    throw new OfficeLinkError("BAD_REPLY");
  }

  async #receive(order: Order) {
    const seen = await this.#observe(order);
    if (order.phase === "received") {
      const result = await this.#job(order, "accept", context => this.#executor.acceptOrder(textOf(order), context));
      if (!result) return;
      const receipt = result.ok ? result.value?.receipt : undefined;
      if (!result.ok || (receipt !== undefined && !isDigest(receipt))) { await this.#fault(order, "ACCEPT"); return; }
      if (receipt) order.receipt = receipt;
      order.phase = "accepted"; order.faults = 0; await this.#save();
    }
    if (order.phase !== "accepted") return;
    if (!seen) {
      const reply = await this.#send({ type: "witness", delivery: order.delivery, value: { delivery: order.delivery, recipient: this.recipient, content: order.content, commit: order.receipt } });
      requireReply(hasExactly(reply, ["type", "delivery", "receipt"]) && reply.type === "recorded" && reply.delivery === order.delivery && reply.receipt === order.receipt);
    }
    order.phase = "recorded"; await this.#save();
  }
  /** True when the office already holds our receipt. Also the way to learn that the owner closed an order. */
  async #observe(order: Order): Promise<boolean> {
    const reply = await this.#send({ type: "observed", delivery: order.delivery });
    this.#probed.set(order.delivery, this.#o.now());
    if (reply.type === "recorded") {
      requireReply(hasExactly(reply, ["type", "delivery", "receipt"]) && reply.delivery === order.delivery && isDigest(reply.receipt));
      if (reply.receipt !== order.receipt) throw new Refused(409, "REPAIR_RECEIPT_CONFLICT");
      return true;
    }
    const c = reply.challenge;
    requireReply(reply.type === "check" && hasExactly(reply, ["type", "challenge"]) && hasExactly(c, ["delivery", "recipient", "content"]) && c.delivery === order.delivery && c.recipient === this.recipient && c.content === order.content);
    return false;
  }
  async #probe(order: Order) {
    if (this.#o.now() - (this.#probed.get(order.delivery) ?? 0) < this.#o.probeMs) return;
    if (order.phase === "recorded") await this.#observe(order); else await this.#receive(order);
  }

  async #flush(order: Order) {
    if (order.phase !== "recorded" || order.sent >= order.events.length) return;
    const event = order.events[order.sent];
    const reply = await this.#send({ type: "progress", delivery: order.delivery, event });
    requireReply(hasExactly(reply, ["type", "delivery", "seq"]) && reply.type === "accepted" && reply.delivery === order.delivery && reply.seq === event.seq);
    order.sent++;
    this.#emit({ type: "reported", delivery: order.delivery, stage: event.stage });
    if (["applied", "failed", "reverted"].includes(event.stage)) { await this.#end(order, "finished"); this.#emit({ type: "finished", delivery: order.delivery, stage: event.stage }); }
    else await this.#save();
  }
  /** Saved before it is sent, so every retry repeats exactly the same event. */
  async #report(order: Order, event: LinkedEvent) {
    order.events.push(event); order.faults = 0; delete order.applying; this.#retryAt.delete(order.delivery);
    await this.#save(); await this.#flush(order);
  }

  // ---- executor ----
  /** One call at a time per order. Returns undefined while it is still running, so polling never waits for a repair. */
  async #job(order: Order, kind: string, call: (context: WorkContext) => Promise<unknown>): Promise<Settled | undefined> {
    let job = this.#jobs.get(order.delivery);
    if (!job) {
      if (this.#stop.signal.aborted || this.#o.now() < (this.#retryAt.get(order.delivery) ?? 0)) return undefined;
      const abort = new AbortController(), created: Job = { kind, abort, done: Promise.resolve() };
      const context: WorkContext = Object.freeze({ signal: abort.signal, workEventsLeft: Math.max(0, WORK_EVENTS - order.events.length) });
      created.done = (async () => call(context))().then(value => { created.settled = { ok: true, value }; }, () => { created.settled = { ok: false }; })
        .then(() => { if (!isOpen(order)) this.#jobs.delete(order.delivery); });
      this.#jobs.set(order.delivery, job = created);
    }
    if (job.kind !== kind) return undefined;
    if (!job.settled) { const early = new AbortController(); await Promise.race([job.done, pause(this.#o.callbackGraceMs, early.signal)]); early.abort(); }
    // Cut short by a stop: whatever it returned is not a result. It is asked again after the restart.
    if (!job.settled || job.abort.signal.aborted) return undefined;
    this.#jobs.delete(order.delivery);
    return job.settled;
  }
  async #work(order: Order) {
    const last = order.events.at(-1), shown = last ? structuredClone(last) as Report & { seq?: number } : null;
    if (shown) delete shown.seq;
    const result = await this.#job(order, "work", context => this.#executor.nextReport(textOf(order), shown, context));
    if (!result) return;
    if (result.ok && result.value === null) return;
    await this.#outcome(order, result, STAGES.filter(stage => stage !== "applied" && stage !== "reverted"));
  }
  async #outcome(order: Order, result: Settled, allowed: readonly Stage[], candidate?: string) {
    let event: LinkedEvent;
    try { if (!result.ok) throw new OfficeLinkError("THREW"); event = linkedEvent(result.value, order, allowed, candidate); }
    catch (error) { return this.#fault(order, error instanceof OfficeLinkError ? error.code : "REPORT_INVALID"); }
    await this.#report(order, event);
  }
  /** Retried with a growing pause; after MAX_FAULTS the owner sees a failure instead of a silent wait. */
  async #fault(order: Order, code: string) {
    order.faults++;
    this.#emit({ type: "executor_fault", delivery: order.delivery, code });
    const final = code === "EVENTS_EXHAUSTED" || code === "REPORT_CANDIDATE_CHANGED";
    if (order.phase === "recorded" && (final || order.faults >= MAX_FAULTS)) {
      const summary = code === "EVENTS_EXHAUSTED" ? "Se agotaron los avances permitidos para esta orden." : code === "REPORT_CANDIDATE_CHANGED" ? "La Mac informó un cambio distinto del aprobado. No se da por aplicado."
        : order.applying ? "La Mac no pudo confirmar que aplicó el cambio aprobado." : "El ejecutor de la Mac falló varias veces seguidas.";
      return this.#report(order, { seq: order.events.length + 1, stage: "failed", summary, evidence: [] });
    }
    this.#retryAt.set(order.delivery, this.#o.now() + Math.min(this.#o.backoffMaxMs, this.#o.backoffBaseMs * 2 ** Math.min(order.faults - 1, 20)));
    await this.#save();
  }

  /** Nothing is ever applied from saved state: only from a decision the office has just sent. */
  async #decision(reply: Json) {
    requireReply(hasExactly(reply, ["type", "delivery", "candidate", "value", "at", "purpose"]) && isDigest(reply.delivery) && isDigest(reply.candidate) && ["approved", "rejected"].includes(reply.value)
      && reply.purpose === DECISION_PURPOSE && typeof reply.at === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(reply.at) && Number.isFinite(Date.parse(reply.at)));
    const { delivery, candidate, value, at } = reply, order = this.#find(delivery), refuse = (code: string) => this.#emit({ type: "decision_refused", delivery, code });
    if (!order) return refuse("ORDER_UNKNOWN");
    const last = order.events.at(-1);
    if (order.phase !== "recorded" || last?.stage !== "awaiting_approval" || order.sent < order.events.length) return refuse("NOT_AWAITING");
    if (last.candidate !== candidate) return refuse("CANDIDATE_MISMATCH");
    if (!this.#jobs.has(delivery)) {
      const age = this.#o.now() - Date.parse(at);
      if (value === "approved" && age > this.#o.approvalMaxAgeMs) return refuse("APPROVAL_EXPIRED");
      if (age < -CLOCK_MS) return refuse("DECISION_FROM_THE_FUTURE");
    }
    await this.#guard(order, async () => {
      let resumed = false;
      if (!this.#jobs.has(delivery)) {
        if (this.#o.now() < (this.#retryAt.get(delivery) ?? 0)) return;
        await this.#observe(order); // last chance to learn that the owner closed it
        resumed = order.applying === candidate; order.applying = candidate; await this.#save();
        this.#emit({ type: "decision", delivery, code: value });
      }
      const decision: Decision = Object.freeze({ delivery, candidate, value, at, purpose: DECISION_PURPOSE, resumed });
      const result = await this.#job(order, "decision", context => this.#executor.applyDecision(textOf(order), decision, context));
      if (result) await this.#outcome(order, result, value === "approved" ? ["applied", "repairing", "failed"] : ["repairing", "failed"], candidate);
    });
  }
}

async function readLimited(response: Response): Promise<string> {
  const chunks: Uint8Array[] = []; let size = 0;
  for await (const chunk of (response.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > MAX_REPLY) throw new OfficeLinkError("BAD_REPLY"); // leaving the loop cancels the download
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

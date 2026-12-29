import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { z } from "zod";

/** Web side of the owner's repair orders. The office only stores orders and shows what the linked
 * computer reports; it never runs a repair. Reception and results are separate on purpose: an
 * acknowledgment proves that the order arrived, not that anything was fixed. */
export const REPAIR_LINK_PROTOCOL = "ceo-private-v1";
export const REPAIR_STAGES = ["diagnosing", "repairing", "testing", "reviewing", "awaiting_approval", "applied", "failed", "reverted"] as const;
export type RepairStage = typeof REPAIR_STAGES[number];
const NEXT: Record<"none" | RepairStage, readonly RepairStage[]> = {
  none: ["diagnosing", "failed"],
  diagnosing: ["diagnosing", "repairing", "failed"],
  repairing: ["repairing", "testing", "failed"],
  testing: ["testing", "repairing", "reviewing", "failed"],
  reviewing: ["reviewing", "repairing", "awaiting_approval", "failed"],
  awaiting_approval: ["repairing", "applied", "failed"],
  applied: ["reverted"],
  failed: [],
  reverted: [],
};
const MAX_ORDERS = 200, MAX_EVENTS = 60, CLOCK_MS = 5 * 60_000;
export const REPAIR_LINK_MAX_BYTES = 16_384;

const digest = z.string().regex(/^[a-f0-9]{64}$/).refine(value => !/^0+$/.test(value));
const line = (max: number, min = 1) => z.string().trim().min(min).max(max);
export const repairOrderInput = z.object({ requestId: z.string().uuid().regex(/^.{14}4/), problem: line(1500, 10), expected: line(600, 5) }).strict();
/** What the owner authorizes: applying in a second private copy, never in production. */
export const REPAIR_DECISION_PURPOSE = "apply_secondary_development" as const;
const event = z.object({
  seq: z.number().int().min(1).max(MAX_EVENTS), stage: z.enum(REPAIR_STAGES), summary: line(500),
  tests: z.object({ passed: z.number().int().min(0), failed: z.number().int().min(0) }).strict().optional(),
  candidate: digest.optional(), evidence: z.array(z.object({ label: line(80), sha256: digest }).strict()).max(12).default([]),
}).strict();
const message = z.discriminatedUnion("type", [
  z.object({ type: z.literal("poll") }).strict(),
  z.object({ type: z.literal("observed"), delivery: digest }).strict(),
  z.object({ type: z.literal("witness"), delivery: digest, value: z.object({ delivery: digest, recipient: digest, content: digest, commit: digest }).strict().nullable() }).strict(),
  z.object({ type: z.literal("progress"), delivery: digest, event }).strict(),
]);
const envelope = z.object({ protocol: z.literal(REPAIR_LINK_PROTOCOL), at: z.string().datetime(), nonce: digest, message }).strict();
export type RepairLinkMessage = z.input<typeof message>;

type RepairEvent = z.output<typeof event> & { at: string };
export type RepairOrder = {
  ticket: string; requestId: string; problem: string; expected: string; created: string;
  delivery: string; recipient: string; content: string; state: "queued" | "awaiting_ack" | "recorded";
  receipt?: string; recordedAt?: string; events: RepairEvent[];
  decision?: { candidate: string; value: "approved" | "rejected"; at: string };
  /** Poll turn this order last used; the oldest turn goes first. */
  askedAt?: number;
};
type State = { version: 1; orders: RepairOrder[]; nonces: Array<{ value: string; at: number }>; polls?: number; lastSeenAt?: string };
export type RepairStore = { read(owner: string): Promise<string | null>; transact(owner: string, update: (raw: string | null) => Promise<string>): Promise<string> };

export class RepairInboxError extends Error { constructor(readonly code: string, readonly status: number) { super(code); } }
const fail = (code: string, status = 409): never => { throw new RepairInboxError(code, status); };
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
/** Fingerprint of the two texts. Both ends must compute it the same way. */
export const repairContent = (problem: string, expected: string) => sha(JSON.stringify([problem, expected]));

/** The linked computer signs with its own Ed25519 key; the web only ever holds the public half. */
export function repairLinkIdentity(publicKeyPem: string | undefined) {
  if (!publicKeyPem?.trim()) return undefined;
  try {
    const key = createPublicKey(publicKeyPem.replace(/\\n/g, "\n"));
    if (key.asymmetricKeyType !== "ed25519") return undefined;
    return { key, recipient: createHash("sha256").update(key.export({ type: "spki", format: "der" })).digest("hex") };
  } catch { return undefined; }
}
type Identity = NonNullable<ReturnType<typeof repairLinkIdentity>>;

export function createRepairInbox(options: { store: RepairStore; owner: string; identity?: Identity; now?: () => number; random?: () => string }) {
  const now = options.now || Date.now, random = options.random || (() => randomBytes(32).toString("hex"));
  const row = `office-repair-inbox:v1:${options.owner}`;
  const parse = (raw: string | null): State => {
    if (raw === null) return { version: 1, orders: [], nonces: [] };
    const state = JSON.parse(raw) as State;
    if (state?.version !== 1 || !Array.isArray(state.orders) || !Array.isArray(state.nonces)) return fail("REPAIR_INBOX_STATE_INVALID", 503);
    return state;
  };
  async function change<T>(update: (state: State) => T): Promise<T> {
    let result!: T;
    await options.store.transact(row, async raw => { const state = parse(raw); result = update(state); return JSON.stringify(state); });
    return result;
  }
  const byDelivery = (state: State, delivery: string) => state.orders.find(order => order.delivery === delivery) || fail("REPAIR_DELIVERY_UNKNOWN", 404);
  const stageOf = (order: RepairOrder) => order.events.at(-1)?.stage;
  const closed = (order: RepairOrder) => ["applied", "failed", "reverted"].includes(stageOf(order) || "");

  function answer(state: State, input: z.output<typeof message>, recipient: string) {
    if (input.type === "poll") {
      // Orders take turns, so one that is stuck waiting for its proof never blocks the others.
      const waiting = state.orders.filter(order => order.recipient === recipient && (order.state !== "recorded" || (order.decision && stageOf(order) === "awaiting_approval")));
      const next = waiting.sort((a, b) => (a.askedAt || 0) - (b.askedAt || 0))[0];
      if (!next) return { type: "empty" as const };
      state.polls = (state.polls || 0) + 1; next.askedAt = state.polls;
      const { delivery, content } = next;
      if (next.state === "recorded") return { type: "decision" as const, delivery, candidate: next.decision!.candidate, value: next.decision!.value, at: next.decision!.at, purpose: REPAIR_DECISION_PURPOSE };
      // Once observed, only the check is repeated. The order itself is never offered again.
      if (next.state === "awaiting_ack") return { type: "check" as const, challenge: { delivery, recipient, content } };
      return { type: "offer" as const, payload: { delivery, recipient, content, problem: next.problem, expected: next.expected } };
    }
    const order = byDelivery(state, input.delivery);
    if (order.recipient !== recipient) return fail("REPAIR_DELIVERY_UNKNOWN", 404);
    if (input.type === "observed") {
      if (order.state === "recorded") return { type: "recorded" as const, delivery: order.delivery, receipt: order.receipt! };
      order.state = "awaiting_ack";
      return { type: "check" as const, challenge: { delivery: order.delivery, recipient, content: order.content } };
    }
    if (input.type === "witness") {
      const value = input.value;
      if (order.state === "queued") return fail("REPAIR_WITNESS_EARLY");
      if (!value) return { type: "pending" as const, delivery: order.delivery };
      if (value.delivery !== order.delivery || value.recipient !== recipient || value.content !== order.content) return fail("REPAIR_WITNESS_MISMATCH");
      if (order.receipt && order.receipt !== value.commit) return fail("REPAIR_RECEIPT_CONFLICT");
      if (!order.receipt) { order.state = "recorded"; order.receipt = value.commit; order.recordedAt = new Date(now()).toISOString(); }
      return { type: "recorded" as const, delivery: order.delivery, receipt: order.receipt! };
    }
    const next = input.event, prior = order.events.find(item => item.seq === next.seq);
    if (order.state !== "recorded") return fail("REPAIR_NOT_RECORDED");
    if (prior) {
      const { at: _at, ...saved } = prior;
      return JSON.stringify(event.parse(saved)) === JSON.stringify(next) ? { type: "accepted" as const, delivery: order.delivery, seq: next.seq } : fail("REPAIR_EVENT_CONFLICT");
    }
    if (next.seq !== order.events.length + 1) return fail("REPAIR_EVENT_OUT_OF_ORDER");
    const current = stageOf(order);
    if (!NEXT[current || "none"].includes(next.stage)) return fail("REPAIR_STAGE_INVALID");
    if (next.stage === "awaiting_approval" && (!next.candidate || !next.tests || next.tests.failed > 0 || next.tests.passed < 1 || !next.evidence.length)) return fail("REPAIR_EVIDENCE_REQUIRED", 422);
    // Applying requires the owner's decision for exactly this candidate.
    if (next.stage === "applied" && (order.decision?.value !== "approved" || next.candidate !== order.decision.candidate)) return fail("REPAIR_APPROVAL_REQUIRED", 403);
    if (current === "awaiting_approval" && next.stage === "repairing") delete order.decision;
    order.events.push({ ...next, at: new Date(now()).toISOString() });
    return { type: "accepted" as const, delivery: order.delivery, seq: next.seq };
  }

  return {
    async create(raw: unknown) {
      const parsed = repairOrderInput.safeParse(raw);
      if (!parsed.success) return fail("REPAIR_ORDER_INVALID", 400);
      if (!options.identity) return fail("REPAIR_LINK_NOT_CONFIGURED", 503);
      const { requestId, problem, expected } = parsed.data, content = repairContent(problem, expected), recipient = options.identity.recipient;
      return change(state => {
        const existing = state.orders.find(order => order.requestId === requestId);
        if (existing) return existing.content === content ? { order: existing, created: false } : fail("REPAIR_REQUEST_REUSED");
        if (state.orders.length >= MAX_ORDERS) {
          const old = state.orders.findIndex(closed);
          if (old < 0) return fail("REPAIR_INBOX_FULL", 429);
          state.orders.splice(old, 1);
        }
        const order: RepairOrder = { ticket: `rep-${random().slice(0, 16)}`, requestId, problem, expected, content, recipient, delivery: random(), created: new Date(now()).toISOString(), state: "queued", events: [] };
        state.orders.push(order);
        return { order, created: true };
      });
    },
    async decide(ticket: string, candidate: unknown, value: unknown) {
      if (value !== "approved" && value !== "rejected") return fail("REPAIR_DECISION_INVALID", 400);
      return change(state => {
        const order = state.orders.find(item => item.ticket === ticket) || fail("REPAIR_ORDER_UNKNOWN", 404);
        const latest = order.events.at(-1);
        // The owner decides on the exact candidate shown on screen, never on a later one.
        if (latest?.stage !== "awaiting_approval" || latest.candidate !== candidate) return fail("REPAIR_CANDIDATE_CHANGED");
        if (order.decision) return order.decision.value === value ? order : fail("REPAIR_ALREADY_DECIDED");
        order.decision = { candidate: latest.candidate!, value, at: new Date(now()).toISOString() };
        return order;
      });
    },
    /** Only while no computer has seen it: afterwards the local copy may already be working. */
    async cancel(ticket: string) {
      return change(state => {
        const index = state.orders.findIndex(item => item.ticket === ticket);
        if (index < 0) return fail("REPAIR_ORDER_UNKNOWN", 404);
        if (state.orders[index].state !== "queued" || state.orders[index].askedAt) return fail("REPAIR_ALREADY_SENT");
        return { cancelled: state.orders.splice(index, 1)[0].ticket };
      });
    },
    async view() {
      const state = parse(await options.store.read(row));
      return { configured: !!options.identity, lastSeenAt: state.lastSeenAt || null, orders: [...state.orders].reverse() };
    },
    async link(rawBody: Buffer | undefined, signature: string | undefined) {
      if (!options.identity) return fail("REPAIR_LINK_NOT_CONFIGURED", 503);
      if (!Buffer.isBuffer(rawBody) || !rawBody.length || rawBody.length > REPAIR_LINK_MAX_BYTES || !/^[A-Za-z0-9+/]{86}==$/.test(signature || "")
        || !verify(null, rawBody, options.identity.key, Buffer.from(signature!, "base64"))) return fail("REPAIR_LINK_UNAUTHORIZED", 401);
      let json: unknown;
      try { json = JSON.parse(rawBody.toString("utf8")); } catch { return fail("REPAIR_LINK_INVALID", 400); }
      const parsed = envelope.safeParse(json);
      if (!parsed.success) return fail("REPAIR_LINK_INVALID", 400);
      const { at, nonce, message: input } = parsed.data, recipient = options.identity.recipient;
      return change(state => {
        const time = now();
        if (Math.abs(time - Date.parse(at)) > CLOCK_MS) return fail("REPAIR_LINK_EXPIRED", 401);
        state.nonces = state.nonces.filter(item => time - item.at <= 2 * CLOCK_MS);
        if (state.nonces.some(item => item.value === nonce)) return fail("REPAIR_LINK_REPLAYED", 401);
        const reply = answer(state, input, recipient);
        state.nonces.push({ value: nonce, at: time });
        state.lastSeenAt = new Date(time).toISOString();
        return reply;
      });
    },
  };
}

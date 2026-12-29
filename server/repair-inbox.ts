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
/** The last slots are kept for closing stages, so an order can always reach an end. */
const MAX_ORDERS = 50, MAX_EVENTS = 60, WORK_EVENTS = 52, VIEW_EVENTS = 12, CLOCK_MS = 5 * 60_000;
export const REPAIR_LINK_MAX_BYTES = 16_384;

const digest = z.string().regex(/^[a-f0-9]{64}$/).refine(value => !/^0+$/.test(value));
// NUL and cut emoji are valid JSON but PostgreSQL jsonb refuses them.
const line = (max: number, min = 1) => z.string().trim().min(min).max(max).refine(value => !/[\u0000]|\p{Surrogate}/u.test(value));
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
  /** Closed by the owner: nothing more is sent or accepted for it. */
  closedAt?: string;
};
type State = { version: 1; orders: RepairOrder[] };
/** Kept in its own small row: polls must not rewrite every order. */
type LinkState = { version: 1; nonces: Array<{ value: string; at: number }>; turn: number; turns: Record<string, number>; lastSeenAt?: string };
export type RepairStore = { read(owner: string): Promise<string | null>; transact(owner: string, update: (raw: string | null) => Promise<string>): Promise<string> };

export class RepairInboxError extends Error { constructor(readonly code: string, readonly status: number) { super(code); } }
const fail = (code: string, status = 409): never => { throw new RepairInboxError(code, status); };
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
/** Fingerprint of the two texts. Both ends must compute it the same way. */
export const repairContent = (problem: string, expected: string) => sha(JSON.stringify([problem, expected]));

/** The linked computer signs with its own Ed25519 key; the web only ever holds the public half. */
export function repairLinkIdentity(publicKeyPem: string | undefined) {
  // A private key pasted by mistake must not be accepted as if it were the public one.
  if (!publicKeyPem?.trim() || /PRIVATE KEY/.test(publicKeyPem)) return undefined;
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
    if (raw === null) return { version: 1, orders: [] };
    const state = JSON.parse(raw) as State;
    if (state?.version !== 1 || !Array.isArray(state.orders)) return fail("REPAIR_INBOX_STATE_INVALID", 503);
    return state;
  };
  const linkRow = `office-repair-link:v1:${options.owner}`;
  const parseLink = (raw: string | null): LinkState => {
    if (raw === null) return { version: 1, nonces: [], turn: 0, turns: {} };
    const state = JSON.parse(raw) as LinkState;
    if (state?.version !== 1 || !Array.isArray(state.nonces) || !state.turns) return fail("REPAIR_INBOX_STATE_INVALID", 503);
    return state;
  };
  async function change<T>(update: (state: State) => T): Promise<T> {
    let result!: T;
    await options.store.transact(row, async raw => { const state = parse(raw); result = update(state); return JSON.stringify(state); });
    return result;
  }
  const byDelivery = (state: State, delivery: string) => state.orders.find(order => order.delivery === delivery) || fail("REPAIR_DELIVERY_UNKNOWN", 404);
  const stageOf = (order: RepairOrder) => order.events.at(-1)?.stage;
  const closed = (order: RepairOrder) => !!order.closedAt || ["applied", "failed", "reverted"].includes(stageOf(order) || "");

  /** Orders take turns, so one that is stuck waiting for its proof never blocks the others. */
  function nextFor(orders: RepairOrder[], link: LinkState, recipient: string) {
    const waiting = orders.filter(order => order.recipient === recipient && !order.closedAt && (order.state !== "recorded" || (order.decision && stageOf(order) === "awaiting_approval")));
    link.turns = Object.fromEntries(waiting.flatMap(order => link.turns[order.delivery] ? [[order.delivery, link.turns[order.delivery]]] : []));
    const next = waiting.sort((a, b) => (link.turns[a.delivery] || 0) - (link.turns[b.delivery] || 0))[0];
    if (!next) return { type: "empty" as const };
    link.turns[next.delivery] = ++link.turn;
    const { delivery, content } = next;
    if (next.state === "recorded") return { type: "decision" as const, delivery, candidate: next.decision!.candidate, value: next.decision!.value, at: next.decision!.at, purpose: REPAIR_DECISION_PURPOSE };
    // Once observed, only the check is repeated. The order itself is never offered again.
    if (next.state === "awaiting_ack") return { type: "check" as const, challenge: { delivery, recipient, content } };
    return { type: "offer" as const, payload: { delivery, recipient, content, problem: next.problem, expected: next.expected } };
  }

  function answer(state: State, input: Exclude<z.output<typeof message>, { type: "poll" }>, recipient: string) {
    const order = byDelivery(state, input.delivery);
    if (order.recipient !== recipient) return fail("REPAIR_DELIVERY_UNKNOWN", 404);
    if (order.closedAt) return fail("REPAIR_ORDER_CLOSED", 410);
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
    if (next.seq > WORK_EVENTS && ["diagnosing", "repairing", "testing", "reviewing"].includes(next.stage)) return fail("REPAIR_EVENTS_EXHAUSTED");
    // Room must remain for "applied" and "reverted".
    if (next.stage === "awaiting_approval" && next.seq > MAX_EVENTS - 2) return fail("REPAIR_EVENTS_EXHAUSTED");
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
        if (order.closedAt) return fail("REPAIR_ORDER_CLOSED", 410);
        const latest = order.events.at(-1);
        // The owner decides on the exact candidate shown on screen, never on a later one.
        if (latest?.stage !== "awaiting_approval" || latest.candidate !== candidate) return fail("REPAIR_CANDIDATE_CHANGED");
        // Approving again renews the date: the computer only accepts a recent approval.
        if (order.decision && order.decision.value !== value) return fail("REPAIR_ALREADY_DECIDED");
        order.decision = { candidate: latest.candidate!, value, at: new Date(now()).toISOString() };
        return order;
      });
    },
    /** Stops tracking an order at any point, also when its computer or key no longer exists. */
    async close(ticket: string) {
      return change(state => {
        const order = state.orders.find(item => item.ticket === ticket) || fail("REPAIR_ORDER_UNKNOWN", 404);
        if (!closed(order)) order.closedAt = new Date(now()).toISOString();
        return order;
      });
    },
    async view() {
      const [state, link] = [parse(await options.store.read(row)), parseLink(await options.store.read(linkRow))];
      const orders = [...state.orders].reverse().map(order => ({ ...order, events: order.events.slice(-VIEW_EVENTS), linked: order.recipient === options.identity?.recipient }));
      return { configured: !!options.identity, lastSeenAt: link.lastSeenAt || null, orders };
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
      const time = now();
      if (Math.abs(time - Date.parse(at)) > CLOCK_MS) return fail("REPAIR_LINK_EXPIRED", 401);
      const orders = input.type === "poll" ? parse(await options.store.read(row)).orders : [];
      let reply: ReturnType<typeof nextFor> | undefined;
      await options.store.transact(linkRow, async raw => {
        const link = parseLink(raw);
        link.nonces = link.nonces.filter(item => time - item.at <= 2 * CLOCK_MS);
        if (link.nonces.some(item => item.value === nonce)) return fail("REPAIR_LINK_REPLAYED", 401);
        link.nonces.push({ value: nonce, at: time });
        link.lastSeenAt = new Date(time).toISOString();
        if (input.type === "poll") reply = nextFor(orders, link, recipient);
        return JSON.stringify(link);
      });
      return input.type === "poll" ? reply! : change(state => answer(state, input, recipient));
    },
  };
}

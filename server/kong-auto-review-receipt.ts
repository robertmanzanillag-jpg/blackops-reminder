// The automatic reviewer's receipt for one exact KONG repair. KONG checks it with
// the same rules: change both together.
//
// Trust comes only from the Ed25519 signature. The private key exists only in the reviewer's own job; the
// maker, the pull request's checks, KONG and anyone who can write in GitHub hold at most the public key. A
// comment, a review, a branch or a file without that signature is worth nothing.
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";

export const KONG_AUTO_REVIEW_VERSION = "kong-auto-review-1";
export const KONG_AUTO_REVIEWER = "claude-automatic-reviewer";
const REPOSITORY = "robertmanzanillag-jpg/kong-nightlife", MAX_AGE_MS = 7 * 86_400_000;
const sha = /^[a-f0-9]{40}$/, digest = /^[a-f0-9]{64}$/;
type Env = Readonly<Record<string, string | undefined>>;
export type AutoReviewBinding = { repairKey: string; sourceDigest: string; sourceTaskId: string; prNumber: number; headSha: string; baseSha: string; baseBranch: string; engineSourceCommit: string };
export type AutoReviewReceipt = AutoReviewBinding & { schemaVersion: 1; kind: "kong_repair_auto_review"; repository: string; reviewVersion: string; decision: "approve";
  model: string; responseSha256: string; diffSha256: string; checksSha256: string; createdAt: string };

export const canonical = (value: unknown): string => value === null || typeof value !== "object" ? JSON.stringify(value) : Array.isArray(value)
  ? `[${value.map(canonical).join(",")}]` : `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
export const autoReviewRef = (repairKey: string, headSha: string) => `heads/codex/repair-auto-review/${repairKey.split(":")[1]}/${headSha}`;
/** The domain is signed too: a signature made for anything else can never be read as a review. */
const message = (receipt: unknown) => Buffer.from(`${KONG_AUTO_REVIEW_VERSION}\n${canonical(receipt)}`);

export function autoReviewPublicKey(env: Env) {
  try { const key = createPublicKey({ key: Buffer.from(env.KONG_AUTO_REVIEW_PUBLIC_KEY?.trim() || "", "base64"), format: "der", type: "spki" }); return key.asymmetricKeyType === "ed25519" ? key : null; } catch { return null; }
}
export function autoReviewSigner(env: Env) {
  try {
    const key = createPrivateKey({ key: Buffer.from(env.KONG_AUTO_REVIEW_SIGNING_KEY?.trim() || "", "base64"), format: "der", type: "pkcs8" }), known = autoReviewPublicKey(env);
    if (key.asymmetricKeyType !== "ed25519" || !known || !createPublicKey(key).equals(known)) return null;
    return (receipt: AutoReviewReceipt) => canonical({ receipt, signature: sign(null, message(receipt), key).toString("base64") });
  } catch { return null; }
}

/** The whole file as published. False for anything that is not exactly this review of exactly this version. */
export function verifyAutoReview(raw: string, expected: AutoReviewBinding, env: Env, now: number): boolean {
  try {
    const key = autoReviewPublicKey(env);
    if (env.KONG_AUTO_REVIEW_ENABLED !== "true" || !key || Buffer.byteLength(raw) > 16384) return false;
    const { receipt, signature, ...rest } = JSON.parse(raw);
    if (Object.keys(rest).length || typeof signature !== "string" || canonical({ receipt, signature }) !== raw.trim() || !verify(null, message(receipt), key, Buffer.from(signature, "base64"))) return false;
    const { model, responseSha256, diffSha256, checksSha256, createdAt, ...fixed } = receipt, age = now - Date.parse(createdAt);
    return canonical(fixed) === canonical({ ...pick(expected), schemaVersion: 1, kind: "kong_repair_auto_review", repository: REPOSITORY, reviewVersion: KONG_AUTO_REVIEW_VERSION, decision: "approve" }) &&
      sha.test(expected.headSha) && sha.test(expected.baseSha) && sha.test(expected.engineSourceCommit) && digest.test(expected.sourceDigest) && !!expected.baseBranch &&
      /^claude-[a-z0-9.-]{3,60}$/.test(model) && [responseSha256, diffSha256, checksSha256].every(value => digest.test(value)) && age >= -30_000 && age <= MAX_AGE_MS;
  } catch { return false; }
}
const pick = (b: AutoReviewBinding): AutoReviewBinding => ({ repairKey: b.repairKey, sourceDigest: b.sourceDigest, sourceTaskId: b.sourceTaskId, prNumber: b.prNumber, headSha: b.headSha, baseSha: b.baseSha, baseBranch: b.baseBranch, engineSourceCommit: b.engineSourceCommit });
export const buildAutoReviewReceipt = (binding: AutoReviewBinding, seen: Pick<AutoReviewReceipt, "model" | "responseSha256" | "diffSha256" | "checksSha256" | "createdAt">): AutoReviewReceipt =>
  ({ ...pick(binding), ...seen, schemaVersion: 1, kind: "kong_repair_auto_review", repository: REPOSITORY, reviewVersion: KONG_AUTO_REVIEW_VERSION, decision: "approve" });

/** Reads the receipt from its own ref: one commit without parents, one file. Unreadable = no review. */
export async function autoReviewReceipt(expected: AutoReviewBinding, env: Env, now: number, get: (repository: string, suffix: string) => Promise<any>): Promise<boolean> {
  if (env.KONG_AUTO_REVIEW_ENABLED !== "true" || !autoReviewPublicKey(env) || !/^kong-repair:[a-f0-9]{64}$/.test(expected.repairKey) || !sha.test(expected.headSha)) return false;
  try {
    const name = autoReviewRef(expected.repairKey, expected.headSha), ref = await get(REPOSITORY, `git/ref/${name}`);
    if (ref.ref !== `refs/${name}` || !sha.test(ref.object?.sha)) return false;
    const commit = await get(REPOSITORY, `git/commits/${ref.object.sha}`); if (!Array.isArray(commit.parents) || commit.parents.length) return false;
    const tree = await get(REPOSITORY, `git/trees/${commit.tree.sha}`), file = tree.tree?.[0];
    if (tree.truncated || tree.tree?.length !== 1 || file.path !== "review.json" || file.type !== "blob") return false;
    const blob = await get(REPOSITORY, `git/blobs/${file.sha}`);
    return blob.encoding === "base64" && verifyAutoReview(Buffer.from(blob.content, "base64").toString("utf8"), expected, env, now);
  } catch { return false; }
}

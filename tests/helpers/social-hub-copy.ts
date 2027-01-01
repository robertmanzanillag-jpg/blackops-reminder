// One copy of the server for tests/social-hub-copies-postgres.test.ts: the real queue and storage, an invented network.
import { appendFileSync } from "node:fs";
import { hydrateSocialHub, kvFlushOrThrow, kvStatus } from "../../server/social-hub/persist";
import { persistentSocialHubStore, SocialHub } from "../../server/social-hub/scheduler";

import { loadTokens, removeToken, upsertTokens } from "../../server/social-hub/oauth";

const [name, startAt, count, log] = process.argv.slice(2), base = { brand: "b", mediaKind: "none" as const, mediaUrls: [], createdBy: "robert" };
await hydrateSocialHub();
if (kvStatus().backend !== "postgres") throw new Error("this test needs its own Postgres");
const account = (id: string, connectedAt = "2026-01-01") => ({ network: "facebook" as const, accountId: id, label: id, accessToken: `token-${id}`, connectedAt });
if (name === "seed") { upsertTokens([account("kept"), ...["0", "1", "2", "3"].map((x) => account(`gone-${x}`))]); await kvFlushOrThrow(); process.exit(0); }
if (name === "list") { console.log(JSON.stringify(loadTokens().map((t) => t.accountId).sort())); process.exit(0); }
let n = 0;
const network = (async (_url: string, init: RequestInit) => {
  const text = JSON.parse(String(init.body)).text; appendFileSync(log, `${text}\n`); await new Promise((r) => setTimeout(r, 5));
  if (++n % 4 === 0) throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } } as any); // it went out, the answer did not come
  return Response.json({ data: { id: "1" } });
}) as any;
const hub = new SocialHub({ store: persistentSocialHubStore(), credentials: { get: async (n, accountId) => ({ network: n, accountId, accessToken: "t" }) }, fetchImpl: network, publishingEnabled: true });
while (Date.now() < Number(startAt)) await new Promise((r) => setTimeout(r, 1));
for (let i = 0; i < Number(count); i++) {
  // One due now and one for tomorrow; the queue is saved while the others publish and save theirs.
  for (const [kind, at] of [["due", Date.now() - 1000], ["later", Date.now() + 86_400_000]] as const) hub.create({ ...base, caption: `${kind}-${name}-${i}`, targets: [{ network: "x", accountId: "a" }], publishAt: new Date(at).toISOString() });
  upsertTokens([account(`${name}-${i}`)]); if (i === 3) removeToken("facebook", `gone-${name}`);
  await kvFlushOrThrow(); await hub.runDue();
}
for (let i = 0; i < 10; i++) { await hub.runDue(); await new Promise((r) => setTimeout(r, 30)); }
await kvFlushOrThrow();
process.exit(0);

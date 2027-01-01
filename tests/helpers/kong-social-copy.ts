// One copy of the server for tests/kong-social-postgres.test.ts: the real team and queue, an invented KONG and invented networks.
import { kvFlushOrThrow } from "../../server/social-hub/persist";
import { visitKongSocial } from "../../server/kong-social";
import { kongWorld, type Answer } from "./kong-social-world";

const [owner, log, now, startAt, rounds, answer] = process.argv.slice(2);
const world = await kongWorld({ url: process.env.DATABASE_URL!, owner, log, now: Number(now), answer: () => answer as Answer, songs: false });
while (Date.now() < Number(startAt)) await new Promise(resolve => setTimeout(resolve, 1));
for (let i = 0; i < Number(rounds); i++) { const done = await visitKongSocial(world.deps); if (done.failed) console.log(JSON.stringify(done)); await world.hub.runDue(); await kvFlushOrThrow(); }
await visitKongSocial(world.deps); await kvFlushOrThrow(); await world.close(); process.exit(0);

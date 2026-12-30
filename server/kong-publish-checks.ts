import { plainKongTitle, readKongChecks, type KongPublishCheck } from "@shared/kong-publish-report";
import type { KongWatchGithub } from "./kong-watch-github";

const AT_ONCE = 5, LIMIT_MS = 60_000;
/** Tests of the changes the second watch already found pending. What is not read in time stays "unread" = not ready. */
export async function readKongPublishChecks(github: KongWatchGithub | undefined, prs: readonly number[], branch: string | null, clock: () => number = Date.now): Promise<Map<number, KongPublishCheck>> {
  const out = new Map<number, KongPublishCheck>(), queue = [...prs], until = clock() + LIMIT_MS;
  if (!github?.checks || !branch) return out;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let pr = queue.shift(); pr !== undefined && clock() < until; pr = queue.shift()) try {
      const read = await github.checks!(pr);
      // The number of a pull request of another branch says nothing about this step.
      out.set(pr, read.merged && read.base === branch ? { title: plainKongTitle(read.title), result: readKongChecks(read.runs, read.total) } : { title: null, result: "other" });
    } catch { /* unread */ }
  }));
  return out;
}

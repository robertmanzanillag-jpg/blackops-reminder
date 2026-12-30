import { plainKongTitle, readKongChecks, readKongStatuses, type KongPublishCheck } from "@shared/kong-publish-report";
import type { KongWatchGithub } from "./kong-watch-github";

const AT_ONCE = 5, LIMIT_MS = 60_000;
/** Tests of the changes the second watch already found pending. What is not read in time stays "unread" = not ready. */
export async function readKongPublishChecks(github: KongWatchGithub | undefined, steps: ReadonlyArray<{ pr: number; sha: string }>, branch: string | null, clock: () => number = Date.now): Promise<Map<number, KongPublishCheck>> {
  const out = new Map<number, KongPublishCheck>(), repeated = (pr: number) => steps.filter(step => step.pr === pr).length > 1, queue = [...new Map(steps.map(step => [step.pr, step])).values()], until = clock() + LIMIT_MS;
  if (!github?.checks || !branch) return out;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let step = queue.shift(); step && clock() < until; step = queue.shift()) try {
      const { pr, sha } = step; if (repeated(pr)) { out.set(pr, { title: null, result: "other" }); continue; }
      const read = await github.checks!(pr);
      // Anyone can write "(#5)" in a title. The tests are of this step only when it is the commit that merged that pull request.
      out.set(pr, read.mergeSha === sha && read.base === branch ? { title: plainKongTitle(read.title), result: !read.runs ? "denied" : read.statuses ? readKongStatuses(readKongChecks(read.runs, read.total), read.statuses, read.statusTotal) : readKongChecks(read.runs, read.total), ...(read.statuses ? {} : { statusesDenied: true }) } : { title: null, result: "other" });
    } catch { /* unread */ }
  }));
  return out;
}

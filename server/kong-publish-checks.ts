import { plainKongTitle, readKongChecks, readKongStatuses, withKongCloudCheck, type KongPublishCheck } from "@shared/kong-publish-report";
import { trustedKongApiCheck, type KongApiCheckState } from "@shared/kong-api-check";
import type { KongWatchGithub } from "./kong-watch-github";

const AT_ONCE = 5, LIMIT_MS = 60_000;
/** `null` = this commit has no cloud result that is proved to be ours. */
export type KongCloudChecks = { state: KongApiCheckState; accounts: ReadonlySet<string> };
export async function readKongCloudCheck(github: KongWatchGithub | undefined, cloud: KongCloudChecks | null, sha: string) {
  const own = cloud?.state.done.find(row => row.sha === sha); if (own && own.result !== "success" && own.result !== "failure") return "error" as const;
  if (!github?.marks || !cloud || !own) return null;
  return github.marks(sha).then(marks => trustedKongApiCheck(cloud.state, sha, marks, cloud.accounts), () => null);
}
/** Tests of the changes the second watch already found pending. What is not read in time stays "unread" = not ready. */
export async function readKongPublishChecks(github: KongWatchGithub | undefined, steps: ReadonlyArray<{ pr: number; sha: string }>, branch: string | null, clock: () => number = Date.now, cloud: KongCloudChecks | null = null): Promise<Map<number, KongPublishCheck>> {
  const out = new Map<number, KongPublishCheck>(), repeated = (pr: number) => steps.filter(step => step.pr === pr).length > 1, queue = [...new Map(steps.map(step => [step.pr, step])).values()], until = clock() + LIMIT_MS;
  if (!github?.checks || !branch) return out;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let step = queue.shift(); step && clock() < until; step = queue.shift()) try {
      const { pr, sha } = step; if (repeated(pr)) { out.set(pr, { title: null, result: "other" }); continue; }
      const read = await github.checks!(pr);
      const ran = await readKongCloudCheck(github, cloud, read.head), result = withKongCloudCheck(read.runs ? readKongChecks(read.runs, read.total) : "denied", read.runs, ran);
      // Anyone can write "(#5)" in a title. The tests are of this step only when it is the commit that merged that pull request.
      out.set(pr, read.mergeSha === sha && read.base === branch ? { title: plainKongTitle(read.title), result: read.statuses ? readKongStatuses(result, read.statuses, read.statusTotal) : result, ...(read.statuses ? {} : { statusesDenied: true }) } : { title: null, result: "other" });
    } catch { /* unread */ }
  }));
  return out;
}

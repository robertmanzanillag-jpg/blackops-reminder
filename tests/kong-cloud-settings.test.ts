import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { kongReleaseBranch, kongRepairLaneV2 } from "../server/kong-release-lane";

const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
test("the cloud job reads KONG's errors by itself; handing them off needs its own switch, with the same secret and no new permission", async () => {
  const workflow = await read(".github/workflows/office-worker-cloud.yml"), step = workflow.split(/^      - name: /m).find(part => part.startsWith("KONG technical team"))!;
  assert.match(step, /KONG_REPAIR_PULL_ENABLED: \$\{\{ vars\.KONG_REPAIR_PULL_ENABLED \|\| 'true' \}\}/); assert.match(step, /KONG_REPAIR_HANDOFF_ENABLED: \$\{\{ vars\.KONG_REPAIR_HANDOFF_ENABLED \|\| 'false' \}\}/);
  assert.match(step, /GITHUB_TOKEN: \$\{\{ vars\.KONG_REPAIR_HANDOFF_ENABLED == 'true' && secrets\.KONG_FACTORY_GITHUB_TOKEN \|\| '' \}\}/); assert.match(step, /KONG_REPAIR_CHECKER_ENGINE_COMMIT: /); assert.match(step, /KONG_CLOUD_WORKER_ENABLED: /);
  assert.deepEqual([workflow.match(/^ +actions: write$/gm)?.length, workflow.match(/^ +issues: write$/gm)?.length, workflow.match(/^ +contents: write$/gm)], [1, 1, null]);
});
test("the existing 15 minute trigger starts the repairs too, at most every half hour and only while they are on", async () => {
  const workflow = await read(".github/workflows/office-worker-cloud.yml"), step = workflow.split(/^      - name: /m).find(part => part.startsWith("Dispatch the KONG repairs"))!;
  assert.match(step, /vars\.KONG_CLOUD_WORKER_ENABLED == 'true'/); assert.match(step, /25 \* 60/); assert.match(step, /kong-cloud-repairs\.yml\/dispatches" -f ref=main\n/); assert.doesNotMatch(step, /secrets\./);
  assert.match(workflow, /- name: Dispatch Black Room cloud clips every 3 h\n        if: vars\.BLACKROOM_CLOUD_CLIPS_ENABLED == 'true'/); assert.match(await read(".github/workflows/kong-cloud-repairs.yml"), /concurrency:\n  group: kong-cloud-repairs\n  cancel-in-progress: false/);
});
test("the web knows the published branch and the cloud maker, the lane and a pinned maker whose file is the one in use", async () => {
  const env = Object.fromEntries([...(await read(".replit")).matchAll(/^(KONG_[A-Z0-9_]+) = "([^"]*)"$/gm)].map(row => [row[1], row[2]]));
  assert.equal(env.KONG_CLOUD_WORKER_ENABLED, "true"); assert.ok(kongReleaseBranch(env)); assert.equal(kongRepairLaneV2(env), true); assert.match(env.KONG_REPAIR_CHECKER_ENGINE_COMMIT, /^[a-f0-9]{40}$/);
  // The pinned file must not change without a new pin. A shallow checkout cannot tell.
  let pinned: Buffer | null = null; try { pinned = execFileSync("git", ["show", `${env.KONG_REPAIR_CHECKER_ENGINE_COMMIT}:script/kong-repair-subscription-worker.mjs`], { stdio: ["ignore", "pipe", "ignore"] }); } catch { /* not in this checkout */ }
  if (pinned) assert.ok(pinned.equals(await readFile(new URL("../script/kong-repair-subscription-worker.mjs", import.meta.url))));
});
test("the web's rounds, incidents and nightly report are switched on for the published app only", async () => {
  const sections = (await read(".replit")).split(/^(?=\[)/m), names = ["KONG_TECH_TEAM_WEB_ENABLED", "KONG_TECH_TEAM_REPAIRS_ENABLED", "KONG_TECH_TEAM_MESSAGES_ENABLED"];
  for (const name of names) assert.deepEqual(sections.filter(part => part.includes(`${name} = "true"`)).map(part => part.split("\n")[0]), ["[userenv.production]"], name);
});

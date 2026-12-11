import { pathToFileURL } from "node:url";
import { transform } from "esbuild";
import { runKongCloudOnce } from "./kong-cloud-maker.mjs";

export async function syntax(code: string, file: string) {
  const loader = file.endsWith(".tsx") ? "tsx" : file.endsWith(".ts") ? "ts" : file.endsWith(".jsx") ? "jsx" : "js";
  // Transform only. Never import, bundle, or execute model-generated code.
  const result = await transform(code, { loader, logLevel:"silent", target:"es2022" });
  if (result.warnings.length) throw Error("REVIEW_REQUIRED");
}

async function main() {
  if (process.env.KONG_CLOUD_WORKER_ENABLED !== "true") {
    console.log(JSON.stringify({state:"disabled"}));
    return;
  }
  if (process.env.KONG_CLOUD_RELEASE_REVIEW_ENABLED === "true") {
    try {
      const {runKongReleaseWorker} = await import("../server/kong-repair-release");
      const review = await runKongReleaseWorker();
      console.log(JSON.stringify({stage:"release_review", enabled:review.enabled, reviewed:review.decisions.length, decisions:review.decisions}));
    } catch {
      console.error(JSON.stringify({stage:"release_review",state:"blocked"}));
      process.exitCode=1;
    }
  }
  const [{ getGitHubClient },{ kongCloudBudgetReady, generateKongPatch }] = await Promise.all([
    import("../server/github-client"), import("../server/kong-cloud-budget")
  ]);
  const result = await runKongCloudOnce({ env:process.env, github:await getGitHubClient(), ready:kongCloudBudgetReady,
    generate:generateKongPatch, syntax });
  console.log(JSON.stringify(result));
  if (!["no_eligible_work","awaiting_checker"].includes(result.state)) process.exitCode=1;
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  main().catch(()=>{
    console.error(JSON.stringify({state:"blocked", reason:"CLOUD_WORKER_REVIEW_REQUIRED"}));
    process.exitCode=1;
  });
}

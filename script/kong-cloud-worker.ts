import { pathToFileURL } from "node:url";
import { transform } from "esbuild";
import { runKongCloudOnce } from "./kong-cloud-maker.mjs";

// External errors can contain connection strings, tokens or issue text. Only
// static diagnostic names and known HTTP status codes may reach Actions logs.
const knownFailures = new Set([
  "KONG_DIRECT_GATE_CLOSED", "KONG_RELEASE_OWNER_REQUIRED", "KONG_RELEASE_BRIDGE_REQUIRED",
  "INVALID_CONFIGURATION", "PRIVATE_REPOSITORY_REQUIRED", "BASE_UNAVAILABLE",
  "SOURCE_SCAN_INCOMPLETE", "STALE_SOURCE", "UNKNOWN_CLAIM",
  "MODULE_NOT_FOUND", "ERR_MODULE_NOT_FOUND", "ERR_PACKAGE_PATH_NOT_EXPORTED",
  "ECONNREFUSED", "ETIMEDOUT", "ENOTFOUND", "28P01", "42P01", "42501",
  "REPAIR_JOURNAL_INVALID", "KONG_CLOUD_DISABLED", "KONG_CREDIT_CONFIG_REQUIRED",
  "KONG_CREDIT_EXPIRED", "KONG_CREDIT_REVIEW_REQUIRED", "REPAIR_OWNER_REQUIRED",
]);

const localFrames = /\/(?:server|script)\/(kong-cloud-worker|kong-cloud-maker|kong-repair-release|kong-repair-runtime|kong-repair-bridge|agent-council-store|github-client|user-context|database-url|kong-cloud-budget)\.(?:ts|mjs):(\d{1,6}):\d+\)?$/;

export function failingFrame(error: unknown): string | undefined {
  if (!(error instanceof Error)) return;
  for (const line of error.stack?.split("\n").slice(1) ?? []) {
    if (!line.trimStart().startsWith("at ")) continue;
    const frame = localFrames.exec(line.trimEnd().replaceAll("\\", "/"));
    if (frame) return `${frame[1]}:${frame[2]}`;
  }
}

export function failureCode(error: unknown): string {
  if (!(error instanceof Error)) return "UNKNOWN_FAILURE";
  const details = error as Error & { code?: string; reason?: string; status?: number };
  for (const value of [details.reason, details.code, details.message]) {
    if (value && knownFailures.has(value)) return value;
  }
  if ([401, 403, 404, 422, 429, 500, 502, 503].includes(details.status ?? 0)) return `HTTP_${details.status}`;
  if (details.name === "GraphqlResponseError") return "GITHUB_GRAPHQL_FAILURE";
  if (details.name === "ZodError") return "INVALID_STORED_DATA";
  return "UNKNOWN_FAILURE";
}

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
  if (process.env.KONG_DIRECT_MODE !== "true" && process.env.KONG_CLOUD_RELEASE_REVIEW_ENABLED === "true") {
    try {
      const {runKongReleaseWorker} = await import("../server/kong-repair-release");
      const review = await runKongReleaseWorker();
      console.log(JSON.stringify({stage:"release_review", enabled:review.enabled, reviewed:review.decisions.length, decisions:review.decisions}));
    } catch (error) {
      console.error(JSON.stringify({stage:"release_review",state:"blocked",reason:failureCode(error),at:failingFrame(error)}));
      process.exitCode=1;
    }
  }
  const [{ getGitHubClient },{ kongCloudBudgetReady, generateKongPatch }] = await Promise.all([
    import("../server/github-client"), import("../server/kong-cloud-budget")
  ]);
  const github=await getGitHubClient();
  let direct;
  if (process.env.KONG_DIRECT_MODE==="true") {
    const {directInputs,directSource,admitDirect}=await import("../server/kong-direct");
    const {checkSandbox,regression,preflightModule}=await import("./kong-direct-regression");
    const {source}=directInputs(process.env);
    const {BASE_BRANCH,REPOSITORY}=await import("./kong-repair-subscription-worker.mjs");
    const [owner,repo]=REPOSITORY.split("/");
    await directSource(process.env);
    const base=await github.git.getRef({owner,repo,ref:"heads/"+BASE_BRANCH});
    if(base.data.object.sha!==source || !await kongCloudBudgetReady()) throw Error("KONG_DIRECT_GATE_CLOSED");
    await checkSandbox();
    const bridge=await (await import("../server/kong-repair-runtime")).getKongRepairBridge();
    if(!bridge) throw Error("KONG_DIRECT_GATE_CLOSED");
    direct={...await admitDirect(process.env,bridge),verify:()=>directSource(process.env),regression,preflightModule};
  }
  const result = await runKongCloudOnce({ env:process.env, github, direct, ready:kongCloudBudgetReady,
    generate:generateKongPatch, syntax });
  console.log(JSON.stringify(result));
  if (direct ? result.state!=="awaiting_checker" : !["no_eligible_work","awaiting_checker"].includes(result.state)) process.exitCode=1;
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  main().catch((error)=>{
    console.error(JSON.stringify({stage:"repair",state:"blocked", reason:failureCode(error),at:failingFrame(error)}));
    process.exitCode=1;
  });
}

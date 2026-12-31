// One step of KONG's cloud checks (server/kong-api-checks.ts), started by office-worker-cloud.yml every 15 minutes.
// CI logs are public: only fixed codes and counts are printed, never KONG's code, names, commits or output.
import { readFile } from "node:fs/promises";

async function main() {
  // Off: only what an earlier run left pending is settled (server/kong-api-checks.ts); nothing pending, nothing opened.
  if (process.env.KONG_API_CHECKS_ENABLED !== "true") {
    if (!process.env.DATABASE_URL) return { kongChecks: "disabled" };
    const [{ getCouncilStore }, { getSystemUserId }, { kongApiCheckNamespace, kongChecksPending, parseKongApiCheckState }] = await Promise.all([import("../server/agent-council-store"), import("../server/user-context"), import("../shared/kong-api-check")]);
    if (!kongChecksPending(parseKongApiCheckState(await (await getCouncilStore()).read(kongApiCheckNamespace(getSystemUserId()))))) return { kongChecks: "disabled" };
  }
  const { runConfiguredKongChecks } = await import("../server/kong-cloud-steps");
  return runConfiguredKongChecks(process.env, await readFile(new URL("./kong-check-runner.py", import.meta.url), "utf8"));
}
main().then(result => { console.log(JSON.stringify(result)); process.exit(0); }, error => {
  const code = String((error as Error)?.message ?? "");
  console.log(`::warning::kong cloud checks failed: ${/^(?:KONG|OFFICE|CREDIT|FACTORY)_[A-Z0-9_]{2,60}$/.test(code) ? code : "UNEXPECTED"}`); process.exit(1);
});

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
  const [{ runKongApiChecks }, { kongCheckMoney }, { getCouncilStore }, { getSystemUserId }, { loadAnthropicOfficeRuntime }, { defaultOfficeClaudeApiAuthority }, { withKongSource }, { KONG_REPAIR_REPOSITORY }] = await Promise.all([import("../server/kong-api-checks"), import("../server/kong-check-money"), import("../server/agent-council-store"), import("../server/user-context"), import("../server/software-factory-anthropic-ledger"), import("../server/office-anthropic-credits"), import("../server/kong-check-source"), import("../server/kong-repair-bridge")]);
  const store = await getCouncilStore(), { ledger } = await loadAnthropicOfficeRuntime(process.env, () => new Date(), store);
  return runKongApiChecks({ owner: getSystemUserId(), store, now: Date.now, env: process.env, source: (sha, use) => withKongSource(`https://github.com/${KONG_REPAIR_REPOSITORY}`, process.env.KONG_FACTORY_GITHUB_TOKEN!, sha, use), money: kongCheckMoney(ledger, await defaultOfficeClaudeApiAuthority()), runner: await readFile(new URL("./kong-check-runner.py", import.meta.url), "utf8") });
}
main().then(result => { console.log(JSON.stringify(result)); process.exit(0); }, error => {
  const code = String((error as Error)?.message ?? "");
  console.log(`::warning::kong cloud checks failed: ${/^(?:KONG|OFFICE|CREDIT|FACTORY)_[A-Z0-9_]{2,60}$/.test(code) ? code : "UNEXPECTED"}`); process.exit(1);
});

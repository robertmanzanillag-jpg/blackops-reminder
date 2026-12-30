// One round of the KONG technical team (server/kong-tech-team.ts), started by office-worker-cloud.yml.
//   node --import tsx script/kong-tech-team.ts            real round (needs KONG_TECH_TEAM_ENABLED=true)
//   node --import tsx script/kong-tech-team.ts --preview  one light pass, prints the report; no database, no messages
// CI logs are public: a real round prints counts and fixed codes only.
import { applyKongTechPass, buildKongTechReport, emptyKongTechState } from "../shared/kong-tech-team";

async function main() {
  if (process.argv.includes("--preview")) {
    const { runKongTechWatch } = await import("../server/kong-tech-watch");
    const pass = await runKongTechWatch(), state = applyKongTechPass(emptyKongTechState(), pass);
    for (const check of pass.checks) console.log(JSON.stringify(check));
    console.log(`omitidos: ${pass.skipped.join(", ") || "ninguno"}\n\n${buildKongTechReport(state, pass.at).text}`);
    return;
  }
  if (process.env.KONG_TECH_TEAM_ENABLED !== "true") { console.log(JSON.stringify({ kongTech: "disabled" })); return; }
  // First, so the round sees a fresh reading. It never stops the round, and it runs even when no round is due.
  try {
    const [{ pullRepairSourcesInCloud }, { getKongRepairBridge }, { getCouncilStore }, { getSystemUserId }] = await Promise.all([import("../server/kong-repair-pull"), import("../server/kong-repair-runtime"), import("../server/agent-council-store"), import("../server/user-context")]);
    console.log(JSON.stringify(await pullRepairSourcesInCloud(process.env, { bridge: getKongRepairBridge, store: getCouncilStore, owner: getSystemUserId() })));
  } catch { console.log(JSON.stringify({ kongRead: "failed" })); }
  const { configuredKongTechTeam, runKongTechTeam } = await import("../server/kong-tech-team");
  const { state, ...counts } = await runKongTechTeam(await configuredKongTechTeam());
  console.log(JSON.stringify({ kongTech: state, ...counts }));
}
main().then(() => process.exit(0), error => {
  const code = (error as { code?: unknown })?.code;
  console.log(`::warning::kong tech team failed: ${typeof code === "string" && /^[A-Z0-9_]{2,40}$/.test(code) ? code : (error as Error)?.name === "ZodError" ? "STATE_INVALID" : "UNEXPECTED"}`);
  process.exit(1);
});

// One round of the KONG technical team (server/kong-tech-team.ts), started by office-worker-cloud.yml.
//   node --import tsx script/kong-tech-team.ts            real round (needs KONG_TECH_TEAM_ENABLED=true)
//   node --import tsx script/kong-tech-team.ts --preview  one light pass, prints the report; no database, no messages
// CI logs are public: a real round prints counts and fixed codes only.
import { applyKongTechPass, buildKongTechReport, emptyKongTechState, kongTechDay } from "../shared/kong-tech-team";

async function main() {
  if (process.argv.includes("--preview")) {
    const { runKongTechWatch } = await import("../server/kong-tech-watch");
    const pass = await runKongTechWatch(), state = applyKongTechPass(emptyKongTechState(), pass);
    for (const check of pass.checks) console.log(JSON.stringify(check));
    console.log(`omitidos: ${pass.skipped.join(", ") || "ninguno"}\n\n${buildKongTechReport(state, kongTechDay(pass.at), pass.at).text}`);
    return;
  }
  if (process.env.KONG_TECH_TEAM_ENABLED !== "true") { console.log(JSON.stringify({ kongTech: "disabled" })); return; }
  const { configuredKongTechTeam, runKongTechTeam } = await import("../server/kong-tech-team");
  const { state, ...counts } = await runKongTechTeam(await configuredKongTechTeam());
  console.log(JSON.stringify({ kongTech: state, ...counts }));
}
main().then(() => process.exit(0), error => {
  const code = (error as { code?: unknown })?.code;
  console.log(`::warning::kong tech team failed: ${typeof code === "string" && /^[A-Z0-9_]{2,40}$/.test(code) ? code : (error as Error)?.name === "ZodError" ? "STATE_INVALID" : "UNEXPECTED"}`);
  process.exit(1);
});

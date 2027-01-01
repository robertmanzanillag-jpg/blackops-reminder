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
  // The same function and the same turn as the server's own clock (server/kong-round.ts): never the same round twice.
  const { runConfiguredKongRound } = await import("../server/kong-round");
  try { console.log(JSON.stringify(await runConfiguredKongRound(process.env, line => console.log(JSON.stringify(line))))); }
  // Also when this round failed: then the office is the one that can still do it (server/kong-round-wake.ts).
  finally { const wake = process.env.KONG_TECH_TEAM_ENABLED === "true" ? await (await import("../server/kong-round-wake")).wakeKongOffice(process.env) : "off"; if (wake !== "off") console.log(JSON.stringify({ officeWake: wake })); }
}
main().then(() => process.exit(0), error => {
  const code = (error as { code?: unknown })?.code;
  console.log(`::warning::kong tech team failed: ${typeof code === "string" && /^[A-Z0-9_]{2,40}$/.test(code) ? code : (error as Error)?.name === "ZodError" ? "STATE_INVALID" : "UNEXPECTED"}`);
  process.exit(1);
});

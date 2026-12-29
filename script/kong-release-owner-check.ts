import { checkKongReleaseOwner } from "../server/kong-release-owner";

checkKongReleaseOwner(process.env.DEFAULT_USER_ID ?? "", true).then(fingerprint => {
  console.log("Verified KONG release account binding", fingerprint);
}).catch((error: unknown) => {
  const diagnostic = error instanceof Error ? error.message : "";
  console.error(/^KONG_OWNER_(OPERATOR_MISMATCH|PROJECT_UNVERIFIED|LEDGER_UNVERIFIED|ACCOUNT_UNVERIFIED|SESSION_UNVERIFIED)$/.test(diagnostic)
    ? diagnostic : "KONG_RELEASE_OWNER_ATTESTATION_UNAVAILABLE");
  process.exitCode = 1;
});

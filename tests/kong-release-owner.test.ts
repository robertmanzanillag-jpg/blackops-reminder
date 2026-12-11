import test from "node:test";
import assert from "node:assert/strict";
import { verifyLegacyReleaseOwner } from "../server/kong-release-owner";

const owner = "mock-user-123";
const fingerprint = "2".repeat(64);
const approved = { owner, configured: owner, operator: owner, ledgerConfigured: true,
  account: { fingerprint, authenticated: true }, enrollment: true };

test("enrollment needs a current authenticated session, matching operator and owner ledger", () => {
  assert.equal(verifyLegacyReleaseOwner(approved), fingerprint);
  for (const change of [{ configured: undefined }, { operator: "other" }, { ledgerConfigured: false },
    { account: undefined }, { account: { fingerprint, authenticated: false } }]) {
    assert.throws(() => verifyLegacyReleaseOwner({ ...approved, ...change }), /KONG_RELEASE_OWNER_REQUIRED/);
  }
});

test("cloud review requires the enrolled account even after the browser session expires", () => {
  const offline = { ...approved, enrollment: false, account: { fingerprint, authenticated: false } };
  assert.equal(verifyLegacyReleaseOwner({ ...offline, pin: fingerprint }), fingerprint);
  for (const pin of [undefined, "", "3".repeat(64)]) {
    assert.throws(() => verifyLegacyReleaseOwner({ ...offline, pin }), /KONG_RELEASE_OWNER_REQUIRED/);
  }
});

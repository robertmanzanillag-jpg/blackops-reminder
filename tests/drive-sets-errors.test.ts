import test from "node:test";
import assert from "node:assert/strict";
import { classifyDriveSetsError } from "../server/social-hub/drive-sets";

test("token endpoint 400 (bare Bad Request) is reported as drive_auth_failed", () => {
  const e = Object.assign(new Error("Bad Request"), { status: 400, config: { url: "https://oauth2.googleapis.com/token" }, response: { status: 400, data: { error: "invalid_grant", error_description: "Token has been expired or revoked." } } });
  const c = classifyDriveSetsError(e);
  assert.equal(c.code, "drive_auth_failed");
  assert.equal(c.status, 503);
  assert.match(c.upstream!, /invalid_grant/);
  assert.match(c.hint, /GOOGLE_DRIVE_REFRESH_TOKEN/);
});
test("missing connector and folder errors get specific codes", () => {
  assert.equal(classifyDriveSetsError(new Error("Google Drive is not connected. Open /api/google-drive/auth")).code, "drive_not_connected");
  assert.equal(classifyDriveSetsError(Object.assign(new Error("File not found: x"), { code: 404 })).code, "drive_folder_not_found");
  assert.equal(classifyDriveSetsError(Object.assign(new Error("Insufficient"), { code: 403 })).code, "drive_permission_denied");
  assert.equal(classifyDriveSetsError(Object.assign(new Error("Bad Request"), { code: 400 })).code, "drive_bad_request");
  assert.equal(classifyDriveSetsError(new Error("ID de Drive inválido.")).status, 400);
});

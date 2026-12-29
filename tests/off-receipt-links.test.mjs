import test from "node:test";
import assert from "node:assert/strict";
import { canOpenSocialResult } from "../shared/metricool-offline.mjs";

test("historical receipts never open the disabled provider or non-web destinations", () => {
  for (const value of [
    undefined, null, "", "https://metricool.com", "https://APP.METRICOOL.com.:443/a",
    "//app.metricool.com/a", "https://other.invalid@metricool.com/a",
    "https://%6detricool.com/a", "javascript:void(0)", "data:text/html,example",
    "https://user@social.invalid", "/relative/result",
  ]) assert.equal(canOpenSocialResult(value), false);
});
test("native receipts remain usable without resolving or opening any URL", () => {
  for (const value of ["https://www.facebook.com/example", "https://www.tiktok.com/@example",
    "https://www.youtube.com/watch?v=test", "https://example.invalid/metricool.com"])
    assert.equal(canOpenSocialResult(value), true);
});

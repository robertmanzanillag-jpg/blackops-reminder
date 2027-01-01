import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("GitHub's job knows which office it wakes, and one repository variable stops it", () => {
  const workflow = readFileSync(new URL("../.github/workflows/office-worker-cloud.yml", import.meta.url), "utf8");
  assert.match(workflow, /KONG_ROUND_OFFICE_URL: \$\{\{ vars\.KONG_ROUND_OFFICE_URL \|\| 'https:\/\/robertwebsites\.com' \}\}/);
});

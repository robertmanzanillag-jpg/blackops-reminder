import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const root = new URL("../.github/workflows/", import.meta.url);
const allowed = new Map([
  ["clippers-cloud-lanes.yml", ["gate", "lane", "series"]],
  ["clippers-streamers-publish.yml", ["render"]],
  ["kong-video-brief.yml", ["brief"]],
]);
const read = file => readFileSync(new URL(file, root), "utf8").split("\n").filter(line=>!/^\s*#/.test(line)).join("\n");
for(const [file,names] of allowed) test(file+" contains only independent jobs with read-only permissions",()=>{
  const source=read(file);
  const jobs=source.split(/^jobs:\s*$/m)[1];
  assert.deepEqual(Array.from(jobs.matchAll(/^  ([\w-]+):\s*$/gm),match=>match[1]),names);
  assert.match(source,/contents: read/);
  assert.match(source,/github\.ref == /);
  assert.doesNotMatch(source,/METRICOOL_(?:USER|API|TOKEN|MCP)|secrets\.[\w]*METRICOOL|OFFICE_SOURCE_REF|: write\s*$|--growth-only|reviewed-hour-window|if: \$\{\{ false \}\}/mi);
  assert.match(source,/persist-credentials: false/);
  if(file.startsWith("kong-")){
    assert.match(source,/node script\/kong-video-brief.mjs --dry-run/);
    assert.match(source,/actions\/upload-artifact/);
    assert.doesNotMatch(source,/secrets\.|DATABASE_URL|gh api|git push|npm ci/);
  }
});
test("other workflows do not pass provider credentials or invoke its workers",()=>{
  for(const file of readdirSync(root).filter(name=>/\.ya?ml$/.test(name)&&!allowed.has(name))){
    assert.doesNotMatch(read(file),/metricool|clippers-(?:cloud-lanes|streamer-cloud-worker|reviewed-hour-window-cloud)|kong-video-brief/i,file);
  }
});

test("series writer is opt-in, single-writer and uses a read-only checkout",()=>{
  const source=read("clippers-cloud-lanes.yml");
  const series=source.split("\n  series:\n")[1];
  for(const guard of [
    "github.ref == 'refs/heads/main'",
    "vars.CLIPPERS_CLOUD_LANES_KILL_SWITCH != 'true'",
    "vars.CLIPPERS_SERIES_ENABLED == 'true' && vars.CLIPPERS_SERIES_MAC_RETIRED == 'true'",
    "inputs.dry_run && '--check' || '--publicar'",
    "persist-credentials: false",
    "cancel-in-progress: false",
  ]) assert.ok(series.includes(guard),guard);
  assert.doesNotMatch(series,/upload-artifact|git push|permissions:/);
});

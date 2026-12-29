import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { defaultRunners, missingSecrets } from '../script/clippers-cloud-lanes.mjs';

test('cloud lanes retain trusted checkout, original windows, opt-ins and no social publishing inputs', async () => {
  const yaml = await readFile(new URL('../.github/workflows/clippers-cloud-lanes.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(yaml, /metricool|PUBLIC_MEDIA_UPLOAD|MARKETPLACE_CLOUD_PUBLISH|OFFICE_SOURCE_REF|head_sha/i);
  for (const text of ['contents: read', 'persist-credentials: false', 'ref: ${{ github.sha }}',
    "github.ref == 'refs/heads/main'", "vars.CLIPPERS_CLOUD_LANES_ENABLED == 'true'",
    "vars.CLIPPERS_CLOUD_LANES_KILL_SWITCH != 'true'", "vars.CLIPPERS_CLOUD_SLEEP_ENABLED == 'true'",
    '"$hour" -eq 4', '"$hour" -eq 7', '"$dow" -eq 7', '"$hour" -eq 0', '--respect-interval', '--dry-run',
    'CLIPPERS_YOUTUBE_CLOUD_UPLOAD_ENABLED', 'CLIPPERS_YOUTUBE_PUBLISH_AUTHORIZED',
    'CLIPPERS_YOUTUBE_API_PROJECT_AUDIT_VERIFIED', 'CLIPPERS_DRIVE_WORKSPACE_FOLDER_ID'])
    assert.ok(yaml.includes(text), text);
  assert.equal((yaml.match(/"\$minute" -lt 15/g) ?? []).length, 3);
});

test('marketplace requires Drive only and refuses to render unverified supply', async () => {
  assert.deepEqual(missingSecrets('marketplace', {}), missingSecrets('content', {}));
  for (const stdout of ['invalid', '{"status":"blocked","accepted":0}', '{"status":"ready","accepted":0}']) {
    const calls = [];
    const r = await defaultRunners.marketplace({ workspaceRoot: '/virtual', env: {}, run: (_, args) => {
      calls.push(args); return {stdout};
    }});
    assert.deepEqual(calls, [['script/clippers-marketplace-intake.mjs']]);
    assert.equal(r.status, 'held');
    assert.deepEqual(r.heldReasons, ['stage_supply']);
  }
});

test('dry and normal marketplace jobs stop at draft rendering and surface failed or partial output', async () => {
  for (const dryRun of [true, false]) for (const status of ['blocked', 'partial', 'ready']) {
    const calls = [];
    const env = { CLIPPERS_TARGET_DAILY_CLIPS: '4', CLIPPERS_MARKETPLACE_SNAPSHOT_MAX_AGE_HOURS: '24' };
    const r = await defaultRunners.marketplace({ workspaceRoot: '/virtual', env, dryRun, run: (_, args, opts) => {
      calls.push({args, env:opts.env});
      return { stdout: JSON.stringify(calls.length === 1 ? { status:'ready', accepted:2 }
        : { status, summary: { rendered:status === 'partial' ? 2 : 4 } }) };
    }});
    assert.deepEqual(calls.map(c => c.args[0]), ['script/clippers-marketplace-intake.mjs', 'script/clippers-render-campaign-drafts.mjs']);
    assert.deepEqual(calls[0].env, {...env, CLIPPERS_WORKSPACE_ROOT:'/virtual'});
    assert.equal(r.status, status === 'blocked' ? 'held' : 'completed');
    assert.equal(r.counts.rendered, status === 'blocked' ? 0 : status === 'partial' ? 2 : 4);
  }
});

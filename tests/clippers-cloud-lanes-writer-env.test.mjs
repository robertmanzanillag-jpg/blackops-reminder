import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import test from 'node:test';
import { defaultRunners } from '../script/clippers-cloud-lanes.mjs';
import { runClipperFreeLocalWorker } from '../script/clippers-free-local-worker.mjs';
import { metricoolWriteRefusal } from '../shared/clippers-metricool-writer.mjs';

const env = {
  CLIPPERS_RUNTIME: 'cloud', GITHUB_ACTIONS: 'true',
  METRICOOL_USER_TOKEN: 'fixture', METRICOOL_USER_ID: 'fixture', CLIPPERS_METRICOOL_BLOG_ID: 'fixture',
  CLIPPERS_METRICOOL_AUTOPUBLISH_AUTHORIZED: 'true', CLIPPERS_PUBLIC_MEDIA_UPLOAD_AUTHORIZED: 'true',
  GOOGLE_DRIVE_CLIENT_SECRET: 'fixture', OFFICE_DATABASE_URL: 'fixture', NODE_OPTIONS: 'fixture',
};

test('cloud marketplace runs only intake and render, without inheriting credentials or writer flags', async () => {
  const calls = [];
  const run = (command, args, options) => {
    calls.push({ command, args, env: options.env });
    return { stdout: JSON.stringify(calls.length === 1 ? {status:'ready', accepted:1} : {status:'ready', summary:{rendered:1}}) };
  };
  const result = await defaultRunners.marketplace({ workspaceRoot: '/virtual', env, run });
  assert.equal(result.status, 'completed');
  assert.deepEqual(calls.map(c => c.args), [['script/clippers-marketplace-intake.mjs'], ['script/clippers-render-campaign-drafts.mjs']]);
  for (const c of calls) {
    assert.equal(c.command, process.execPath);
    assert.deepEqual(c.env, { CLIPPERS_WORKSPACE_ROOT: '/virtual' });
    assert.equal(metricoolWriteRefusal(6431687, c.env), 'METRICOOL_DISABLED');
  }
});

test('Mac free worker strips cloud marker and rejects legacy writer flags', async t => {
  const trap = t.mock.method(globalThis, 'fetch', async () => { throw Error('unexpected transport'); });
  for (const key of ['mkdir', 'writeFile', 'rename', 'unlink']) t.mock.method(fs, key, async () => {});
  t.mock.method(fs, 'open', async () => ({writeFile: async () => {}, close: async () => {}}));
  t.mock.method(fs, 'readFile', async () => '{}');
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const calls = [];
  const run = (command, args, options) => { calls.push({args, env: options.env}); return { status: 0 }; };
  await runClipperFreeLocalWorker({ projectRoot: '/virtual', env, run,
    loadEnvironment: () => [], sendOfficeBridge: async () => ({ status: 'skipped' }) });
  assert.ok(calls.length > 0);
  for (const c of calls) {
    assert.equal(c.env.CLIPPERS_RUNTIME, undefined);
    assert.equal(metricoolWriteRefusal(6431687, c.env), 'METRICOOL_DISABLED');
    assert.doesNotMatch(c.args.join(' '), /metricool|reconcile-publications/);
  }
  assert.equal(trap.mock.callCount(), 0);
});

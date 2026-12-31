import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const script = resolve('script/replit-sync-from-github.sh');
function run(github, replit, ...args) {
  const root = mkdtempSync(join(tmpdir(), 'replit-sync-')), there = join(root, 'github'), here = join(root, 'replit');
  const git = (cwd, ...rest) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...rest], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    mkdirSync(join(there, 'server'), { recursive: true }); git(there, 'init', '-q', '-b', 'main'); writeFileSync(join(there, '.replit'), replit ?? github); writeFileSync(join(there, 'server/a.ts'), 'one\n'); git(there, 'add', '-A'); git(there, 'commit', '-qm', 'base');
    const base = git(there, 'rev-parse', 'HEAD'); git(root, 'clone', '-q', there, here);
    writeFileSync(join(there, '.replit'), github); writeFileSync(join(there, 'server/a.ts'), 'two\n'); git(there, 'add', '-A'); git(there, 'commit', '-qm', 'next');
    const out = execFileSync('bash', [script, ...args], { cwd: here, encoding: 'utf8', env: { ...process.env, SYNC_REPO: there, SYNC_BRANCH: 'main', SYNC_BASE: base } });
    return { out, settings: readFileSync(join(here, '.replit'), 'utf8'), file: readFileSync(join(here, 'server/a.ts'), 'utf8') };
  } finally { rmSync(root, { recursive: true, force: true }); }
}
const before = '[env]\nPORT = "5000"\nOLD_ONE = "keep-me-private"\n\n[userenv.production]\nMODE = "value-a"\n', after = '[env]\nPORT = "5000"\n\n[userenv.production]\nMODE = "value-b"\nNEW_SWITCH = "hidden-value"\n';
test('the sync says which .replit settings it did not bring, by name and never by value', () => {
  const { out, settings, file } = run(after, before, '--apply');
  assert.match(out, /ATENCIÓN: \.replit no se copia/); assert.match(out, /^FALTA AQUÍ +\[userenv\.production\] NEW_SWITCH$/m); assert.match(out, /^VALOR DISTINTO +\[userenv\.production\] MODE$/m); assert.match(out, /^SOLO EN REPLIT +\[env\] OLD_ONE$/m); assert.doesNotMatch(out, /PORT/);
  assert.doesNotMatch(out, /hidden-value|value-a|value-b|keep-me-private/); assert.equal(settings, before, 'never written'); assert.equal(file, 'two\n'); assert.match(out, /APLICADO desde/);
});
test('the same name in two sections is two settings, and equal files say so', () => {
  assert.match(run('[a]\nX = "1"\n[b]\nX = "2"\n', '[a]\nX = "1"\n').out, /^FALTA AQUÍ +\[b\] X$/m);
  assert.match(run(after, after).out, /\.replit: mismos ajustes que en GitHub\./);
});

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, lstat, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { build } from 'vite';
import { pathToFileURL } from 'node:url';
import { OFFICE_UI_HARNESS_FILES, OFFICE_UI_STATIC_EXCLUSIONS, collectStaticBundle, materializeStaticBundle } from './software-factory-ui-static.mjs';
import { runOfficeUiOracle } from './software-factory-office-ui-docker-oracle.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const sha = /^[a-f0-9]{40}$/;
const hash = /^[a-f0-9]{64}$/;

async function sourceManifest(root) {
  const files = [];
  let bytes = 0;
  async function walk(directory, prefix = '') {
    for (const name of (await readdir(directory)).sort()) {
      const relative = prefix ? `${prefix}/${name}` : name;
      if (relative === '.git' || relative === 'node_modules' || relative === '__factory_baseline') continue;
      const file = path.join(directory, name), info = await lstat(file);
      if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) throw Error('UI_SOURCE_SPECIAL_FILE');
      if (info.isDirectory()) await walk(file, relative);
      else {
        if (files.length >= 10000 || (bytes += info.size) > 64 * 1024 * 1024) throw Error('UI_SOURCE_LIMIT');
        files.push([relative, digest(await readFile(file))]);
      }
    }
  }
  await walk(root);
  return digest(JSON.stringify(files));
}

async function harnessManifest(root) {
  const files = await Promise.all(OFFICE_UI_HARNESS_FILES.map(async file => [file, digest(await readFile(path.join(root, file)))]));
  return digest(JSON.stringify(files));
}

async function buildStatic(sourceRoot, destination) {
  await build({ root: path.join(sourceRoot, 'client'), configFile: path.join(sourceRoot, 'vite.config.ts'), logLevel: 'error',
    build: { outDir: destination, emptyOutDir: true } });
  const bundle = await collectStaticBundle(destination);
  return materializeStaticBundle(bundle, destination + '-static');
}

export async function runOfficeUiDockerSimulation(input) {
  const baselineRoot = path.resolve(input.baselineRoot);
  const candidateRoot = path.resolve(input.candidateRoot);
  const { baseSha, headSha, workflowSha256, harnessSha256, runId, runAttempt, dockerImage } = input;
  const evidenceRoot = path.resolve(input.evidenceRoot ?? '/artifacts');
  if (!sha.test(baseSha) || !sha.test(headSha) || baseSha === headSha ||
      !hash.test(workflowSha256) || !hash.test(harnessSha256) ||
      typeof runId !== 'string' || !/^factory-asistente-docker:[a-f0-9]{40}$/.test(runId) ||
      runAttempt !== '1' || typeof dockerImage !== 'string' || !/^[a-zA-Z0-9./:_-]+@sha256:[a-f0-9]{64}$/.test(dockerImage)) {
    throw Error('UI_DOCKER_INPUT_INVALID');
  }
  assert.equal(await harnessManifest(baselineRoot), harnessSha256);
  assert.equal(await harnessManifest(candidateRoot), harnessSha256);
  const temp = await mkdtemp(path.join(os.tmpdir(), 'factory-office-ui-docker-'));
  try {
    const staticRoot = path.join(temp, 'static');
    const baselineBuild = path.join(temp, 'baseline-build');
    const candidateBuild = path.join(temp, 'candidate-build');
    const baselineStaticManifest = await buildStatic(baselineRoot, baselineBuild);
    const candidateStaticManifest = await buildStatic(candidateRoot, candidateBuild);
    const baselineStatic = baselineBuild + '-static';
    const candidateStatic = candidateBuild + '-static';
    await mkdir(staticRoot, { recursive: false });
    await cp(baselineStatic, path.join(staticRoot, 'baseline'), { recursive: true, errorOnExist: true });
    await cp(candidateStatic, path.join(staticRoot, 'candidate'), { recursive: true, errorOnExist: true });
    const provenance = {
      version: 1, scope: 'office-ui-regression', projectId: 'asistente',
      repository: 'robertmanzanillag-jpg/blackops-reminder', baseSha, headSha, runId, runAttempt,
      workflowSha256, harnessSha256, runner: 'replit-docker', dockerImage,
      staticExclusions: OFFICE_UI_STATIC_EXCLUSIONS,
      baseline: { sourceManifestSha256: await sourceManifest(baselineRoot), staticManifest: baselineStaticManifest },
      candidate: { sourceManifestSha256: await sourceManifest(candidateRoot), staticManifest: candidateStaticManifest },
    };
    const provenancePath = path.join(temp, 'provenance.json');
    await writeFile(provenancePath, JSON.stringify(provenance), { flag: 'wx', mode: 0o600 });
    await mkdir(evidenceRoot, { recursive: true });
    return await runOfficeUiOracle({ staticRoot, provenancePath, evidenceRoot });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [baselineRoot, candidateRoot, baseSha, headSha, workflowSha256, harnessSha256, runId, runAttempt, dockerImage] = process.argv.slice(2);
  await runOfficeUiDockerSimulation({ baselineRoot, candidateRoot, baseSha, headSha, workflowSha256, harnessSha256, runId, runAttempt, dockerImage });
}

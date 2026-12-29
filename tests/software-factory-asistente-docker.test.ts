import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { OFFICE_UI_JOURNEYS } from "../server/software-factory-office-ui-evidence";
import { OFFICE_UI_HARNESS_FILES, OFFICE_UI_STATIC_EXCLUSIONS } from "../script/software-factory-ui-static.mjs";
import { createAsistenteDockerAttestation, createAsistenteFactoryDockerChecks, FACTORY_ASISTENTE_BROWSER_IMAGE, FACTORY_ASISTENTE_DOCKER_FIXED_TEST_PATHS, FACTORY_ASISTENTE_NODE_IMAGE, readAsistenteDockerCandidateIdentity } from "../server/software-factory-asistente-docker";
import type { FactoryIsolatedRunEvidence } from "../server/software-factory-builder";

const gitHash = (type: string, bytes: Buffer) => createHash("sha1").update(`${type} ${bytes.length}\0`).update(bytes).digest("hex");
const blob = (text: Buffer) => gitHash("blob", text);

async function fixture(failAt?: string) {
  const repository = "robertmanzanillag-jpg/blackops-reminder";
  const baseSha = "a".repeat(40), headSha = "b".repeat(40), treeSha = "c".repeat(40);
  const packageJson = await readFile("package.json"), packageLock = await readFile("package-lock.json");
  const testText = Buffer.from("import test from 'node:test'; test('selected regression',()=>{});\n");
  const files = new Map<string, Buffer>([
    ["package.json", packageJson], ["package-lock.json", packageLock], ["tests/sample.test.ts", testText],
  ]);
  const entries = [
    { path: "package.json", type: "blob", mode: "100644", sha: blob(packageJson), size: packageJson.length },
    { path: "package-lock.json", type: "blob", mode: "100644", sha: blob(packageLock), size: packageLock.length },
    { path: "tests", type: "tree", mode: "040000", sha: "d".repeat(40) },
    { path: "tests/sample.test.ts", type: "blob", mode: "100644", sha: blob(testText), size: testText.length },
    { path: "archive.zip", type: "blob", mode: "100644", sha: "f".repeat(40), size: 4 * 1024 * 1024 + 1 },
    { path: "unrelated-media.mp4", type: "blob", mode: "100644", sha: "9".repeat(40), size: 60 * 1024 * 1024 },
  ];
  const fetched: string[] = [];
  const client: any = { git: {
    getCommit: async ({ commit_sha }: any) => ({ data: { sha: commit_sha, tree: { sha: treeSha } } }),
    getTree: async () => ({ data: { sha: treeSha, truncated: false, tree: entries } }),
    getBlob: async ({ file_sha }: any) => {
      fetched.push(file_sha);
      const content = [...files.values()].find(value => blob(value) === file_sha);
      assert.ok(content, `Unexpected blob ${file_sha}`);
      return { data: { sha: file_sha, encoding: "base64", size: content!.length, content: content!.toString("base64") } };
    },
  } };
  const runs: Array<{ image: string; argv: string[]; workspace: string }> = [];
  let preflights = 0;
  const makeRunner = (image: string) => Object.assign(async ({ workspace, argv, signal }: any): Promise<FactoryIsolatedRunEvidence> => {
    signal.throwIfAborted();
    runs.push({ image, argv, workspace });
    if (failAt && argv.includes(failAt)) throw Error("ISOLATED_CHECK_FAILED");
    return { image, commandSha256: createHash("sha256").update(JSON.stringify(argv)).digest("hex"),
      outputSha256: createHash("sha256").update(argv.join("\0")).digest("hex"), exitCode: 0 };
  }, { preflight: async (signal?: AbortSignal) => { signal?.throwIfAborted(); preflights++; } });
  const checks = createAsistenteFactoryDockerChecks({
    nodeRunner: makeRunner(FACTORY_ASISTENTE_NODE_IMAGE),
    browserRunner: makeRunner(FACTORY_ASISTENTE_BROWSER_IMAGE),
  });
  const patchSha256 = "e".repeat(64);
  const candidate: any = { repository, baseSha, headSha, patchSha256, treeSha,
    branch: `factory/${baseSha}-${patchSha256}`, changedFiles: ["tests/sample.test.ts"] };
  return { checks, client, candidate, runs, fetched, get preflights() { return preflights; } };
}

test("Asistente Docker checks bind test, typecheck, build and browser evidence to the exact candidate", async () => {
  const f = await fixture(), signal = new AbortController().signal;
  await f.checks.preflight(signal);
  const result = await f.checks.verifyCandidate({ client: f.client, candidate: f.candidate, testPaths: ["tests/sample.test.ts"], signal });
  assert.ok("artifactIds" in result);
  if (!("artifactIds" in result)) return;
  assert.equal(f.fetched.length, 3, "only package manifests and the selected test are downloaded");
  assert.equal(result.artifactIds.length, 5);
  assert.ok(result.artifactIds.every(value => /^factory-asistente-docker-v1:[A-Za-z0-9_-]+:[a-f0-9]{64}$/.test(value)));
  assert.deepEqual(readAsistenteDockerCandidateIdentity(result.artifactIds, {
    repository: f.candidate.repository, baseSha: f.candidate.baseSha, headSha: f.candidate.headSha,
    changedFiles: f.candidate.changedFiles,
  }), f.candidate);
  assert.deepEqual(f.runs.map(run => run.argv), [
    ["node", "--import", "tsx", "--test", "tests/sample.test.ts"],
    ["npm", "run", "check", "--", "--tsBuildInfoFile", "/tmp/factory-tsbuildinfo"],
    ["npm", "run", "build"],
    ["node", "--import", "tsx", "--test", "--test-concurrency=1", "tests/software-factory-simulator.test.ts", "tests/software-factory-panel.test.mjs"],
    ["node", "--import", "tsx", "tests/marketing-learning-ui.mjs"],
  ]);
  assert.ok(f.runs.every(run => run.workspace === f.runs[0].workspace));
  assert.equal(f.preflights, 2, "both pinned images are checked before model work");
  await assert.rejects(access(f.runs[0].workspace));
});

async function baseFingerprintFixture(mismatchPath?: string) {
  const baseSha = "a".repeat(40), treeSha = "c".repeat(40);
  const selectedTestPath = "tests/software-factory-asistente-docker.test.ts";
  const paths = ["package.json", "package-lock.json", ...FACTORY_ASISTENTE_DOCKER_FIXED_TEST_PATHS, selectedTestPath];
  const files = new Map<string, Buffer>();
  for (const file of paths) files.set(file, await readFile(file));
  if (mismatchPath) files.set(mismatchPath, Buffer.from("changed executor input\n"));
  const entries: any[] = [], directories = new Set<string>(), pathBySha = new Map<string, string>();
  for (const [file, content] of files) {
    const segments = file.split("/");
    for (let i = 1; i < segments.length; i++) directories.add(segments.slice(0, i).join("/"));
    const hash = blob(content);
    entries.push({ path: file, type: "blob", mode: "100644", sha: hash, size: content.length });
    pathBySha.set(hash, file);
  }
  for (const directory of directories) entries.push({ path: directory, type: "tree", mode: "040000", sha: "b".repeat(40) });
  entries.sort((a, b) => a.path.localeCompare(b.path));
  const fetched: string[] = [];
  const client: any = { git: {
    getCommit: async ({ commit_sha }: any) => ({ data: { sha: commit_sha, tree: { sha: treeSha } } }),
    getTree: async () => ({ data: { sha: treeSha, truncated: false, tree: entries } }),
    getBlob: async ({ file_sha }: any) => {
      const file = pathBySha.get(file_sha);
      assert.ok(file, `Unexpected fingerprint blob ${file_sha}`);
      fetched.push(file!);
      const content = files.get(file!)!;
      return { data: { sha: file_sha, encoding: "base64", size: content.length, content: content.toString("base64") } };
    },
  } };
  return { baseSha, client, fetched };
}

test("base fingerprints match the executor inputs and block dependency or test drift", async () => {
  const f = await fixture(), base = await baseFingerprintFixture();
  const verified = await f.checks.verifyBaseFingerprint({
    client: base.client, baseSha: base.baseSha, testPaths: ["tests/software-factory-asistente-docker.test.ts"], signal: new AbortController().signal,
  });
  assert.match(verified.fingerprintSha256, /^[a-f0-9]{64}$/);
  assert.equal(base.fetched.length, 6);

  for (const changedPath of ["package-lock.json", "tests/software-factory-panel.test.mjs"]) {
    const drift = await baseFingerprintFixture(changedPath);
    await assert.rejects(f.checks.verifyBaseFingerprint({
      client: drift.client, baseSha: drift.baseSha, testPaths: ["tests/software-factory-asistente-docker.test.ts"], signal: new AbortController().signal,
    }), /FACTORY_DOCKER_BASE_FINGERPRINT_MISMATCH/);
  }
});

test("UI simulation exports filter large media and archives from both base and candidate", async () => {
  const f = await fixture();
  const files = new Map<string, Buffer>();
  for (const file of ["package.json", "package-lock.json", ...OFFICE_UI_HARNESS_FILES, "script/software-factory-office-ui-docker.mjs", "script/software-factory-office-ui-docker-oracle.mjs"]) {
    files.set(file, await readFile(file));
  }
  files.set("tests/sample.test.ts", Buffer.from("import test from 'node:test'; test('fixture',()=>{});\n"));
  const entries: any[] = [], directories = new Set<string>(), pathBySha = new Map<string, string>();
  for (const [file, content] of files) {
    const segments = file.split("/");
    for (let i = 1; i < segments.length; i++) directories.add(segments.slice(0, i).join("/"));
    const hash = blob(content);
    entries.push({ path: file, type: "blob", mode: "100644", sha: hash, size: content.length });
    pathBySha.set(hash, file);
  }
  for (const directory of directories) entries.push({ path: directory, type: "tree", mode: "040000", sha: "d".repeat(40) });
  entries.push({ path: "client", type: "tree", mode: "040000", sha: "e".repeat(40) });
  entries.push({ path: "client/public", type: "tree", mode: "040000", sha: "f".repeat(40) });
  entries.push({ path: "client/public/local-news", type: "tree", mode: "040000", sha: "9".repeat(40) });
  entries.push({ path: "client/public/local-news/miami-news-profile.png", type: "blob", mode: "100644", sha: "8".repeat(40), size: 5 * 1024 * 1024 });
  entries.push({ path: "unrelated-backup.zip", type: "blob", mode: "100644", sha: "7".repeat(40), size: 10 * 1024 * 1024 });
  entries.sort((a, b) => a.path.localeCompare(b.path));
  const fetched: string[] = [];
  const client: any = { git: {
    getCommit: async ({ commit_sha }: any) => commit_sha === f.candidate.headSha
      ? { data: { sha: commit_sha, tree: { sha: f.candidate.treeSha }, parents: [{ sha: f.candidate.baseSha }], message: `Factory candidate ${f.candidate.patchSha256}` } }
      : { data: { sha: commit_sha, tree: { sha: f.candidate.treeSha } } },
    getTree: async () => ({ data: { sha: f.candidate.treeSha, truncated: false, tree: entries } }),
    getBlob: async ({ file_sha }: any) => {
      const file = pathBySha.get(file_sha);
      assert.ok(file, `Unselected GitHub blob fetched: ${file_sha}`);
      fetched.push(file!);
      const content = files.get(file!)!;
      return { data: { sha: file_sha, encoding: "base64", size: content.length, content: content.toString("base64") } };
    },
  } };
  const noopRunner: any = Object.assign(async () => { throw Error("NOT_EXPECTED"); }, { preflight: async () => {} });
  const screenshots = new Map<string, Buffer>();
  const now = new Date("2026-12-14T00:00:00.000Z");
  const evidenceDirectory = { value: "" };
  const browserRunner: any = Object.assign(async ({ argv, artifactDirectory }: any) => {
    const [, , , , baseSha, headSha, workflowSha256, harnessSha256, runId, runAttempt, dockerImage] = argv;
    const png = Buffer.alloc(120);
    png.set([137, 80, 78, 71, 13, 10, 26, 10]);
    const digest = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");
    const manifestFiles = [{ path: "index.html", sha256: "a".repeat(64) }];
    const manifest = { files: manifestFiles, sha256: digest(JSON.stringify(manifestFiles)) };
    const cases = (role: "baseline" | "candidate") => ["desktop", "mobile"].flatMap(viewport =>
      OFFICE_UI_JOURNEYS.map(scenarioId => {
        const name = `screenshots/${role}-${viewport}-${scenarioId}.png`;
        screenshots.set(name, png);
        return { viewport, scenarioId, screenshot: name, screenshotSha256: digest(png), errors: [], passed: true };
      }));
    const report = {
      version: 1, synthetic: true, scope: "office-ui-regression", projectId: "asistente",
      createdAt: now.toISOString(), passed: true, scenarioSha256: digest(JSON.stringify(OFFICE_UI_JOURNEYS)),
      provenance: {
        version: 1, scope: "office-ui-regression", projectId: "asistente",
        repository: "robertmanzanillag-jpg/blackops-reminder", baseSha, headSha, runId, runAttempt,
        workflowSha256, harnessSha256, runner: "replit-docker", dockerImage,
        staticExclusions: OFFICE_UI_STATIC_EXCLUSIONS,
        baseline: { sourceManifestSha256: "b".repeat(64), staticManifest: manifest },
        candidate: { sourceManifestSha256: "c".repeat(64), staticManifest: manifest },
      },
      baseline: { role: "baseline", headSha: baseSha, cases: cases("baseline") },
      candidate: { role: "candidate", headSha, cases: cases("candidate") },
    };
    evidenceDirectory.value = artifactDirectory;
    await writeFile(path.join(artifactDirectory, "evidence.json"), JSON.stringify(report));
    for (const [name, bytes] of screenshots) {
      const target = path.join(artifactDirectory, name);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes);
    }
    return { image: dockerImage, commandSha256: createHash("sha256").update(JSON.stringify(argv)).digest("hex"),
      outputSha256: "e".repeat(64), exitCode: 0 };
  }, { preflight: async () => {} });
  const checks = createAsistenteFactoryDockerChecks({ nodeRunner: noopRunner, browserRunner });
  const kinds = ["selected-tests", "typecheck", "build", "browser-regressions", "browser-learning-ui"];
  const artifactIds = kinds.map((kind, index) => createAsistenteDockerAttestation(kind, f.candidate, {
    image: index % 2 ? FACTORY_ASISTENTE_NODE_IMAGE : FACTORY_ASISTENTE_BROWSER_IMAGE,
    commandSha256: String(index + 1).repeat(64), outputSha256: "f".repeat(64), exitCode: 0,
  }));
  const evidence = await checks.simulateCandidate({
    client, candidate: f.candidate,
    tests: { projectId: "asistente", baseSha: f.candidate.baseSha, headSha: f.candidate.headSha, kind: "tests",
      passed: true, warnings: [], actorId: "factory-asistente-docker", artifactIds } as any,
    projectId: "asistente", signal: new AbortController().signal, now: () => now,
  });
  assert.equal(evidence.passed, true);
  assert.ok(evidenceDirectory.value);
  assert.ok(fetched.includes("package.json"));assert.ok(fetched.includes("package-lock.json"));
  assert.ok(fetched.every(file => file !== "unrelated-backup.zip" && !file.startsWith("client/public/")));
  assert.equal(fetched.filter(file => file === "script/software-factory-office-ui-docker.mjs").length, 2);
});

test("a failed isolated check blocks the candidate and does not produce success evidence", async () => {
  const f = await fixture("build");
  const result = await f.checks.verifyCandidate({ client: f.client, candidate: f.candidate,
    testPaths: ["tests/sample.test.ts"], signal: new AbortController().signal });
  assert.deepEqual(result, { failed: true });
  assert.equal(f.runs.length, 3);
});

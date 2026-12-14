import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { createAsistenteFactoryDockerChecks, FACTORY_ASISTENTE_BROWSER_IMAGE, FACTORY_ASISTENTE_NODE_IMAGE, readAsistenteDockerCandidateIdentity } from "../server/software-factory-asistente-docker";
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
  ];
  const client: any = { git: {
    getCommit: async ({ commit_sha }: any) => ({ data: { sha: commit_sha, tree: { sha: treeSha } } }),
    getTree: async () => ({ data: { sha: treeSha, truncated: false, tree: entries } }),
    getBlob: async ({ file_sha }: any) => {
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
  return { checks, client, candidate, runs, get preflights() { return preflights; } };
}

test("Asistente Docker checks bind test, typecheck, build and browser evidence to the exact candidate", async () => {
  const f = await fixture(), signal = new AbortController().signal;
  await f.checks.preflight(signal);
  const result = await f.checks.verifyCandidate({ client: f.client, candidate: f.candidate, testPaths: ["tests/sample.test.ts"], signal });
  assert.ok("artifactIds" in result);
  if (!("artifactIds" in result)) return;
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

test("a failed isolated check blocks the candidate and does not produce success evidence", async () => {
  const f = await fixture("build");
  const result = await f.checks.verifyCandidate({ client: f.client, candidate: f.candidate,
    testPaths: ["tests/sample.test.ts"], signal: new AbortController().signal });
  assert.deepEqual(result, { failed: true });
  assert.equal(f.runs.length, 3);
});

import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createGitHubFactorySourceExporter } from "./software-factory-github";
import { FACTORY_ASISTENTE_REPOSITORY, type FactoryPilotGitHubClient } from "./software-factory-github-client";
import type { FactoryIsolatedRunEvidence, IsolatedCommand } from "./software-factory-builder";
import { isFactoryTestPath } from "./software-factory-company-auto";
import type { PreparedFactoryCandidate } from "./software-factory-github-publisher";

export const FACTORY_ASISTENTE_NODE_IMAGE = "node@sha256:c0a93797ee78814ae6d32fcca2561fdbbe423149c3f5389aad32d86e9fd85bd4";
export const FACTORY_ASISTENTE_BROWSER_IMAGE = "mcr.microsoft.com/playwright@sha256:5b8f294aff9041b7191c34a4bab3ac270157a28774d4b0660e9743297b697e48";

export type FactoryAsistenteDockerRunner = ((command: IsolatedCommand) => Promise<FactoryIsolatedRunEvidence>) & {
  preflight(signal?: AbortSignal): Promise<void>;
};

const sha = /^[a-f0-9]{40}$/;
const digest = /^[a-f0-9]{64}$/;
const artifact = (kind: string, candidate: PreparedFactoryCandidate, run: FactoryIsolatedRunEvidence) => {
  if (!run || run.exitCode !== 0 || !digest.test(run.commandSha256) || !digest.test(run.outputSha256) ||
      !/^[a-zA-Z0-9./:_-]+@sha256:[a-f0-9]{64}$/.test(run.image)) throw Error("FACTORY_DOCKER_ATTESTATION_INVALID");
  return `factory-asistente-docker-v1:${createHash("sha256").update(JSON.stringify([
    kind, candidate.repository, candidate.baseSha, candidate.headSha, run.image, run.commandSha256, run.outputSha256, run.exitCode,
  ])).digest("hex")}`;
};

export function createAsistenteFactoryDockerChecks(options: {
  nodeRunner: FactoryAsistenteDockerRunner;
  browserRunner: FactoryAsistenteDockerRunner;
}) {
  const dependencyFingerprint = async () => {
    const [localPackage, localLock] = await Promise.all([
      readFile(path.resolve("package.json")),
      readFile(path.resolve("package-lock.json")),
    ]);
    return { packageSha256: createHash("sha256").update(localPackage).digest("hex"),
      lockSha256: createHash("sha256").update(localLock).digest("hex") };
  };
  const preflight = async (signal: AbortSignal) => {
    signal.throwIfAborted();
    await options.nodeRunner.preflight(signal);
    signal.throwIfAborted();
    await options.browserRunner.preflight(signal);
    signal.throwIfAborted();
    // Dependencies must match the immutable source revision; the candidate
    // cannot replace package manifests because Factory write scope denies them.
    return dependencyFingerprint();
  };

  const verifyCandidate = async (input: {
    client: Pick<FactoryPilotGitHubClient, "git">;
    candidate: PreparedFactoryCandidate;
    testPaths: readonly string[];
    signal: AbortSignal;
  }) => {
    const { candidate, signal } = input;
    if (candidate.repository !== FACTORY_ASISTENTE_REPOSITORY || !sha.test(candidate.baseSha) ||
        !sha.test(candidate.headSha) || candidate.baseSha === candidate.headSha ||
        !Array.isArray(input.testPaths) || !input.testPaths.length || input.testPaths.length > 6 ||
        new Set(input.testPaths).size !== input.testPaths.length || input.testPaths.some(p => !isFactoryTestPath(p))) {
      throw Error("FACTORY_DOCKER_CANDIDATE_INVALID");
    }
    const expected = await dependencyFingerprint();
    const workspace = await mkdtemp(path.join(os.tmpdir(), "factory-asistente-docker-"));
    try {
      const exporter = createGitHubFactorySourceExporter({
        repositories: [FACTORY_ASISTENTE_REPOSITORY],
        client: { rest: { git: {
          getCommit: input.client.git.getCommit,
          getTree: input.client.git.getTree,
          getBlob: input.client.git.getBlob,
        } } },
        signal,
        maxFiles: 10000,
        maxFileBytes: 4 * 1024 * 1024,
        maxTotalBytes: 64 * 1024 * 1024,
      });
      const exported = await exporter(candidate.repository, candidate.headSha, workspace);
      if (exported.sha !== candidate.headSha) throw Error("FACTORY_DOCKER_SOURCE_IDENTITY");
      const [candidatePackage, candidateLock] = await Promise.all([
        readFile(path.join(workspace, "package.json")),
        readFile(path.join(workspace, "package-lock.json")),
      ]);
      if (createHash("sha256").update(candidatePackage).digest("hex") !== expected.packageSha256 ||
          createHash("sha256").update(candidateLock).digest("hex") !== expected.lockSha256) {
        throw Error("FACTORY_DOCKER_DEPENDENCY_LOCK_MISMATCH");
      }
      const run = async (runner: FactoryAsistenteDockerRunner, kind: string, argv: string[]) => {
        signal.throwIfAborted();
        const result = await runner({ workspace, argv, readOnlySource: true, signal });
        signal.throwIfAborted();
        return artifact(kind, candidate, result);
      };
      const artifacts: string[] = [];
      artifacts.push(await run(options.browserRunner, "selected-tests", [
        "node", "--import", "tsx", "--test", ...input.testPaths,
      ]));
      artifacts.push(await run(options.nodeRunner, "typecheck", [
        "npm", "run", "check", "--", "--tsBuildInfoFile", "/tmp/factory-tsbuildinfo",
      ]));
      artifacts.push(await run(options.nodeRunner, "build", ["npm", "run", "build"]));
      artifacts.push(await run(options.browserRunner, "browser-regressions", [
        "node", "--import", "tsx", "--test", "--test-concurrency=1",
        "tests/software-factory-simulator.test.ts", "tests/software-factory-panel.test.mjs",
      ]));
      artifacts.push(await run(options.browserRunner, "browser-learning-ui", [
        "node", "--import", "tsx", "tests/marketing-learning-ui.mjs",
      ]));
      return { artifactIds: artifacts };
    } catch (error) {
      if (error instanceof Error && error.message === "ISOLATED_CHECK_FAILED") return { failed: true as const };
      throw error;
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  };

  return { preflight, verifyCandidate };
}

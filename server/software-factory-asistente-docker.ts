import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createGitHubFactorySourceExporter } from "./software-factory-github";
import { FACTORY_ASISTENTE_REPOSITORY, type FactoryPilotGitHubClient } from "./software-factory-github-client";
import type { FactoryIsolatedRunEvidence, IsolatedCommand } from "./software-factory-builder";
import { isFactoryTestPath } from "./software-factory-company-auto";
import type { PreparedFactoryCandidate } from "./software-factory-github-publisher";
import type { FactoryEvidence } from "./software-factory";
import { officeUiSimulationEvidence, OFFICE_UI_JOURNEYS } from "./software-factory-office-ui-evidence";
import { RECOVERY_HARNESS_FILES as OFFICE_UI_HARNESS_FILES } from "./software-factory-build-recovery";

/** Docker-lane runner and its own oracle copy, attested together. */
const DOCKER_UI_SCRIPTS = ["script/software-factory-office-ui-docker.mjs", "script/software-factory-office-ui-docker-oracle.mjs"] as const;
const dockerScriptsSha256 = async (root: string) => createHash("sha256").update(JSON.stringify(await Promise.all(DOCKER_UI_SCRIPTS.map(async file =>
  [file, createHash("sha256").update(await readFile(path.join(root, file))).digest("hex")])))).digest("hex");

export const FACTORY_ASISTENTE_NODE_IMAGE = "node@sha256:c0a93797ee78814ae6d32fcca2561fdbbe423149c3f5389aad32d86e9fd85bd4";
export const FACTORY_ASISTENTE_BROWSER_IMAGE = "mcr.microsoft.com/playwright@sha256:5b8f294aff9041b7191c34a4bab3ac270157a28774d4b0660e9743297b697e48";
export const FACTORY_ASISTENTE_DOCKER_FIXED_TEST_PATHS = [
  "tests/software-factory-simulator.test.ts",
  "tests/software-factory-panel.test.mjs",
  "tests/marketing-learning-ui.mjs",
] as const;

const DOCKER_BUILD_ROOT_FILES = new Set([
  "package.json", "package-lock.json", "tsconfig.json", "vite.config.ts",
  "postcss.config.js", "vite-plugin-meta-images.ts", "client/index.html",
]);
const DOCKER_BUILD_SCRIPT_FILES = new Set([
  "script/build.ts", "script/build-provenance.ts", "script/compact-local-news-state.ts",
  "script/office-worker.ts", "script/software-factory-worker.ts", ...DOCKER_UI_SCRIPTS,
  ...OFFICE_UI_HARNESS_FILES,
]);
const DOCKER_CODE_EXTENSIONS = /\.(?:[cm]?[jt]sx?|css|scss|sass|less|html|sql)$/i;
const DOCKER_CLIENT_ASSET_EXTENSIONS = /\.(?:svg|png|jpe?g|webp|gif|ico|woff2?|ttf|otf)$/i;
const DOCKER_TEST_SUPPORT_EXTENSIONS = /\.(?:[cm]?[jt]sx?|json|ya?ml|txt|html|css|svg)$/i;

export function isFactoryAsistenteDockerSourcePath(file: string, testPaths: readonly string[] = []) {
  if (/^script\/[a-zA-Z0-9_./-]+\.(?:[cm]?[jt]s|json)$/.test(file) && !file.includes('..') && !file.includes('/.')) return true;
  if (DOCKER_BUILD_ROOT_FILES.has(file) || DOCKER_BUILD_SCRIPT_FILES.has(file) ||
      FACTORY_ASISTENTE_DOCKER_FIXED_TEST_PATHS.includes(file as typeof FACTORY_ASISTENTE_DOCKER_FIXED_TEST_PATHS[number]) ||
      testPaths.includes(file)) return true;
  if (/^(?:client\/src|server|shared)\//.test(file) && DOCKER_CODE_EXTENSIONS.test(file)) return true;
  if (file.startsWith("client/src/") && DOCKER_CLIENT_ASSET_EXTENSIONS.test(file)) return true;
  if (/^tests\/(?:helpers|fixtures)\//.test(file) && DOCKER_TEST_SUPPORT_EXTENSIONS.test(file)) return true;
  return false;
}

function dockerBuildSourceFilter(testPaths: readonly string[] = []) {
  return (file: string) => isFactoryAsistenteDockerSourcePath(file, testPaths);
}

function dockerBaseFingerprintPaths(testPaths: readonly string[]) {
  const protectedTestPath = /(?:^|\/)(?:\.env(?:\..*)?|\.git|\.aws|\.ssh|credentials|secrets|node_modules|id_rsa|id_ed25519)(?:\/|$)|\.(?:pem|key|p12|pfx)$/i;
  if (testPaths.length > 6 || new Set(testPaths).size !== testPaths.length ||
      testPaths.some(file => !isFactoryTestPath(file) || protectedTestPath.test(file))) {
    throw Error("FACTORY_DOCKER_BASE_FINGERPRINT_INPUT_INVALID");
  }
  return [...new Set(["package.json", "package-lock.json", ...FACTORY_ASISTENTE_DOCKER_FIXED_TEST_PATHS, ...testPaths])].sort();
}

async function fingerprintSourcePaths(rootPath: string, sourcePaths: readonly string[]) {
  const rootInfo = await lstat(rootPath);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw Error("FACTORY_DOCKER_FINGERPRINT_ROOT_INVALID");
  const root = path.resolve(rootPath);
  const rows: Array<[string, string]> = [];
  for (const file of [...sourcePaths].sort()) {
    if (!file || file.startsWith("/") || file.split("/").some(part => !part || part === "." || part === ".." || /[\\:\x00-\x1f]/.test(part))) {
      throw Error("FACTORY_DOCKER_FINGERPRINT_PATH_INVALID");
    }
    const parts = file.split("/");
    let parent = root;
    for (const part of parts.slice(0, -1)) {
      parent = path.join(parent, part);
      const parentInfo = await lstat(parent);
      if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink()) throw Error("FACTORY_DOCKER_FINGERPRINT_FILE_INVALID");
    }
    const target = path.resolve(root, ...parts);
    if (!target.startsWith(root + path.sep)) throw Error("FACTORY_DOCKER_FINGERPRINT_PATH_INVALID");
    const info = await lstat(target);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 4 * 1024 * 1024) throw Error("FACTORY_DOCKER_FINGERPRINT_FILE_INVALID");
    rows.push([file, createHash("sha256").update(await readFile(target)).digest("hex")]);
  }
  return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

export type FactoryAsistenteDockerRunner = ((command: IsolatedCommand) => Promise<FactoryIsolatedRunEvidence>) & {
  preflight(signal?: AbortSignal): Promise<void>;
};

const sha = /^[a-f0-9]{40}$/;
const digest = /^[a-f0-9]{64}$/;
const DOCKER_ATTESTATION_PREFIX = "factory-asistente-docker-v1:";
const DOCKER_ATTESTATION_KINDS = ["selected-tests", "typecheck", "build", "browser-regressions", "browser-learning-ui", "office-ui-simulation"] as const;
type PreparedIdentity = Pick<PreparedFactoryCandidate, "repository" | "baseSha" | "headSha" | "patchSha256" | "treeSha" | "branch" | "changedFiles">;
function validPreparedIdentity(candidate: PreparedIdentity) {
  return candidate.repository === FACTORY_ASISTENTE_REPOSITORY && sha.test(candidate.baseSha) &&
    sha.test(candidate.headSha) && candidate.baseSha !== candidate.headSha &&
    digest.test(candidate.patchSha256) && sha.test(candidate.treeSha) &&
    candidate.branch === `factory/${candidate.baseSha}-${candidate.patchSha256}` &&
    Array.isArray(candidate.changedFiles) && candidate.changedFiles.length > 0 &&
    new Set(candidate.changedFiles).size === candidate.changedFiles.length &&
    candidate.changedFiles.every(file => typeof file === "string" && file.length > 0);
}

export const createAsistenteDockerAttestation = (kind: string, candidate: PreparedFactoryCandidate, run: FactoryIsolatedRunEvidence) => {
  if (!validPreparedIdentity(candidate) || !run || run.exitCode !== 0 || !digest.test(run.commandSha256) || !digest.test(run.outputSha256) ||
      !/^[a-zA-Z0-9./:_-]+@sha256:[a-f0-9]{64}$/.test(run.image)) throw Error("FACTORY_DOCKER_ATTESTATION_INVALID");
  if (!(DOCKER_ATTESTATION_KINDS as readonly string[]).includes(kind)) throw Error("FACTORY_DOCKER_ATTESTATION_INVALID");
  const preparedCandidate = { ...candidate, changedFiles: [...candidate.changedFiles] };
  const payload = { version: 1, kind, repository: candidate.repository, baseSha: candidate.baseSha,
    headSha: candidate.headSha, preparedCandidate, image: run.image, commandSha256: run.commandSha256,
    outputSha256: run.outputSha256, exitCode: run.exitCode };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const fingerprint = createHash("sha256").update(JSON.stringify([
    kind, candidate.repository, candidate.baseSha, candidate.headSha, preparedCandidate,
    run.image, run.commandSha256, run.outputSha256, run.exitCode,
  ])).digest("hex");
  return `${DOCKER_ATTESTATION_PREFIX}${encoded}:${fingerprint}`;
};

export function verifyAsistenteDockerArtifact(value: string, expected: {
  kind: typeof DOCKER_ATTESTATION_KINDS[number]; repository: string; baseSha: string; headSha: string;
  candidate?: PreparedIdentity;
}) {
  const match = new RegExp(`^${DOCKER_ATTESTATION_PREFIX}([A-Za-z0-9_-]+):([a-f0-9]{64})$`).exec(value);
  if (!match) throw Error("FACTORY_DOCKER_ATTESTATION_INVALID");
  let payload: any;
  try {
    const bytes = Buffer.from(match[1], "base64url");
    if (bytes.toString("base64url") !== match[1]) throw Error();
    payload = JSON.parse(bytes.toString("utf8"));
  } catch { throw Error("FACTORY_DOCKER_ATTESTATION_INVALID"); }
  if (!payload || Object.keys(payload).sort().join(",") !== "baseSha,commandSha256,exitCode,headSha,image,kind,outputSha256,preparedCandidate,repository,version" ||
      payload.version !== 1 || payload.kind !== expected.kind || payload.repository !== expected.repository ||
      payload.baseSha !== expected.baseSha || payload.headSha !== expected.headSha || payload.exitCode !== 0 ||
      !digest.test(payload.commandSha256) || !digest.test(payload.outputSha256) ||
      !/^[a-zA-Z0-9./:_-]+@sha256:[a-f0-9]{64}$/.test(payload.image) ||
      !validPreparedIdentity(payload.preparedCandidate) ||
      (expected.candidate && JSON.stringify(payload.preparedCandidate) !== JSON.stringify(expected.candidate))) {
    throw Error("FACTORY_DOCKER_ATTESTATION_IDENTITY");
  }
  const fingerprint = createHash("sha256").update(JSON.stringify([
    payload.kind, payload.repository, payload.baseSha, payload.headSha, payload.preparedCandidate, payload.image,
    payload.commandSha256, payload.outputSha256, payload.exitCode,
  ])).digest("hex");
  if (fingerprint !== match[2]) throw Error("FACTORY_DOCKER_ATTESTATION_INVALID");
  return payload as { version: 1; kind: typeof DOCKER_ATTESTATION_KINDS[number]; repository: string;
    baseSha: string; headSha: string; preparedCandidate: PreparedIdentity; image: string;
    commandSha256: string; outputSha256: string; exitCode: 0 };
}

/** Reconstructs the original prepared candidate only from complete, matching
 * Docker attestations already stored in the tests evidence artifactIds. */
export function readAsistenteDockerCandidateIdentity(artifactIds: readonly string[], expected: {
  repository: string; baseSha: string; headSha: string; changedFiles: readonly string[];
}): PreparedIdentity {
  const kinds = ["selected-tests", "typecheck", "build", "browser-regressions", "browser-learning-ui"] as const;
  const matches = kinds.map(kind => {
    const rows = artifactIds.map(id => {
      try { return verifyAsistenteDockerArtifact(id, { kind, ...expected }); }
      catch { return undefined; }
    }).filter((row): row is NonNullable<typeof row> => !!row);
    if (rows.length !== 1) throw Error("FACTORY_DOCKER_CANDIDATE_EVIDENCE_INVALID");
    return rows[0]!;
  });
  const identity = matches[0]!.preparedCandidate;
  if (!validPreparedIdentity(identity) ||
      JSON.stringify(identity.changedFiles) !== JSON.stringify([...expected.changedFiles]) ||
      matches.some(row => JSON.stringify(row.preparedCandidate) !== JSON.stringify(identity))) {
    throw Error("FACTORY_DOCKER_CANDIDATE_EVIDENCE_INVALID");
  }
  return identity;
}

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
  const verifiedSourceFiles = async (root: string, expectedHarnessSha256: string, expectedDockerScriptSha256: string) => {
    const files = await Promise.all(OFFICE_UI_HARNESS_FILES.map(async file => [file, createHash("sha256").update(await readFile(path.join(root, file))).digest("hex")]));
    const harnessSha256 = createHash("sha256").update(JSON.stringify(files)).digest("hex");
    const dockerScriptSha256 = await dockerScriptsSha256(root);
    if (harnessSha256 !== expectedHarnessSha256 || dockerScriptSha256 !== expectedDockerScriptSha256) {
      throw Error("FACTORY_DOCKER_UI_HARNESS_MISMATCH");
    }
    return harnessSha256;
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
  const verifyBaseFingerprint = async (input: {
    client: Pick<FactoryPilotGitHubClient, "git">;
    baseSha: string;
    testPaths: readonly string[];
    signal: AbortSignal;
  }) => {
    if (!sha.test(input.baseSha)) throw Error("FACTORY_DOCKER_BASE_FINGERPRINT_INPUT_INVALID");
    const sourcePaths = dockerBaseFingerprintPaths(input.testPaths);
    const localFingerprint = await fingerprintSourcePaths(process.cwd(), sourcePaths);
    const workspace = await mkdtemp(path.join(os.tmpdir(), "factory-asistente-base-fingerprint-"));
    try {
      input.signal.throwIfAborted();
      const exporter = createGitHubFactorySourceExporter({
        repositories: [FACTORY_ASISTENTE_REPOSITORY],
        client: { rest: { git: {
          getCommit: input.client.git.getCommit,
          getTree: input.client.git.getTree,
          getBlob: input.client.git.getBlob,
        } } },
        sourcePaths,
        signal: input.signal,
      });
      await exporter(FACTORY_ASISTENTE_REPOSITORY, input.baseSha, workspace);
      input.signal.throwIfAborted();
      const baseFingerprint = await fingerprintSourcePaths(workspace, sourcePaths);
      if (baseFingerprint !== localFingerprint) throw Error("FACTORY_DOCKER_BASE_FINGERPRINT_MISMATCH");
      return { fingerprintSha256: baseFingerprint };
    } catch (error) {
      if (input.signal.aborted || (error instanceof Error && error.message === "FACTORY_DOCKER_BASE_FINGERPRINT_MISMATCH")) throw error;
      if (error instanceof Error && error.message === "FACTORY_GITHUB_SOURCE_MISSING") {
        throw Error("FACTORY_DOCKER_BASE_FINGERPRINT_MISMATCH");
      }
      throw Error("FACTORY_DOCKER_BASE_FINGERPRINT_UNVERIFIED");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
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
        sourcePathFilter: dockerBuildSourceFilter(input.testPaths),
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
        if (result.commandSha256 !== createHash("sha256").update(JSON.stringify(argv)).digest("hex")) {
          throw Error("FACTORY_DOCKER_COMMAND_ATTESTATION_INVALID");
        }
        return createAsistenteDockerAttestation(kind, candidate, result);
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

  const simulateCandidate = async (input: {
    client: Pick<FactoryPilotGitHubClient, "git">;
    candidate: PreparedFactoryCandidate;
    tests: FactoryEvidence;
    projectId: string;
    workflowSha256?: string;
    harnessSha256?: string;
    signal: AbortSignal;
    now: () => Date;
  }): Promise<FactoryEvidence> => {
    const { candidate, tests, signal } = input;
    if (candidate.repository !== FACTORY_ASISTENTE_REPOSITORY || !sha.test(candidate.baseSha) ||
        !sha.test(candidate.headSha) || candidate.baseSha === candidate.headSha ||
        input.projectId !== "asistente" || tests.projectId !== input.projectId || tests.kind !== "tests" ||
        tests.passed !== true || tests.warnings.length || tests.baseSha !== candidate.baseSha ||
        tests.headSha !== candidate.headSha || tests.actorId !== "factory-asistente-docker" ||
        !Array.isArray(tests.artifactIds)) {
      throw Error("FACTORY_DOCKER_SIMULATION_EVIDENCE_REQUIRED");
    }
    const requiredKinds = ["selected-tests", "typecheck", "build", "browser-regressions", "browser-learning-ui"] as const;
    const dockerArtifactIds = tests.artifactIds.filter(id => id.startsWith(DOCKER_ATTESTATION_PREFIX));
    const checkedArtifacts = dockerArtifactIds.map(id => {
      const candidates = requiredKinds.map(kind => {
        try { return verifyAsistenteDockerArtifact(id, { kind, repository: candidate.repository, baseSha: candidate.baseSha, headSha: candidate.headSha, candidate }); }
        catch { return undefined; }
      }).filter(Boolean);
      if (candidates.length !== 1) throw Error("FACTORY_DOCKER_SIMULATION_EVIDENCE_REQUIRED");
      return candidates[0]!;
    });
    if (new Set(checkedArtifacts.map(item => item.kind)).size !== requiredKinds.length ||
        requiredKinds.some(kind => checkedArtifacts.filter(item => item.kind === kind).length !== 1)) {
      throw Error("FACTORY_DOCKER_SIMULATION_EVIDENCE_REQUIRED");
    }
    const localDeps = await dependencyFingerprint();
    const localHarnessFiles = await Promise.all(OFFICE_UI_HARNESS_FILES.map(async file =>
      [file, createHash("sha256").update(await readFile(path.resolve(file))).digest("hex")]));
    const localHarnessSha256 = createHash("sha256").update(JSON.stringify(localHarnessFiles)).digest("hex");
    const dockerScriptSha256 = await dockerScriptsSha256(process.cwd());
    const harnessSha256 = input.harnessSha256 ?? localHarnessSha256;
    const workflowSha256 = input.workflowSha256 ?? createHash("sha256").update(JSON.stringify([
      "factory-asistente-docker-oracle-v1", FACTORY_ASISTENTE_NODE_IMAGE, FACTORY_ASISTENTE_BROWSER_IMAGE, dockerScriptSha256,
    ])).digest("hex");
    if (localHarnessSha256 !== harnessSha256 || !digest.test(workflowSha256)) {
      throw Error("FACTORY_DOCKER_UI_HARNESS_MISMATCH");
    }
    const root = await mkdtemp(path.join(os.tmpdir(), "factory-asistente-ui-"));
    const workspace = path.join(root, "workspace"), evidenceDirectory = path.join(root, "evidence");
    const baseRoot = path.join(workspace, "__factory_baseline");
    await mkdir(workspace, { recursive: true, mode: 0o700 });
    await mkdir(evidenceDirectory, { recursive: true, mode: 0o700 });
    try {
      const commit = (await input.client.git.getCommit({
        owner: FACTORY_ASISTENTE_REPOSITORY.split("/")[0],
        repo: FACTORY_ASISTENTE_REPOSITORY.split("/")[1],
        commit_sha: candidate.headSha,
      })).data;
      if (commit.sha !== candidate.headSha || commit.tree?.sha !== candidate.treeSha ||
          !Array.isArray(commit.parents) || commit.parents.length !== 1 || commit.parents[0]?.sha !== candidate.baseSha ||
          commit.message !== `Factory candidate ${candidate.patchSha256}`) {
        throw Error("FACTORY_DOCKER_CANDIDATE_IDENTITY_UNVERIFIED");
      }
      const exporter = createGitHubFactorySourceExporter({
        repositories: [FACTORY_ASISTENTE_REPOSITORY],
        client: { rest: { git: {
          getCommit: input.client.git.getCommit,
          getTree: input.client.git.getTree,
          getBlob: input.client.git.getBlob,
        } } },
        signal,
        sourcePathFilter: dockerBuildSourceFilter(candidate.changedFiles.filter(isFactoryTestPath)),
        maxFiles: 10000,
        maxFileBytes: 4 * 1024 * 1024,
        maxTotalBytes: 64 * 1024 * 1024,
      });
      const head = await exporter(candidate.repository, candidate.headSha, workspace);
      if (head.sha !== candidate.headSha) throw Error("FACTORY_DOCKER_SOURCE_IDENTITY");
      await mkdir(baseRoot, { recursive: false, mode: 0o700 });
      const base = await exporter(candidate.repository, candidate.baseSha, baseRoot);
      if (base.sha !== candidate.baseSha) throw Error("FACTORY_DOCKER_SOURCE_IDENTITY");
      for (const sourceRoot of [baseRoot, workspace]) {
        const [packageJson, packageLock] = await Promise.all([
          readFile(path.join(sourceRoot, "package.json")), readFile(path.join(sourceRoot, "package-lock.json")),
        ]);
        if (createHash("sha256").update(packageJson).digest("hex") !== localDeps.packageSha256 ||
            createHash("sha256").update(packageLock).digest("hex") !== localDeps.lockSha256) {
          throw Error("FACTORY_DOCKER_DEPENDENCY_LOCK_MISMATCH");
        }
        await verifiedSourceFiles(sourceRoot, harnessSha256, dockerScriptSha256);
      }
      signal.throwIfAborted();
      await options.browserRunner.preflight(signal);
      const argv = ["node", "script/software-factory-office-ui-docker.mjs",
        "__factory_baseline", ".", candidate.baseSha, candidate.headSha, workflowSha256,
        harnessSha256, `factory-asistente-docker:${candidate.headSha}`, "1", FACTORY_ASISTENTE_BROWSER_IMAGE];
      const run = await options.browserRunner({ workspace, argv, readOnlySource: true, signal, artifactDirectory: evidenceDirectory });
      signal.throwIfAborted();
      if (run.image !== FACTORY_ASISTENTE_BROWSER_IMAGE ||
          run.commandSha256 !== createHash("sha256").update(JSON.stringify(argv)).digest("hex")) {
        throw Error("FACTORY_DOCKER_COMMAND_ATTESTATION_INVALID");
      }
      const reportBytes = await readFile(path.join(evidenceDirectory, "evidence.json"));
      const screenshots = new Map<string, Uint8Array>();
      for (const role of ["baseline", "candidate"] as const) {
        for (const viewport of ["desktop", "mobile"] as const) {
          for (const journey of OFFICE_UI_JOURNEYS) {
            const name = `screenshots/${role}-${viewport}-${journey}.png`;
            screenshots.set(name, await readFile(path.join(evidenceDirectory, name)));
          }
        }
      }
      const evidence = officeUiSimulationEvidence(reportBytes, screenshots, {
        projectId: input.projectId, baseSha: candidate.baseSha, headSha: candidate.headSha,
        runId: `factory-asistente-docker:${candidate.headSha}`, runAttempt: "1",
        workflowSha256, harnessSha256,
        source: "docker", dockerImage: FACTORY_ASISTENTE_BROWSER_IMAGE, now: input.now(),
      });
      evidence.artifactIds.push(createAsistenteDockerAttestation("office-ui-simulation", candidate, run));
      return evidence;
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  };

  return { preflight, verifyBaseFingerprint, verifyCandidate, simulateCandidate };
}

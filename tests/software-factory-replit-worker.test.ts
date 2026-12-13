import test from "node:test";
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import {
  createReplitFactoryWorkerRuntime,
  isReplitFactoryWorkerOptedIn,
  prepareReplitFactoryEnvironment,
} from "../server/software-factory-replit-worker";
import { createSoftwareFactoryWorker, type FactoryAdapter, type FactoryWorkerOptions } from "../server/software-factory-worker";
import type { FactoryJob, FactoryJobInput } from "../server/software-factory-store";

function enabledEnv(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "production",
    SOFTWARE_FACTORY_REPLIT_WORKER_ENABLED: "true",
    SOFTWARE_FACTORY_ENABLED: "true",
    AGENT_COUNCIL_STORAGE: "postgres",
    SOFTWARE_FACTORY_STORAGE_BACKEND: "postgres",
    OPENAI_SHARED_CREDITS_REQUIRED: "true",
    SOFTWARE_FACTORY_OPENAI_API_KEY: "test-openai-key",
    SOFTWARE_FACTORY_GITHUB_TOKEN: "test-github-token",
    SOFTWARE_FACTORY_OPERATOR_CONFIG: "/tmp/operator.json",
    OPENAI_SHARED_CREDIT_CONFIG: "/tmp/shared-credit.json",
    SOFTWARE_FACTORY_OWNER_ID: "owner",
    DEFAULT_USER_ID: "owner",
  };
}

class MockLeaseStore {
  job?: FactoryJob;
  claimAttempts = 0;
  completeCalls = 0;
  heartbeatCalls = 0;
  private fingerprint?: string;
  private claimWaiters = new Map<number, () => void>();

  async enqueue(owner: string, input: FactoryJobInput): Promise<FactoryJob> {
    const normalized = { ...input, payload: input.payload ?? {}, recoveryCents: input.recoveryCents ?? 0 };
    const fingerprint = JSON.stringify(normalized);
    if (this.job) {
      if (this.job.key !== input.key) throw Error("MOCK_QUEUE_ALREADY_HAS_JOB");
      if (this.fingerprint !== fingerprint) throw Error("FACTORY_IDEMPOTENCY_CONFLICT");
      return { ...this.job };
    }
    this.fingerprint = fingerprint;
    this.job = {
      ...normalized,
      id: "mock-job-1",
      ownerKey: owner,
      month: "2026-12",
      status: "pending",
      createdAt: new Date().toISOString(),
    };
    return { ...this.job };
  }

  async status() {
    return { configured: true, paused: false, limitCents: 10_000, fixedCents: 0, spentCents: 0, reservedCents: 10 };
  }

  async expire(): Promise<number> {
    if (this.job?.status === "running" && Date.parse(this.job.leaseExpiresAt ?? "") <= Date.now()) {
      this.job.status = "unknown";
      return 1;
    }
    return 0;
  }

  async idleState() {
    if (this.job?.status === "unknown") return { kind: "unknown" as const };
    if (this.job?.status === "running") return { kind: "running" as const, leaseExpiresAt: this.job.leaseExpiresAt! };
    return { kind: "idle" as const };
  }

  async heartbeat(): Promise<void> {
    this.heartbeatCalls += 1;
  }

  async claim(workerId: string): Promise<FactoryJob | undefined> {
    this.claimAttempts += 1;
    this.claimWaiters.get(this.claimAttempts)?.();
    if (!this.job || this.job.status !== "pending") return undefined;
    this.job = {
      ...this.job,
      status: "running",
      workerId,
      fence: `fence-${this.claimAttempts}`,
      leaseExpiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    };
    return { ...this.job };
  }

  async complete(job: FactoryJob, outcome: { status: string; costCents: number }): Promise<boolean> {
    if (!this.job || this.job.id !== job.id || this.job.fence !== job.fence || this.job.status !== "running") return false;
    this.completeCalls += 1;
    this.job = { ...this.job, status: outcome.status, result: outcome };
    return true;
  }

  waitForClaimAttempt(count: number): Promise<void> {
    if (this.claimAttempts >= count) return Promise.resolve();
    return new Promise(resolve => this.claimWaiters.set(count, resolve));
  }
}

function workerOptions(store: unknown, build: FactoryAdapter["execute"]): FactoryWorkerOptions {
  const completed = async () => ({ status: "completed" as const, costCents: 0 });
  return {
    store: store as FactoryWorkerOptions["store"],
    releaseMode: "review-only",
    discoveryMode: "company-orders-only",
    scheduleOwner: "owner",
    scheduleCompanyOrders: async () => {},
    discoveryReservationCents: 10,
    adapters: {
      discover: { execute: completed },
      build: { execute: build },
      simulate: { execute: completed },
      review: { execute: completed },
    },
  };
}

function prepareEnvironment() {
  return async (env: NodeJS.ProcessEnv) => ({
    env: {
      ...env,
      OPENAI_API_KEY: env.OPENAI_API_KEY?.trim() || env.SOFTWARE_FACTORY_OPENAI_API_KEY?.trim() || "",
      FACTORY_ANTHROPIC_FALLBACK_ENABLED: "false",
    },
    cleanup: async () => {},
  });
}

test("Replit worker is disabled unless production and explicit opt-in are both set", async () => {
  assert.equal(isReplitFactoryWorkerOptedIn({ NODE_ENV: "development", SOFTWARE_FACTORY_REPLIT_WORKER_ENABLED: "true" }), false);
  assert.equal(isReplitFactoryWorkerOptedIn({ NODE_ENV: "production", SOFTWARE_FACTORY_REPLIT_WORKER_ENABLED: "false" }), false);
  assert.equal(isReplitFactoryWorkerOptedIn(enabledEnv()), true);

  let prepared = 0;
  const runtime = createReplitFactoryWorkerRuntime({
    prepareEnvironment: async env => {
      prepared += 1;
      return { env, cleanup: async () => {} };
    },
  });
  const result = await runtime.start({ NODE_ENV: "development", SOFTWARE_FACTORY_REPLIT_WORKER_ENABLED: "true" });
  assert.equal(result.enabled, false);
  assert.equal(prepared, 0);
});

test("worker startup fails closed when GitHub authentication is missing", async () => {
  const env = enabledEnv();
  delete env.SOFTWARE_FACTORY_GITHUB_TOKEN;
  let prepared = 0;
  const runtime = createReplitFactoryWorkerRuntime({
    prepareEnvironment: async value => {
      prepared += 1;
      return { env: value, cleanup: async () => {} };
    },
  });
  await assert.rejects(runtime.start(env), /FACTORY_GITHUB_AUTH_REQUIRED/);
  assert.equal(prepared, 0);
});

test("JSON operator and credit settings stay in private temp files and map the OpenAI key", async () => {
  const digest = "a".repeat(64);
  const env = enabledEnv();
  delete env.SOFTWARE_FACTORY_OPERATOR_CONFIG;
  delete env.OPENAI_SHARED_CREDIT_CONFIG;
  delete env.SOFTWARE_FACTORY_OWNER_ID;
  delete env.DEFAULT_USER_ID;
  delete env.OPENAI_API_KEY;
  env.SOFTWARE_FACTORY_OPERATOR_CONFIG_JSON = JSON.stringify({
    owner: "json-owner",
    projectId: "asistente",
    baseBranch: "main",
    checks: {
      trigger: "push",
      workflowId: 1,
      workflowPath: ".github/workflows/factory-candidate-checks.yml",
      workflowSha256: digest,
      jobName: "isolated-checks",
      testStep: "tests",
      buildStep: "build",
      browserStep: "browser",
    },
    archiveHosts: ["a.blob.core.windows.net"],
    reservations: { discover: 1, build: 1, simulate: 1, review: 1 },
    maxOutputTokens: 16,
    maxInputTokens: 1,
    orders: [],
    ui: { workflowSha256: digest, harnessSha256: digest, workflowId: 1 },
  });
  env.OPENAI_SHARED_CREDIT_CONFIG_JSON = JSON.stringify({
    grant: {
      id: "fixture-grant",
      accountScope: "fixture-scope",
      availableMicroUsd: 1,
      observedAt: "2026-12-13T00:00:00.000Z",
      expiresAt: "2026-12-14T00:00:00.000Z",
      verificationEvidenceId: "fixture-evidence",
    },
    pricing: {
      model: "fixture-model",
      inputNanoUsdPerToken: 1,
      outputNanoUsdPerToken: 1,
      validUntil: "2026-12-14T00:00:00.000Z",
    },
  });

  const prepared = await prepareReplitFactoryEnvironment(env);
  const operatorPath = prepared.env.SOFTWARE_FACTORY_OPERATOR_CONFIG!;
  const creditPath = prepared.env.OPENAI_SHARED_CREDIT_CONFIG!;
  try {
    assert.equal(prepared.env.SOFTWARE_FACTORY_OWNER_ID, "json-owner");
    assert.equal(prepared.env.DEFAULT_USER_ID, "json-owner");
    assert.equal(prepared.env.OPENAI_API_KEY, "test-openai-key");
    assert.equal(prepared.env.FACTORY_ANTHROPIC_FALLBACK_ENABLED, "false");
    assert.ok(path.isAbsolute(operatorPath));
    assert.ok(path.isAbsolute(creditPath));
    assert.equal((await stat(operatorPath)).mode & 0o777, 0o600);
    assert.equal((await stat(creditPath)).mode & 0o777, 0o600);
  } finally {
    await prepared.cleanup();
  }
  await assert.rejects(readFile(operatorPath), { code: "ENOENT" });
  await assert.rejects(readFile(creditPath), { code: "ENOENT" });
});

test("concurrent starts share one worker and stop allows a clean restart", async () => {
  const store = new MockLeaseStore();
  let optionsCalls = 0;
  let loopCalls = 0;
  let cleanupCalls = 0;
  let receivedEnv: NodeJS.ProcessEnv | undefined;
  let idlePollMs = 0;
  const runtime = createReplitFactoryWorkerRuntime({
    store: store as unknown as NonNullable<FactoryWorkerOptions["store"]>,
    prepareEnvironment: async env => ({
      env: {
        ...env,
        OPENAI_API_KEY: env.OPENAI_API_KEY?.trim() || env.SOFTWARE_FACTORY_OPENAI_API_KEY?.trim() || "",
        FACTORY_ANTHROPIC_FALLBACK_ENABLED: "false",
      },
      cleanup: async () => { cleanupCalls += 1; },
    }),
    createOptions: async ({ store: runtimeStore, env }) => {
      optionsCalls += 1;
      receivedEnv = env;
      return workerOptions(runtimeStore, async () => ({ status: "completed", costCents: 0 }));
    },
    runLoop: async (_worker, options) => {
      loopCalls += 1;
      idlePollMs = options.idlePollMs ?? 0;
      await new Promise<void>(resolve => {
        if (options.signal.aborted) resolve();
        else options.signal.addEventListener("abort", () => resolve(), { once: true });
      });
    },
  });

  const [first, concurrent] = await Promise.all([runtime.start(enabledEnv()), runtime.start(enabledEnv())]);
  assert.strictEqual(first, concurrent);
  assert.equal(optionsCalls, 1);
  assert.equal(loopCalls, 1);
  assert.equal(idlePollMs, 60_000);
  assert.equal(receivedEnv?.OPENAI_API_KEY, "test-openai-key");
  assert.equal(receivedEnv?.FACTORY_ANTHROPIC_FALLBACK_ENABLED, "false");

  await runtime.stop();
  assert.equal(cleanupCalls, 1);
  const restarted = await runtime.start(enabledEnv());
  assert.notStrictEqual(restarted, first);
  assert.equal(optionsCalls, 2);
  await runtime.stop();
  assert.equal(cleanupCalls, 2);
});

test("mocked durable key and lease prevent duplicate claims and replay after restart", async () => {
  const store = new MockLeaseStore();
  const input: FactoryJobInput = {
    key: "order-1",
    projectId: "asistente",
    kind: "build",
    reservedCents: 10,
    payload: { orderId: "order-1" },
  };
  const first = await store.enqueue("owner", input);
  const repeated = await store.enqueue("owner", input);
  assert.equal(first.id, repeated.id);
  assert.equal(store.job?.id, first.id);
  await assert.rejects(store.enqueue("owner", { ...input, reservedCents: 11 }), /FACTORY_IDEMPOTENCY_CONFLICT/);

  let executions = 0;
  const executeOnce: FactoryAdapter["execute"] = async () => {
    executions += 1;
    return { status: "completed", costCents: 1 };
  };

  const options = workerOptions(store, executeOnce);
  const one = createSoftwareFactoryWorker(options);
  const two = createSoftwareFactoryWorker(options);
  const claimResults = await Promise.all([one.tick(), two.tick()]);
  assert.equal(executions, 1);
  assert.equal(store.claimAttempts, 2);
  assert.equal(claimResults.filter(result => result.kind === "progressed").length, 1);
  one.stop();
  two.stop();

  const restartStore = new MockLeaseStore();
  await restartStore.enqueue("owner", input);
  let adapterStarted!: () => void;
  const started = new Promise<void>(resolve => { adapterStarted = resolve; });
  let restartExecutions = 0;
  const interruptibleBuild: FactoryAdapter["execute"] = async (_job, { signal }) => {
    restartExecutions += 1;
    adapterStarted();
    await new Promise<void>(resolve => {
      if (signal.aborted) resolve();
      else signal.addEventListener("abort", () => resolve(), { once: true });
    });
    return { status: "unknown", costCents: 0, reason: "FACTORY_TEST_STOPPED" };
  };
  const runtime = createReplitFactoryWorkerRuntime({
    store: restartStore as unknown as NonNullable<FactoryWorkerOptions["store"]>,
    prepareEnvironment: prepareEnvironment(),
    createOptions: async ({ store: runtimeStore }) => workerOptions(runtimeStore, interruptibleBuild),
  });

  await runtime.start(enabledEnv());
  await started;
  await runtime.stop();
  assert.equal(restartStore.job?.status, "running");

  const secondClaim = restartStore.waitForClaimAttempt(2);
  await runtime.start(enabledEnv());
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      secondClaim,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(Error("SECOND_CLAIM_TIMEOUT")), 2_000);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
  await runtime.stop();
  assert.equal(restartExecutions, 1);
  assert.equal(restartStore.job?.status, "running");
  assert.equal(restartStore.completeCalls, 0);
});

import { access, constants } from "node:fs/promises";
import path from "node:path";
import type { CompanyOrder } from "../shared/agent-company";
import type { FactoryProject } from "./software-factory";
import { ASISTENTE_REPOSITORY, classifyCompanyOrderAdmission, companyOrderJob } from "./software-factory-company";
import { configuredOperatorConfig } from "./software-factory-asistente-operator";
import type { softwareFactoryStore } from "./software-factory-store";

export type ReplitFactoryDemand = { kind: "work" } | { kind: "none"; code: string };

/** The Docker lane can only verify a candidate through the paired relay or a local Docker CLI. */
export async function replitRunnerConfigured(env: NodeJS.ProcessEnv): Promise<boolean> {
  if (env.SOFTWARE_FACTORY_DOCKER_ORIGIN?.trim() && env.SOFTWARE_FACTORY_DOCKER_PAIRING_KEY?.trim()) return true;
  for (const directory of (env.PATH ?? "").split(path.delimiter).filter(path.isAbsolute)) {
    if (await access(path.join(directory, "docker"), constants.X_OK).then(() => true, () => false)) return true;
  }
  return false;
}

/** Database reads only: no lock, write, GitHub or provider call. */
export async function readReplitFactoryDemand(options: {
  env: NodeJS.ProcessEnv;
  store: Pick<typeof softwareFactoryStore, "status" | "replitLane" | "getByKey">;
  readOrders?: (owner: string) => Promise<CompanyOrder[]>;
}): Promise<ReplitFactoryDemand> {
  const { env, store } = options, config = await configuredOperatorConfig(env);
  const state = await store.status(config.owner);
  if (!state.configured || state.paused) return { kind: "none", code: "FACTORY_OPERATOR_FACTORY_PAUSED" };
  const lane = await store.replitLane(config.owner);
  if (lane.claimable) return { kind: "work" };
  if (!lane.primarySilent) return { kind: "none", code: "FACTORY_OPERATOR_GITHUB_LANE_PRIMARY" };
  const readOrders = options.readOrders ?? (async (owner: string) => {
    const row = await (await (await import("./agent-council-store")).getCouncilStore()).readCompanyOrders(owner);
    if (!row) throw Error("FACTORY_OPERATOR_COUNCIL_MISSING");
    if (!Array.isArray(row.orders)) throw Error("FACTORY_OPERATOR_COUNCIL_INVALID");
    return row.orders as CompanyOrder[];
  });
  const auto = { enabled: config.autoAdmit?.enabled === true, since: config.autoAdmit?.since,
    mappedIds: config.orders.map(order => order.id), historicalOrderIds: config.autoAdmit?.historicalOrderIds };
  const project = { id: config.projectId, repo: ASISTENTE_REPOSITORY } as FactoryProject;
  for (const order of await readOrders(config.owner)) {
    if (!["eligible", "explicitly_mapped"].includes(classifyCompanyOrderAdmission(order, auto))) continue;
    // Any earlier admission of this exact revision, by either lane, is already someone's work.
    if (!await store.getByKey(config.owner, companyOrderJob(order, project, 1).key)) return { kind: "work" };
  }
  return { kind: "none", code: "FACTORY_OPERATOR_WAITING_FOR_ORDER" };
}

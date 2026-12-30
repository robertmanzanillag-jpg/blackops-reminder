// The one place that says which KONG branch is published. KONG_RELEASE_BRANCH has no default on purpose:
// three different old names were hard-coded and every repair was built on code that no longer existed.
type Env = Readonly<Record<string, string | undefined>>;
export const KONG_LEGACY_REPAIR_BRANCH = "codex/kong-production-recovery-20261117";

/** The configured release branch, or null when missing or not a valid branch name (callers must stop). */
export function kongReleaseBranch(env: Env = process.env): string | null {
  const value = env.KONG_RELEASE_BRANCH?.trim() || "";
  return /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(value) && !/\.\.|\/\/|\/\.|[/.]$|\.lock(?:\/|$)/.test(value) ? value : null;
}
export const kongRepairLaneV2 = (env: Env = process.env) => env.KONG_REPAIR_LANE_V2 === "true";
/** Null only in lane V2 without a valid release branch. */
export const kongRepairBranchOrNull = (env: Env = process.env) => kongRepairLaneV2(env) ? kongReleaseBranch(env) : KONG_LEGACY_REPAIR_BRANCH;
export function kongRepairBranch(env: Env = process.env): string {
  const branch = kongRepairBranchOrNull(env);
  if (!branch) throw Error("KONG_RELEASE_BRANCH_REQUIRED");
  return branch;
}

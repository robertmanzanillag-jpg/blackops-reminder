/** Owner-approved MONTHLY API ceilings (2026-12-29) for the factory and the office together.
 * Single source for every limit enforced or displayed. They are ceilings, not targets, and
 * apply to one UTC calendar month. Raising any of them needs a new explicit owner approval. */
export const OPENAI_MONTHLY_CAP_USD = 150;
export const ANTHROPIC_MONTHLY_CAP_USD = 100;
/** Global authority: exactly the sum of the two provider ceilings. */
export const API_MONTHLY_LIMIT_USD = OPENAI_MONTHLY_CAP_USD + ANTHROPIC_MONTHLY_CAP_USD;
export const API_MONTHLY_LIMIT_CENTS = API_MONTHLY_LIMIT_USD * 100;
export const API_MONTHLY_LIMIT_MICRO_USD = API_MONTHLY_LIMIT_USD * 1_000_000;
export const API_PROVIDER_CAP_MICRO_USD = Object.freeze({ openai: OPENAI_MONTHLY_CAP_USD * 1_000_000, anthropic: ANTHROPIC_MONTHLY_CAP_USD * 1_000_000 });
/** Kept aside by the owner. DISPLAY ONLY: not part of any limit above and never read by an
 * admission path. Using it requires the owner's new explicit approval and a code change. */
export const API_OWNER_RESERVE_USD = 50;
/** Unchanged bounds: the fixed monthly cost (database CHECK 0..10000 cents) and one job/reservation. */
export const FACTORY_FIXED_COST_MAX_CENTS = 10_000;
export const FACTORY_JOB_MAX_CENTS = 10_000;

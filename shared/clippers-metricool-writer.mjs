// This file is also copied on its own by the pinned local write fence.
// Keep it self-contained. A rollback must restore the guard and its pin together.
// The helpers still describe lane ownership, independent of publishing permission.
export const DEFAULT_CLOUD_OWNED_BRANDS = Object.freeze([6431685, 6431687, 6591612, 6595747]);
export const MAC_WRITE_REFUSED = 'cloud_owned_brand_mac_write_refused';

export function isCloudRuntime(env = process.env) {
  return env.GITHUB_ACTIONS === 'true' || env.CLIPPERS_RUNTIME === 'cloud';
}

export function cloudOwnedBrands(env = process.env) {
  const raw = String(env.CLIPPERS_CLOUD_OWNED_BRANDS ?? '').trim();
  if (!raw) return new Set(DEFAULT_CLOUD_OWNED_BRANDS);
  if (raw.toLowerCase() === 'none') return new Set();
  const ids = raw.split(',').map(v => Number(v.trim())).filter(n => Number.isInteger(n) && n > 0);
  return new Set(ids.length ? ids : DEFAULT_CLOUD_OWNED_BRANDS); // unparsable -> keep the safe default
}

/** The disabled writer must refuse every account, including cloud and legacy overrides. */
export function metricoolWriteRefusal(_brandId, _env) {
  return 'METRICOOL_DISABLED';
}

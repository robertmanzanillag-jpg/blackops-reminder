// Deliberately independent of environment variables, credentials and operator overrides.
// Restoring this integration requires a reviewed code change.
export const METRICOOL_DISABLED = true;

export function assertMetricoolEnabled() {
  if (METRICOOL_DISABLED) throw new Error("METRICOOL_DISABLED");
}

// Check the normalized destination before forwarding a social post to a custom webhook.
export function assertSocialWebhookAllowed(destination) {
  const host = new URL(destination).hostname.toLowerCase().replace(/\.+$/, "");
  if (host === "metricool.com" || host.endsWith(".metricool.com")) assertMetricoolEnabled();
}

// Old provider receipts and cached profiles can contain arbitrary URLs.
// Keep the receipt visible, but allow only absolute links that pass the same policy.
export function canOpenSocialResult(value) {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return false;
    assertSocialWebhookAllowed(url.href);
    return true;
  } catch {
    return false;
  }
}

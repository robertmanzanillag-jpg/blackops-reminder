---
name: GitHub source snapshots
description: Read-only reconstruction of an exact GitHub commit when archive downloads are blocked by the Replit connector.
---

When the GitHub App connector returns 403 for a repository archive, the commit tree and individual Git blobs may still be readable. Reconstruct the snapshot in a temporary directory, verify each Git blob SHA, and use bounded concurrency with backoff for 429 responses. Do not rely on the compare endpoint's `files` array for a complete large sync: it can stop at 300 paths even when the comparison reports many more commits. Compare complete recursive trees for the exact base and target instead.

**Why:** Replit's connector allowed tree/blob reads while rejecting the archive route and rate-limiting bursts; the isolated snapshot was needed without changing the active checkout or permissions. The GitHub compare response also capped a large sync's file list at 300 paths.

**How to apply:** Keep the snapshot outside the active app, omit secret/config files, verify recursive trees are not truncated (query subtrees when needed), hash-compare paths at the exact base and target, then fetch only required blobs with bounded concurrency. Do not reauthorize when permission changes are prohibited, and never treat the temporary copy as a persistent worker.

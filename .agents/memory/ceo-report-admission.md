---
name: CEO report admission boundary
description: Why CEO report jobs require transactional PostgreSQL admission rather than the generic object-store queue.
---

CEO report admission must atomically verify the owner, the approved company order, its current revision, and conflicting prior Factory work while creating the idempotent report job. Keep that admission in PostgreSQL; an object-store implementation that cannot make the same checks in one transaction must fail closed.

**Why:** A report job can close a real company order and trigger paid model work. A best-effort read followed by a generic queue write could admit work against a changed order or duplicate a prior charge.

**How to apply:** Preserve the dedicated PostgreSQL admission path and reject CEO report jobs in generic object-store queues unless a future implementation can prove equivalent atomic owner/order checks.

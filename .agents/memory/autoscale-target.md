---
name: Autoscale target alignment
description: Keep Replit Publishing configuration aligned with the deployment service's current supported target.
---

Use the live deployment metadata as the source of truth for the current Replit deployment target. At the time this decision was recorded, the published service reported `autoscale`, while Replit's official documentation listed `cloudrun` as deprecated and documented `autoscale` as the supported target value.

**Why:** the project configuration can outlive changes to Replit's deployment target vocabulary, and using a deprecated value can make the next publish configuration disagree with the live service.

**How to apply:** before changing `.replit` or Publishing settings, read current deployment metadata, preserve the live service and all current domains, then configure the supported target value. `deployConfig` affects the next publish only; it does not change the live deployment.

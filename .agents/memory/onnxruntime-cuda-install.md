---
name: ONNX Runtime install on Replit
description: Package installation can fail when onnxruntime-node attempts to download an unavailable CUDA binary.
---

If `onnxruntime-node`'s postinstall detects no `nvcc`, assumes CUDA 12, and then fails because its CUDA archive returns 404, a one-run `npm_config_onnxruntime_node_install_cuda=skip` setting allows installation to continue without the CUDA execution provider. The ordinary runtime remains available for CPU use.

**Why:** The Replit environment can trigger CUDA detection even when the project only needs CPU inference, and the missing optional CUDA archive can otherwise block all dependency installation.

**How to apply:** Use this only after the exact CUDA download/404 failure and when GPU execution is not required; do not persist the setting or use it to bypass unrelated package-security blocks.

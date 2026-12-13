---
name: CodeExecution working directory
description: A durable CodeExecution runtime quirk when using local Git through an impure function.
---

In the CodeExecution runtime, `process.cwd` may be a non-function shim, including inside an impure function. A `git` child-process call without an explicit `cwd` ran in the workspace and returned the expected repository state.

**Why:** Calling `process.cwd()` caused the local Git automation to fail before it could continue.

**How to apply:** When an impure function needs a local Git read, first try the child process with its default working directory and verify it with `git rev-parse HEAD`; do not assume `process.cwd()` is available.

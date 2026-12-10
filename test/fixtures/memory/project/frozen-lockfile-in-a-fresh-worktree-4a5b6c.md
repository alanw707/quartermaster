---
description: Run bun install --frozen-lockfile in a fresh worktree before testing
type: mistake
tags: [worktree, install]
created: 2026-12-01
fromSession: 20261201-101010-abcdef
---
A fresh worktree has no node_modules; the tests fail to import until the install runs.

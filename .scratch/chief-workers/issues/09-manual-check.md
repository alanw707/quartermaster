# 09: Manual check

**What to build:** a real chief delegating to two real models on a small feature in this repository; frictions noted in the roadmap.

**Blocked by:** 01–08

**Covers stories:** all

**Status** — Done (2026-12-18). A gpt-6.3-astra chief delegated two CLI options for Quartermaster itself to a gpt-6.2-sol worker and a gpt-6-luna worker. Both were accepted without conflict and verified together. A matched single gpt-6.3-astra session made the same change in 215 s against the tree's 302 s, using 21 requests against 29, at a higher notional cost ($0.43 against $0.18). Frictions found: worker worktrees start without dependencies, so the baseline check fails, and `qm replay` reports unreproduced whole `read` results (already present before this trial). See the [evaluation](../../evaluation.md#live-chief-and-workers-on-this-repository--6c548bc). Earlier: two Luna workers on a translation fixture, and four scripted local pairs.

# 03: After each turn, and telling the model

**What to build:** checks run after a turn with `file_changed`; `checks_reported` sends the verdict as a recorded notice (`checks.tellModel`); the rebuild check passes.

**Blocked by:** 02

**Covers stories:** 2, 7

**Status:** done (2026-12-11): checks after a turn with `file_changed`, within the turn; `checks_reported` and the notice `by: "quartermaster"`, `notice: "checks"` at the next turn (and a continued session's first); the Exchange's quiet line; ADR-0022 updated

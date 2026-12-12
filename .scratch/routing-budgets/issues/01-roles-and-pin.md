# 01: Roles and a pinned model

**What to build:** Settings, resolution, the composer and worker jobs choosing by role; `model_switch.reason`.

**Blocked by:** milestone ten 02

**Covers stories:** 1, 3

**Status:** done (2026-12-12): `models.roles` and `models.pin` settings, `resolveModel`/`defaultModel` (src/model-roles.ts), the model menu's roles and `POST /api/sessions/:id/model { role }`, a worker job's `model` by role (`session_start.role`), `model_changed.reason`; ADR-0026; `test/model-roles.test.ts`.

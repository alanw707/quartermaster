# 03: Model picked by strength

GitHub: #269

**Release:** 0.6.0

**What to build:** a job runs on a model that suits its agent, from those the developer's accounts offer, and the record says why.

**Blocked by:** 01

**Covers stories:** 6, 7, 8

**Status:** implemented. See test/agent-routing.test.ts for precedence, provider permission checks and fallback cases.

- [ ] The order of choice is the spec's: profile's pin, job, `models.pin`, role, strength.
- [ ] Effort follows strength unless the profile sets it, and is moved to the nearest level the model has.
- [ ] Strength takes the first listed model that is offered, permitted by `workers.allowedModels` and has enough context, as the spec defines it.
- [ ] A model missing from the list is never picked automatically, but can be named.
- [ ] With nothing suitable, the job runs on the chief's model and the report says so. If `workers.allowedModels` rules that out too, the job is refused with the reason.
- [ ] The final choice passes one provider check, whichever rule made it and after a fallback too. Tested with a project that names another signed-in provider through a role, a pin, a fallback and a profile.
- [ ] A provider the user named in their own settings counts as allowed.
- [ ] A job that needs web search is never put on a provider that can't search. If no allowed provider can, it is refused with the reason.
- [ ] `session_start` records the choice: strength, model and reason. The Workers view shows it in words, such as "gpt-6-luna, fast".
- [ ] `models.roles`, `models.pin` and fallbacks work as before.
- [ ] A provider's model list is read once per call, however many jobs there are. A failed listing falls back to the chief's model.

**Starting list for Codex**, proposed:

| Strength | In order |
| --- | --- |
| fast | gpt-6-luna, gpt-5.6-luna |
| standard | gpt-6.2-sol, gpt-6.1-sol, gpt-6.1-terra |
| strong | gpt-6.3-astra, gpt-6.2-astra |

**Notes:** write the Anthropic and Copilot lists from `qm models` and the price tables, not from memory. On Copilot many models are disabled per account, so list several for each strength.

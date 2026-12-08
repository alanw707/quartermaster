# 10: Copilot sessions, costed in credits

**What to build:** A developer runs a session against Copilot with everything the earlier tickets built: streamed replies, tools, permissions, a verified session record, and the usage readout. Cost is shown in AI Credits and in dollars from Copilot's own price table, labelled so it is never added to API dollars. The core test scenarios run against both providers' wire formats.

**Blocked by:** 05, 06, 07, 09

**Status:** ready-for-agent

**Covers stories:** 17, 22, 42, 44

- [ ] `qm run` with Copilot as the provider completes a session with tool calls, using the login from ticket 09.
- [ ] Each turn's cost is printed in credits and in dollars from a Copilot price table, labelled with provider and unit.
- [ ] The context share uses the limit from Copilot's model listing, not the native provider's limit.
- [ ] When Copilot's response carries no usage, or no cached-token counts, the figures are counted locally and marked as such.
- [ ] Requests to Copilot rebuild from the session record and verify against their hashes; no Copilot token or auth header is in the record.
- [ ] The fake provider server speaks Copilot's chat wire format, and these scenarios pass against both formats: plain reply, tool call approved, tool call denied, retry after error, interrupted turn, missing usage.
- [ ] Nothing above the provider gateway branches on which provider is in use.

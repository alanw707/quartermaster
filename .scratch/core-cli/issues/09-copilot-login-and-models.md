# 09: Copilot login, logout and model listing

**What to build:** A developer logs in to Copilot from the command line with a device code, stays logged in between runs, can log out, and can list the models Copilot offers with each one's context limit as Copilot reports it. Copilot is reached through the endpoint route, not the official SDK (ADR-0004).

**Blocked by:** 01

**Status:** ready-for-agent

**Covers stories:** 1, 2, 3, 4

- [ ] `qm login` for Copilot shows a device code and the address to enter it at, waits, and confirms success.
- [ ] The login is kept in the same local credential store as the API key from ticket 01, and a second run needs no login.
- [ ] An expired short-lived Copilot token is renewed without asking the developer.
- [ ] `qm logout` removes the stored Copilot credentials from the machine.
- [ ] `qm models` lists the models Copilot offers this account, each with the context limit read from Copilot's model listing at runtime.
- [ ] The fake provider server speaks the device-flow and model-listing endpoints, and tests cover login, a second run without login, logout and the model list.
- [ ] No token appears in any printed output or log.

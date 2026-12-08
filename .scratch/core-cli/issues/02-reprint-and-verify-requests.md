# 02: Reprint and verify any past request

**What to build:** A developer can print any request a past session sent, exactly as it went over the wire, rebuilt from the session record alone. The rebuild is checked against a hash of the bytes actually sent, and a mismatch is reported loudly. Credentials never appear in the record (ADR-0003).

**Blocked by:** 01

**Status:** ready-for-agent

**Covers stories:** 24, 26, 27, 28, 29, 41

- [ ] The session record captures every event that shapes a request: system prompt, tool definitions, messages, tool results, model and settings.
- [ ] Message blocks are stored once and referenced, so the record does not repeat earlier messages with every request.
- [ ] Each request event carries a hash of the bytes actually sent.
- [ ] A command prints a chosen request of a chosen session, rebuilt from the record, and states that it was verified against the hash.
- [ ] When the rebuild does not match the hash, the command says so clearly, exits with a failure code, and does not present the output as trustworthy.
- [ ] A test compares the bytes the fake provider received with the rebuilt request and finds them identical, across a session of several turns.
- [ ] A test searches the session record for the API key and the auth header value and finds neither.

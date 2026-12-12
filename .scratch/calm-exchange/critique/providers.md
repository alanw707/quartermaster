# Critique: Providers

Shots: `shots/{light,dark}-16-providers.png`. Code: `ui/views/providers.tsx`, `ui/style.css:474–484`.

**Verdict.** The clearest screen in the app: one card per provider, its state in words, and the matching `qm login` command for the terminal, which ties the app to the CLI its users live in. What is missing is weight: nothing is primary, so a provider you are not logged into offers a grey Log in like any other button, and Log out sits next to Log in again with the same weight and no confirmation. "Logged in" says nothing about which account.

| Rank | Rating | What | Where | Estimated effort |
|---|---|---|---|---|
| 1 | medium | Log out is a default button beside Log in again, same size and colour, and acts at once. Style it as danger and confirm in place ("Log out of Anthropic? Yes / No"), as the sidebar's Delete does. | `ui/views/providers.tsx:61–65` | 20 min |
| 2 | medium | "Logged in" (green, bold) does not say as whom or since when; with two accounts you cannot tell which one this machine uses. Show the account or plan name the credentials carry, if the core has it. | `ui/views/providers.tsx:46–49` | 2 h |
| 3 | low | For a provider you are not logged into, "Log in" is the next action but is grey like everything else; make it primary on those cards. | `ui/views/providers.tsx:58` | 15 min |
| 4 | low | Copilot shows "GitHub Enterprise domain (optional)" and its input to everyone, above Log in; most people never need it. Put it behind "Using GitHub Enterprise?". | `ui/views/providers.tsx:52–56` | 30 min |
| 5 | low | Cards are 50rem wide with their content in the left third (Anthropic's card: 785px wide, its widest line 255px). A narrower max width (about 36rem) would read as cards, not bands. | `ui/style.css:475` (`#providers`) | 10 min |

# Critique: Suggestions

Shots: `shots/{light,dark}-17-suggestions.png` (the empty result only). Code: `ui/views/suggestions.tsx`.

**Verdict.** A small, honest page; it says that it changes nothing, which is right. But in the state it was shot in it gives almost nothing back: a 165px number field for "20", a Show button, a line that restates the field ("Over the 4 most recent sessions (of up to 20)") and "Nothing to suggest: no rule found anything", without naming the rules, so you cannot tell what was checked. It also sits beside the drawer's Proposals, a different thing with a near-identical name.

| Rank | Rating | What | Where | Estimated effort |
|---|---|---|---|---|
| 1 | medium | The empty result does not say what was checked. List the rules that ran (one line each, muted), so "nothing found" means something. | `ui/views/suggestions.tsx:100–118` | 45 min |
| 2 | medium | The control row is a bare form: a 165px-wide number input for a two-digit count, "Show", then a sentence repeating it. One line: "Looking at the last [20] sessions (4 found)", with the input 4rem wide and Enter to apply. | `ui/views/suggestions.tsx:80–85`, `ui/views/suggestions.tsx:103` | 20 min |
| 3 | low | "Suggestions" (rules over records, in the sidebar) and "Proposals" (a retrospective's changes, in the drawer) are different things with near-synonymous names, and neither page mentions the other. A line on each saying what the other is. | `ui/views/suggestions.tsx:79`, `ui/components/proposals.tsx:62–64` | 15 min |

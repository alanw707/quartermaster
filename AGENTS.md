# Quartermaster

- The full test suite (`bun test`) takes about 14 minutes. Run it only when asked to, or before a release. To check a change, run the test files that cover it: `bun test --timeout 30000 test/<name>.test.ts`.
- `bun run typecheck` takes seconds. Run it after any change to the code.

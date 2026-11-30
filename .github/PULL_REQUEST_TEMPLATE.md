## What changes

<!-- One or two sentences: what a person or an agent notices. -->

## Why

<!-- The issue it closes (Closes #…), or the reason. -->

## Checked

- [ ] `pnpm -C apps/api gate`, `pnpm test` and `pnpm typecheck` pass (the pre-push hook runs them)
- [ ] A new route or tool has its request example in `apps/api/src/examples.ts`, and it works as the docs show it
- [ ] The title is a Conventional Commit (`feat:`, `fix:`, …), with `!` if it breaks something

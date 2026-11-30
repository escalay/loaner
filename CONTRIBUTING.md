# Contributing

Thanks for helping. Issues and pull requests are welcome; for anything large, open an issue first so we can agree on
the shape before you write it.

## Set up

```sh
pnpm install     # also points git at .githooks, so a push runs the checks first
pnpm dev         # the API at http://localhost:4400 (wasm machines; DRIVERS=docker,unkernel for containers too)
```

[AGENTS.md](AGENTS.md) maps the repository, and [apps/api/AGENTS.md](apps/api/AGENTS.md) the API: its three layers
(the kit, the features, the drivers), how the container driver works, and the rules a change keeps.

## A change

- One logical change per pull request, with tests for what it changes. A new route or MCP tool ships with its
  request example (`apps/api/src/examples.ts`); `UPDATE_EXAMPLES=1 pnpm -C apps/api vitest run test/examples.test.ts`
  captures its answers, and the test sends every operation as the docs show it.
- `pnpm -C apps/api gate`, `pnpm test` and `pnpm typecheck` pass (the pre-push hook runs them). The container tests
  need a Docker engine and skip without one.
- The title is a Conventional Commit (`feat(files): search by glob`, `fix(ports): keep the host header`): it becomes
  the commit on `main` and a line in the release notes.
- Text people or agents read (errors, tool descriptions, the guide) says what happened and what to do next, plainly.

## Releases

Merging the release pull request that release-please keeps open tags a version, builds and signs the image, publishes
the SDK and the release's files. Nothing is bumped or published by hand.

## Code of conduct

Be kind and assume good faith. Harassment of any kind isn't welcome; the maintainers may remove what breaks this.

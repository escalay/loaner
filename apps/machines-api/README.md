# Machines API

An agent-ready HTTP API built on [api-kit](https://github.com/escalay/api-kit): Linux machines for agents, as
containers on a Docker engine or as kernels compiled to wasm. Documented OpenAPI at `/docs`, an MCP server at `/mcp`,
and a guide for agents at `/llms.txt`.

## Start

```bash
pnpm install && pnpm test && pnpm dev                 # wasm machines, in this process
DRIVERS=docker,unkernel pnpm dev                      # containers on this box's Docker engine, wasm on offer
docker compose up -d --build                          # from the repository root: the API and its own engine
```

`AGENTS.md` has the commands, the layers, the layout and how changes ship.

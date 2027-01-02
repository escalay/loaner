# Roadmap

What comes next, in order. Each item becomes issues and pull requests when it starts; ideas and votes are welcome in
[Discussions](https://github.com/escalay/loaner/discussions).

## 0.3.0: share it, explain it (released)

- **Shared ports on every install.** A machine's port at `https://<slug>.<PORTS_DOMAIN>`: the compose file's Caddy
  gets a certificate for each shared host the first time it is visited, and only for hosts Loaner says are shared.
  With a Cloudflare token it takes one wildcard certificate instead. Hosts that can't nest names under the server's
  own get a flat form (`PORTS_HOST={slug}-ports.example.com`). Shares stay on their own hosts, never under a path of
  the API's, so code running in a machine can't reach the API's cookies or sign-in pages.
- **Architecture page.** How the layers fit together, the driver seam, one command through the stack, and where
  network rules are enforced.
- **Easier to start and to help.** A recording of what it does, runnable examples, a one-block quickstart, issue
  forms, a code of conduct and Discussions.

## 0.4.0: meet agents where they are

- **Fast on a small server.** Done: warm machines (`WARM_MACHINES`) hand a machine out in about 50 ms, and the
  database no longer waits on the disk. Next: forks on slow disks (#33), and why Loaner's own engine starts and
  commits containers slower than a fresh engine on the same box ([benchmarks](benchmarks.md)).
- **Docker Hub.** Every release also at `escalay/loaner`, the same image and signature as on GHCR. The release
  workflow has the job; it starts once the Docker Hub namespace exists.
- **E2B compatible.** Code written for E2B's SDK runs against your Loaner by changing its domain.
- **Python SDK.** `pip install loaner-sdk`, generated from the same OpenAPI document as the docs.

## Next: deploy an app in one step

- **`loaner deploy`**, like `wrangler deploy` or `netlify deploy`: a Next.js, Astro, Hono, Vite or Node app from a
  folder, a git repository or a machine, built, started as a supervised service and kept at a stable name, from the
  CLI, the SDK or an MCP tool. Previews with a time limit beside long-lived apps. The plan:
  [deployments.md](deployments.md).

## 0.10.0: artifacts

- **Pages online at once**, with no machine and no build: versions, a theme, a guide for agents, a small live database,
  invited people, and the same database for deployed apps, where it outlives their machine ([artifacts.md](artifacts.md)).
- **A password on any URL:** an artifact, a deployment or a shared port, with no change to the app.
- **Next for them:** uploads by visitors, who is looking right now, comments, and a page that runs code on a machine.

## Later

- **Firecracker machines**: memory snapshots and fast forks at native speed, on hosts with KVM.
- **Several engines**: one Loaner placing machines on many Docker hosts.
- **Listings**: the MCP registry, Coolify's one-click templates and the awesome lists.

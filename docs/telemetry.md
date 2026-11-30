# Telemetry

Once a day Loaner sends one anonymous usage report to `https://pulse.escalay.space/v1/loaner`, so its makers learn
how many servers run it, which versions, and roughly how much each is used. It never sends names, keys, commands,
files or anything that runs on a machine. The collector is open source:
[escalay/pulse](https://github.com/escalay/pulse), and the public totals are at <https://pulse.escalay.space/loaner>.

## Switching it off

Set `LOANER_TELEMETRY=off` (or `DO_NOT_TRACK=1`) and restart, or switch it off while it runs with the admin key:
`PATCH /api/telemetry {"enabled": false}` (it is also the `usage-report` feature switch). Nothing is sent from then on.
The update check ([docs/updates.md](updates.md)) is separate and sends nothing about the server.

`GET /api/telemetry` (or the MCP tool `get_telemetry`) shows the exact body the next report would send, whether it is
on and why, and when the last one went.

## What one report holds

The first report goes out a day after the server first starts. Each report carries a random id the server makes once
(kept in its database, tied to nothing else), its version, schema number 1, and these fields. Counts are sent as
ranges (`0`, `1-10`, `11-100`, `101-1k`, `1k-10k`, `10k+`) and ages as `0`, `1-7`, `8-30`, `31-90`, `91-365` or
`365+` days, never exact numbers.

| Field | What it is |
|---|---|
| `install` | How it was installed: `compose`, `coolify`, `docker`, `source` or `other` (`LOANER_INSTALL`) |
| `arch` | `x64`, `arm64` or `other` |
| `age` | Days since the first start, as a range |
| `https` | Whether it has a public host name (`PUBLIC_HOST`, served over https) |
| `containers`, `wasm`, `gvisor` | Which kinds of machine it offers, and whether containers run under gVisor |
| `engines` | How many Docker engines it spreads machines over |
| `auth`, `oauth` | Whether it asks for keys, and whether agents can sign in with OAuth |
| `keys`, `agents` | How many keys were made through the API, and how many agents signed in with OAuth and made a machine |
| `machines`, `machines_container`, `machines_wasm` | Machines made in the last 7 days, all and by kind |
| `commands`, `forks`, `snapshots`, `apps` | Commands run, forks made, snapshots saved and apps installed in the last 7 days |
| `machines_running`, `templates`, `shared_ports`, `webhooks` | What it holds right now |

The field list is fixed by the schema on Pulse ([its product file](https://github.com/escalay/pulse/blob/main/src/products/loaner.ts));
a new field is a new schema number, released with the version that sends it.

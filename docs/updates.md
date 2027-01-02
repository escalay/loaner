# Updates

Loaner tells you when a newer release is out and moves to it when you ask, without you touching the server. If the
new version doesn't come up, the old one and its data are put back.

## Seeing what is out

Once a day (and a minute after it starts) Loaner asks `https://pulse.escalay.space/v1/loaner/latest` for the newest
release: one plain request with nothing about your server in it, which works with telemetry off. The answer shows on
`GET /api/v1/updates` (the admin key), with its release notes, and the MCP tool `get_updates` says the same.

```sh
curl -H "authorization: Bearer $ADMIN_KEY" https://loaner.example.com/api/v1/updates
```

`POST /api/v1/updates/check` asks again now. `LOANER_UPDATE_CHECK=off` stops the daily check, and
`LOANER_UPDATE_URL` points it elsewhere (anything answering `{"latest":"1.2.3"}`).

## Updating

`POST /api/v1/updates/requests` (or the tool `update_loaner`) asks for the newest release, or `{"version":"1.2.3"}`
for a given one. What happens next depends on how Loaner was installed; `how` on `GET /api/v1/updates` says which:

- **`updater`** (the Docker Compose install): Loaner leaves a request in its state folder, and the updater container
  beside it carries it out. The updater downloads the release's `release.json`, checks that it and the image were
  signed by this repository's release workflow, stops Loaner, starts the new version with the release's compose file,
  and waits for `/api/health` to report the new version. If it doesn't, it restores the old compose file and the
  database copy taken before the new version migrated it. `status` and `history` on `GET /api/v1/updates` follow it.
- **`hook`**: no updater runs (Coolify and other platforms), and `LOANER_UPDATE_HOOK` names the platform's deploy
  hook (Coolify's restart URL with `?latest=true`, `LOANER_UPDATE_HOOK_TOKEN` its token). Loaner calls it, and the
  platform pulls the new image.
- **`manual`**: neither. Update where it runs:

  ```sh
  curl -fsSL -o docker-compose.yml https://github.com/escalay/loaner/releases/latest/download/docker-compose.yml
  docker compose pull && docker compose up -d
  ```

`LOANER_AUTO_UPDATE=on` (or `PATCH /api/v1/updates {"auto": true}`) installs a newer release by itself after the
daily check, through the updater only. A version that failed or was refused is never tried again by itself.

## What survives an update

Everything in the `/state` volume: the database, command logs, snapshots, templates and the engine with its
container machines. Container machines are adopted again when the new version starts, with their files; commands that
were running are marked lost. Wasm machines run inside the server, so an update ends them.

## How data is kept safe

- Before a newer version migrates the database, it copies it to `backups/before-<version>.sqlite` in the state folder.
- An older version refuses to start on data a newer one wrote, and says which backup to restore.
- When the updater rolls an update back, it leaves that copy as `restore.pending.sqlite`; the version that starts next
  puts it in place before it opens the database, and drops the failed version's write-ahead log with it.
- A newer version that never came up leaves its copy behind; the version that starts next puts it back first, and
  keeps what the failed one left as `backups/failed-<version>.sqlite`.

For a copy off this server, see [backups.md](backups.md).

The updater and its contract with an app are [escalay/selfhost-kit](https://github.com/escalay/selfhost-kit)'s.
`LOANER_UPDATER=0` in `.env` runs Loaner without it.

# Backups

What a Loaner holds that can't be made again is its database, the files of its artifacts, and the database of each artifact
and deployed app. Machines are meant to be lost, and deployments can be deployed again.

Take two folders from the state volume (`/state`), with any tool that copies files:

| Folder | What it holds |
|---|---|
| `backups/latest` | a whole copy of every database: `state.sqlite` and `data/<name>.sqlite` |
| `artifacts` | the files of every artifact version |

Loaner writes `backups/latest` itself, a minute after it starts and then each hour, copying only what changed. **Never copy
the live databases** (`state.sqlite` and `data/` at the top of the volume): a SQLite file copied while it is written to can be
torn. So a backup is at most an hour behind, and a nightly one at most a day and an hour.

These copies hold what the databases do, people's answers and deployments' `env` values among it. Encrypt the backup.

With [restic](https://restic.net), nightly:

```sh
state=$(docker volume inspect --format '{{.Mountpoint}}' loaner_loaner-state)
restic backup "$state/backups/latest" "$state/artifacts"
```

## Start again from one

On an empty state folder, with the Loaner version the backup came from or a newer one:

1. Stop Loaner: `docker compose stop loaner`.
2. Put the copies where the live ones belong:

   ```sh
   cp backup/latest/state.sqlite "$state/state.sqlite"
   cp -r backup/latest/data      "$state/data"
   cp -r backup/artifacts        "$state/artifacts"
   ```

3. Start it with the same `.env`, so keys and sign-ins go on working: `docker compose up -d`.

Artifacts answer at the same URLs, with their versions, people, personal links, passwords and data. Machines from before show
as lost. Deploy each app again under its name: one with `data: true` finds its data.

`src/features/updates/copies.test.ts` does exactly this on every change.

## Other copies

- **One artifact's or app's data back to an earlier day:** `db_restore`, or `POST /api/v1/data/{name}/restore`. Seven days are
  kept beside the live one.
- **Before an update** migrates the database, Loaner copies it ([updates.md](updates.md)).

# Artifacts

An artifact is a page, or a small site of files, online at a URL of its own the moment it is published. Loaner serves it
itself, so one takes no machine and no build. Every publish is a version, and the URL stays the same.

Decided on 2027-01-02. Off by default behind the `artifacts` switch until every step below is in.

## Status

| Step | What | State |
|---|---|---|
| 1 | Publish, edit, versions, going back; served at a random URL or a chosen name | built |
| 2 | The MCP tools and commands, the theme, the `loaner-artifacts` skill and `artifact_guide` | built; publishing a folder from the `loaner` command and the SDK's own methods are left |
| 3 | A small document database for each artifact: versions checked on every write, limits, backups | next |
| 4 | The database's MCP tools and its rules on who reads and writes where | |
| 5 | People: a personal link for each, what they may do, revoking it | |
| 6 | `loaner.use('db')` and `loaner.use('user')` for a page's scripts, with live updates | |
| 7 | The same database for a deployed app's server, when the deploy asks for it | |
| 8 | Tracker and poll pages to start from, playbooks for data and people, a test by a fresh agent | |

## Decisions

- **Beside deployments, not a kind of them.** A deployment is a machine, a build and a port. An artifact has none of
  these, so it has its own tables and tools. The two share one set of names, since both live at a shared port's host.
- **A URL is random unless its maker names it.** The URL is what lets a visitor in. A chosen name can be guessed.
- **Open to anyone with the URL to read; writing will need an invitation.** An invited person gets a personal link that
  works on all their devices until it is revoked. Whoever they forward it to can act as them.
- **A change names the version it was made from** (`baseVersion`), and is refused when a newer one is live.
- **Going back is publishing again.** An earlier version's files become a new version, so nothing in between is lost.
- **The publish answer warns.** A browser blocks a script or a picture without a word to whoever wrote the page, so
  Loaner reads the page and says what would fail, and how to fix it.
- **Each artifact's database will be its own SQLite file,** apart from Loaner's. An update that is rolled back restores
  Loaner's database from a copy, which must never undo what visitors wrote.

## How one is served

`artifactServer` (`features/artifacts/serve.ts`) answers a request whose host is an artifact's, before shared ports and
before the API asks for a key. `/_loaner/` on that host is Loaner's own: the theme today, data and sign-in links later.

The page's content policy lets it load libraries from jsDelivr, cdnjs and unpkg and fonts from Google Fonts, and
connect to nothing but its own host. Its answers carry `no-referrer` and `noindex`, since the URL is the secret.

Files are blobs in `/state/artifacts`, named by their SHA-256. Versions share the ones that didn't change, and a blob goes
when the last version holding it does.

## Limits

256 files a version, 16 MiB a file, 64 MiB together, and the newest 50 versions (`ARTIFACT_VERSIONS`).

## The theme

`/_loaner/theme-1.css` is a loan slip: flat tiles, ruled rows, figures that line up, one green for the thing to press, a
stamp for the date that matters. It styles plain HTML in light and dark. Its class names never change, so a page
published today looks the same after an update; a new look is a new file, `theme-2.css`. Its five chart colours were
checked for colour blindness and contrast on both grounds.

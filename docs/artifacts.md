# Artifacts

An artifact is a page, or a small site of files, online at a URL of its own the moment it is published. Loaner serves it
itself, so one takes no machine and no build. Every publish is a version, and the URL stays the same.

Decided and built on 2027-01-02. An owner can turn it all off with the `artifacts` feature switch.

| Part | Where |
|---|---|
| Publishing, versions, going back, warnings | `features/artifacts/store.ts`, `check.ts` |
| Serving at its own host, personal links, a page's calls | `features/artifacts/serve.ts`, `people.ts` |
| The theme, the page runtime, the starter pages | `features/artifacts/theme`, `runtime`, `starters` |
| The database, its rules, live changes | `features/data/` |
| A deployed app's way to the same database | `features/data/app.ts` |
| The client pages and servers share | `packages/sdk/src/data.ts` (`loaner-sdk/data`) |
| Opening one in a real browser | `features/artifacts/look/` |
| A password on any URL | `features/urls/` |
| The guide for agents | `guide/skills/loaner-artifacts`, answered by `artifact_guide` |

## Decisions

- **Beside deployments, not a kind of them.** A deployment is a machine, a build and a port. An artifact has none of
  these, so it has its own tables and tools. The two share one set of names, since both live at a shared port's host.
- **A URL is random unless its maker names it.** The URL is what lets a visitor in. A chosen name can be guessed.
- **Open to anyone with the URL to read; writing needs an invitation.** An invited person gets a personal link that
  works on all their devices until it is revoked. Whoever they forward it to can act as them.
- **A change names the version it was made from** (`baseVersion`), and is refused when a newer one is live.
- **Going back is publishing again.** An earlier version's files become a new version, so nothing in between is lost.
- **The publish answer warns.** A browser blocks a script or a picture without a word to whoever wrote the page, so
  Loaner reads the page and says what would fail, and how to fix it.
- **Each artifact's database is its own SQLite file,** apart from Loaner's. An update that is rolled back restores
  Loaner's database from a copy, which must never undo what visitors wrote.

- **Rules belong to the artifact, not to a version.** Going back to an older page never changes who may write.
- **Who made a document is kept with it.** So a rule can say "first come, and nobody takes it from them" (`creator`), which
  a seat, a dish or a comment needs and a page's own code can't promise.
- **Every document has a version.** An agent can't change one it hasn't read; a page can ask for the same (`ifVersion`).
- **Pages are told what changed, not what it is now.** The stream names paths, and the page reads them again as the
  person it is. So what someone may not read never goes out, and taking someone off works at once.

- **A password belongs to the URL, not to the artifact.** The same lock stands in front of artifacts, deployments and shared
  ports, before any of them hears of the request, so no app needs a change. It is kept as a scrypt hash, and a visitor's pass
  is signed with it: a new password ends every earlier pass.
- **Loaner looks with a browser of its own.** An agent that reached Loaner over MCP alone often has none. `look_at_artifact`
  starts a container machine from the built-in `browser` template, which may reach only that page and the hosts pages load
  from. The first look builds the template, so a server nobody looks on never pays for it.

## How one is served

`artifactServer` (`features/artifacts/serve.ts`) answers a request whose host is an artifact's, before shared ports and
before the API asks for a key. `/_loaner/` on that host is Loaner's own: the theme, the
runtime (`loaner-1.js`), personal links and the calls of `loaner.use`. Its writes are taken only from the artifact's own
page: every artifact's host is a sibling of the others, so the same site isn't enough.

The page's content policy lets it load libraries from jsDelivr, cdnjs and unpkg, and connect to nothing but its own host.
Fonts come from [coollabs](https://github.com/coollabsio/fonts), which has Google's under the same names and keeps no record
of who loads them; Google's own host is blocked, and a publish that names it is answered with the address to use. Its answers carry `no-referrer` and `noindex`, since the URL is the secret.

Files are blobs in `/state/artifacts`, named by their SHA-256. Versions share the ones that didn't change, and a blob goes
when the last version holding it does.

## Limits

256 files a version, 16 MiB a file, 64 MiB together, and the newest 50 versions (`ARTIFACT_VERSIONS`).

A document holds 256 KiB, a database 25,000 documents and 100 MiB (`DATA_MAX_MIB`). Before a day's first change the
database is copied, and seven copies are kept: `db_restore` goes back to one. For a backup off the server:
[backups.md](backups.md).

Visitors share limits, so one page can't hold the server: 20 writes and 40 reads a second for one person, after a burst of
200 and 400. People behind an address Loaner can't tell apart share ten times that; `ADDRESS_HEADER` tells them apart behind a
proxy.

## Not built

Uploads by visitors, who is looking right now, comments, and a page that runs code on a machine. A change to a page that
doesn't load the runtime shows at the next visit.

## The theme

`/_loaner/theme-1.css` is a loan slip: flat tiles, ruled rows, figures that line up, one green for the thing to press, a
stamp for the date that matters. It styles plain HTML in light and dark. Its class names never change, so a page
published today looks the same after an update; a new look is a new file, `theme-2.css`. Its five chart colours were
checked for colour blindness and contrast on both grounds.

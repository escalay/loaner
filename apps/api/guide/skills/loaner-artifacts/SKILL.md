---
name: loaner-artifacts
description: "Use when the user wants a web page online at a URL with no server or build: a report, dashboard, write-up, proposal, explainer, chart, diagram, landing page, calculator, game, mock-up, or a page people fill in together such as a tracker, poll or sign-up (publish_artifact, edit_artifact, look_at_artifact, invite_to_artifact, db_query, db_write); also to change one published before, to read what people entered in it, or to put a password on a URL (lock_url). For an app with a server or a build step, use the loaner skill's deploy_app."
---

# Loaner artifacts

An artifact is a page, or a small site of files, online at a URL of its own the moment you publish it. It takes no
machine. Every publish is a version, and the URL stays the same. Anyone with the URL can open it, unless it asks for a
password.

Over MCP, artifact_guide answers any of these topics; call it once before the first page you write.

## Pick the playbook

| The user wants to… | Playbook |
|---|---|
| put a page online, change one, go back to an earlier version | [publish-a-page](references/publish-a-page.md) |
| a page that looks made for its subject, or to restyle one | [design-a-page](references/design-a-page.md) |
| numbers shown as a chart or a dashboard | [draw-a-chart](references/draw-a-chart.md) |
| a page that remembers what people do, or numbers you will update | [save-data](references/save-data.md) |
| someone else to write in it, or a link of their own | [invite-people](references/invite-people.md) |
| how something works, flows or fits together as a picture | [draw-a-diagram](references/draw-a-diagram.md) |
| only some people to see it: a password on any URL | [keep-it-private](references/keep-it-private.md) |

The whole job, most days: artifact_guide (`design`), write `index.html`, publish_artifact, fix its `warnings`,
look_at_artifact, fix what it found, give the user the URL.

artifact_guide also has whole pages to start from: `starter-dashboard`, `starter-document`, `starter-tracker`
and `starter-poll`.

## Without MCP

The playbooks name MCP tools. Each is also one HTTP call and one command; a program uses `loaner-sdk`.

**HTTP:** `Authorization: Bearer <key>`, and a JSON body of the tool's own fields. The `name` goes in the address (`artifact`,
where the tool calls it that).

| Tool | HTTP | Command |
|---|---|---|
| artifact_guide | `GET /api/v1/artifact-guide?topic=design` | `loaner artifact guide` |
| publish_artifact | `POST /api/v1/artifacts` | `loaner publish <folder>` |
| publish_artifact, a new version | `POST /api/v1/artifacts/{name}/versions` | `loaner publish <folder> --name <name>` |
| upload_artifact | `POST /api/v1/artifact-uploads`, then `PUT` a tar.gz to its `url` | `loaner artifact upload` |
| look_at_artifact | `POST /api/v1/artifacts/{name}/look` | `loaner artifact look` |
| edit_artifact | `POST /api/v1/artifacts/{name}/edits` | `loaner artifact edit` |
| read_artifact | `GET /api/v1/artifacts/{name}/file?path=index.html` | `loaner artifact read` |
| get_artifact, list_artifacts | `GET /api/v1/artifacts/{name}`, `GET /api/v1/artifacts` | `loaner artifact view`, `loaner artifact list` |
| list_artifact_versions, restore_artifact | `GET /api/v1/artifacts/{name}/versions`, `POST /api/v1/artifacts/{name}/restore` | `loaner artifact versions`, `loaner artifact restore` |
| delete_artifact | `DELETE /api/v1/artifacts/{name}` | `loaner artifact delete` |
| invite_to_artifact, list_artifact_people | `POST` and `GET /api/v1/artifacts/{name}/people` | `loaner artifact invite`, `loaner artifact people` |
| artifact_link | `POST /api/v1/artifacts/{name}/people/{person}/links` (`me` is the user) | `loaner artifact link` |
| change_artifact_person, remove_from_artifact | `PATCH` and `DELETE /api/v1/artifacts/{name}/people/{person}` | `loaner artifact rename-person`, `loaner artifact uninvite` |
| db_query, db_write | `POST /api/v1/data/{name}/query`, `POST /api/v1/data/{name}/write` | `loaner db query`, `loaner db write` |
| db_get, db_info | `GET /api/v1/data/{name}/document?path=votes/v1`, `GET /api/v1/data/{name}` | `loaner db get`, `loaner db info` |
| db_set_rules, db_restore | `PUT /api/v1/data/{name}/rules`, `POST /api/v1/data/{name}/restore` | `loaner db set-rules`, `loaner db restore` |
| list_urls | `GET /api/v1/urls` | `loaner url list` |
| lock_url, unlock_url | `PUT` and `DELETE /api/v1/urls/{name}/password` | `loaner url lock`, `loaner url unlock` |

**A page online with nothing but curl** (`jq` writes the JSON, so quotes in the page can't break it):

```sh
jq -n --rawfile page index.html '{files: [{path: "index.html", content: $page}]}' |
  curl -s "$LOANER_URL/api/v1/artifacts" -H "Authorization: Bearer $LOANER_API_KEY" \
    -H 'content-type: application/json' -d @- | jq '{name, url, version, warnings}'
```

**The command** is `npx -y loaner-sdk <command>` (`loaner` once installed), with `LOANER_URL` and `LOANER_API_KEY`, or signed
in once by `loaner auth login <url>`. `--json` answers JSON; `loaner artifact --help` lists the rest.

**From code:** `loanerClient({ url, key })` has `artifacts`, `artifacts.data(name)` and `urls`, with a method for each row.

## Rules


- Write plain, readable HTML. The next change is an edit to this source, so nothing minified or bundled.
- Before you give the user the URL: fix every warning the publish answered, then look_at_artifact and fix what it found. A
  browser blocks and fails silently, so a page nobody opened isn't done.
- New data: db_write. Small change to the page: edit_artifact. Never send a whole page again to change a line.
- Everyone with the URL can read all of the page's source and files. Publish only the data the page shows, and no
  keys, passwords or private details the user didn't ask to share.
- Mark invented numbers as sample data on the page itself. Never invent quotes, customers or results.
- A page never imitates a real organization's sign-in, payment or official notice.

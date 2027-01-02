---
name: loaner-artifacts
description: "Use when the user wants a web page online at a URL with no server or build: a report, dashboard, write-up, proposal, explainer, chart, diagram, landing page, calculator, game, mock-up, or a page people fill in together such as a tracker, poll or sign-up (publish_artifact, edit_artifact, invite_to_artifact, db_query, db_write); also to change one published before, or to read what people entered in it. For an app with a server or a build step, use the loaner skill's deploy_app."
---

# Loaner artifacts

An artifact is a page, or a small site of files, online at a URL of its own the moment you publish it. It takes no
machine. Every publish is a version, and the URL stays the same. Anyone with the URL can open it.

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

artifact_guide also has whole pages to start from: `starter-dashboard`, `starter-document`, `starter-tracker`
and `starter-poll`.

## Over HTTP

The playbooks name MCP tools. Without MCP, each is one call, with `Authorization: Bearer <key>` and a JSON body of the
same fields (`name`, or `artifact` where a tool has one, goes in the address):

| Tool | Call |
|---|---|
| artifact_guide | `GET /api/v1/artifact-guide?topic=design` |
| publish_artifact | `POST /api/v1/artifacts`; a new version: `POST /api/v1/artifacts/{name}/versions` |
| edit_artifact, read_artifact, restore_artifact | `POST …/{name}/edits`, `GET …/{name}/file`, `POST …/{name}/restore` |
| invite_to_artifact, list_artifact_people | `POST` and `GET …/{name}/people` |
| artifact_link, change_artifact_person, remove_from_artifact | `POST …/people/{person}/links`, `PATCH` and `DELETE …/people/{person}`; `me` is the user |
| db_query, db_get, db_write | `POST /api/v1/data/{name}/query`, `GET …/document?path=`, `POST …/write` |
| db_info, db_set_rules, db_restore | `GET /api/v1/data/{name}`, `PUT …/rules`, `POST …/restore` |

## Rules


- Write plain, readable HTML. The next change is an edit to this source, so nothing minified or bundled.
- Fix every warning a publish answers before you give the user the URL: each names something that fails silently.
- New data: db_write. Small change to the page: edit_artifact. Never send a whole page again to change a line.
- Everyone with the URL can read all of the page's source and files. Publish only the data the page shows, and no
  keys, passwords or private details the user didn't ask to share.
- Mark invented numbers as sample data on the page itself. Never invent quotes, customers or results.
- A page never imitates a real organization's sign-in, payment or official notice.

---
name: loaner-artifacts
description: "Use when the user wants a web page online at a URL with no server or build: a report, dashboard, write-up, proposal, explainer, chart, diagram, landing page, calculator, game, mock-up, or a page people fill in together such as a tracker, poll or sign-up (publish_artifact, edit_artifact, look_at_artifact, invite_to_artifact, db_query, db_write); also to change one published before, to read what people entered in it, or to put a password on a URL (lock_url). For an app with a server or a build step, use the loaner skill's deploy_app."
---

# Loaner artifacts

An artifact is a page, or a small site of files, online at a URL of its own the moment you publish it. It takes no
machine. Every publish is a version, and the URL stays the same. Anyone with the URL can open it, unless it asks for a
password.

Over MCP, artifact_guide answers each of these as a topic. Read `design` before the first page you write, and the others when
the page needs them.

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

**Without MCP,** every tool named here is also one HTTP call, one command and one SDK method:
[without-mcp](references/without-mcp.md) has the table, and a page published with nothing but curl.

## Rules


- Write plain, readable HTML. The next change is an edit to this source, so nothing minified or bundled.
- Before you give the user the URL: fix every warning the publish answered, then look_at_artifact and fix what it found. A
  browser blocks and fails silently, so a page nobody opened isn't done.
- New data: db_write. Small change to the page: edit_artifact. Never send a whole page again to change a line.
- Everyone with the URL can read all of the page's source and files. Publish only the data the page shows, and no
  keys, passwords or private details the user didn't ask to share.
- Mark invented numbers as sample data on the page itself. Never invent quotes, customers or results.
- A page never imitates a real organization's sign-in, payment or official notice.

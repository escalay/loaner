# Without MCP

The playbooks name MCP tools. Each is also one HTTP call and one command; a program uses `loaner-sdk`.

**HTTP:** `Authorization: Bearer <key>`, and a JSON body of the tool's own fields. The `name` goes in the address (`artifact`,
where the tool calls it that).

| Tool | HTTP | Command |
|---|---|---|
| artifact_guide | `GET /api/v1/artifact-guide?topic=design` | `loaner artifact guide` |
| publish_artifact | `POST /api/v1/artifacts` | `loaner publish <folder>` |
| publish_artifact, a new version | `POST /api/v1/artifacts/{name}/versions` | `loaner publish <folder> --name <name>` |
| upload_artifact | `POST /api/v1/artifact-uploads`, then `PUT` a tar.gz to its `url` | `loaner artifact upload` |
| look_at_artifact | `POST /api/v1/artifacts/{name}/look`, its fields in the query (`?as=me`); then open its `pictures` | `loaner artifact look` |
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

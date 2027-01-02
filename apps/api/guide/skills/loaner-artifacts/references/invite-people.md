# Invite people to an artifact

Anyone with an artifact's URL can look at it. To write in it, or to be someone with a name there, a person needs a
personal link.

1. **Invite them by name:** invite_to_artifact with `artifact` and `name` ("Ana"). `level` is `write` (the default),
   or `admin` for a co-owner who may change what the rules keep for owners.
2. **Give the user the link the answer holds,** and say whose it is. It is shown once. It works on all of that person's
   devices, so one link each, never one link for a group: whoever opens it writes under that name.
Opened, it goes straight in, even where the URL asks for a [password](keep-it-private.md). So on a locked page too,
   the link alone is enough: it must reach only them.
3. **Give the user a link of their own** if the page needs them to write: artifact_link with only `artifact`. The plain
   URL shows them the page as any visitor sees it. The page calls them "Owner" until change_artifact_person gives them a
   name.

| Later | Call |
|---|---|
| who is in, and who opened it | list_artifact_people |
| someone lost their link | artifact_link with `person` |
| a link got into the wrong hands | artifact_link with `person` and `endOthers: true` |
| a name or a level is wrong | change_artifact_person |
| someone should stop | remove_from_artifact: their links stop at once; what they wrote stays under their name |

- You send nothing yourself: the user passes the links on, unless they ask you to and you have a way to.
- Invite only people the user named. If more are coming, say that each needs a link of their own, and ask for the names.
- Never publish a personal link in a page, a commit or a shared document.

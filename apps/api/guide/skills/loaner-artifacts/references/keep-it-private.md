# Put a password on a URL

Anyone with an artifact's URL can read it. When only some people should, ask for a password first. The same works on a
deployed app and on a shared port, and the app behind it needs no change.

1. **Lock it from the start:** publish_artifact with `password` (deploy_app and share_port take one too). It is then never
   open, not even for a moment. If the user gave you none, make up four unrelated words.
2. **Already online?** lock_url with its `name`. Without `password`, Loaner makes one up that is easy to read out, and
   shows it once.
3. **Give the user the URL and the password,** and say people should get them apart: the link in a message, the password
   some other way.

| Later | Call |
|---|---|
| what is online, and what is locked | list_urls |
| someone forgot it, or it got around | lock_url again: a new one, and everyone is asked again |
| anyone may see it now | unlock_url, when the user asks for it |

- A browser that gave it stays in for 30 days. After ten wrong tries in ten minutes it has to wait.
- People [invited](invite-people.md) to an artifact come in with their own links, and are never asked. Where people should
  write, their link is all they need; the password is for those who only look.
- A program sends it as a header: `curl -H 'x-loaner-password: …' <url>`. A webhook sender that can't set headers can't
  get in, so leave what it calls unlocked.
- One password for everyone says nothing about who someone is. If you need to know who wrote what, invite them by name.
- Everything behind it is readable to whoever gets in: still no keys or secrets in the page.
- Never write the password into the page, a commit or a shared document.

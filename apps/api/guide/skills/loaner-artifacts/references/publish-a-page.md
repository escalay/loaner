# Publish a page

1. **Write `index.html`** as a complete document: doctype, `<meta charset="utf-8">`, a viewport meta, a `<title>` of
   two to four words (it names the artifact), and the theme, unless the page has a look of its own:

   ```html
   <link rel="stylesheet" href="/_loaner/theme-1.css">
   ```

2. **Publish it** with publish_artifact: `files` holds `{ "path": "index.html", "content": "…" }` and anything it loads
   by relative path (`css/site.css`, `data/sales.csv`, `photo.jpg` with `encoding: "base64"`). Put data over about
   100 KB in a file of its own and `fetch('data/sales.csv')` it.
   - Leave `name` out: the URL is then random, and only people you give it to can find it. A name you choose can be
     guessed, so treat that page as public.
   - Private? Send `password` with it ([keep-it-private](keep-it-private.md)).
3. **Read the answer.** It has the `url`, the `version` and `warnings`. Fix each warning.
4. **Look at it** with look_at_artifact. It opens the page in a real browser, on a desktop and on a phone in dark, shows you
   both, and names script errors, blocked or missing files, and a page too wide for a phone. `as: "me"` looks as the
   owner, for what only invited people see. A page taller than 2,000 px: look again with `from`. The first look on a
   server answers 409 while its browser is built: try again in a few minutes.
5. **Give the user the URL** with one sentence on what the page is. An address with `localhost` opens only on the computer
   Loaner runs on: say so, before they send it to anyone.

**A folder on a computer** (a built site, pictures, a big dataset): upload_artifact answers one command that publishes it,
with no key. Run it where the folder is, and again after each change. For a site with a build step, build it first and send
the folder it made, with relative paths to its files.

## Change it

| Change | Call |
|---|---|
| some words, a colour, a number | edit_artifact: `name`, `baseVersion`, `edits` (`oldText` exactly as it is now, found once) |
| a whole file, or a new one | publish_artifact: `name`, `baseVersion` and only the files that changed; the others stay |
| drop a file | publish_artifact with `remove` |
| undo | list_artifact_versions, then restore_artifact with the version to go back to |

`baseVersion` is the version you last saw. A 409 says someone published since and which version is live: read_artifact,
make your change again on what is there now, and send that version. Never resend old content with the new number.

Read a page you didn't just write before changing it (read_artifact; `offset` and `limit` for a long one).

## What a page can do

| Works | Doesn't, and what to do |
|---|---|
| its own files by relative path, `data:` and `blob:` URLs | images and video from other sites: publish them as files |
| scripts and styles from cdn.jsdelivr.net, cdnjs.cloudflare.com, unpkg.com; any Google font, [from coollabs](design-a-page.md#fonts) | any other host, fonts.googleapis.com too: use one of these, or publish the file |
| `fetch` of its own files | calls to other sites' APIs: fetch the data yourself and publish it as a file |
| localStorage for one visitor's own settings; [saved data](save-data.md) for what others should see | writing with only the URL: people who write are [invited](invite-people.md) |
| links to other sites, downloads the page makes | forms that post elsewhere: handle `submit` in script |

Pin a library to an exact version (`https://cdn.jsdelivr.net/npm/d3@7.9.0`). Use one only when it does real work.
An open page that loads `/_loaner/loaner-1.js` moves to a new version by itself, or offers to when someone is typing.

Paths without an extension work: `/about` opens `about.html`, `/docs/` opens `docs/index.html`.

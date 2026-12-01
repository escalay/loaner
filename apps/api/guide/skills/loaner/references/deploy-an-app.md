# Deploy an app

For a web app or a repository someone should open at a URL: a Next.js, Astro, Vite, Hono or other Node app, or a
folder with an index.html. Loaner builds it on a machine of its own, starts it, keeps it running and serves it at a
URL of its name. Aim to finish without asking the user anything they didn't already tell you: read the code, decide,
deploy, check, then report.

1. **Find where the code is, and pick the way in:**

   | The code is… | Deploy it with |
   |---|---|
   | in a git repository you have the URL of | deploy_app with `git` (`ref` for a branch or tag, `path` for an app inside a monorepo, e.g. `apps/web`) |
   | in a private repository | the same, with `git.token`: a token that reads it (with a shell and `gh`, `gh auth token`); it is used for the clone and never kept |
   | in a folder on the computer you run on, with a shell | `npx loaner-sdk deploy <folder>` (the npm package `loaner-sdk`, whose command is `loaner`; below): it packs what git keeps, never `.env` files |
   | only in this conversation, or on one of your machines | write the files on a machine (write_files to `~/app/…`), then deploy_app with `machine` and `path` |

   The `loaner` command signs in by itself when `LOANER_URL` (the server's address, e.g. `https://loaner.example.com`) and `LOANER_API_KEY` are set. Its name is package.json's (`@shop/api` becomes `shop-api`) unless you give `--name`. Otherwise
   `npx loaner-sdk auth login <url>` opens the user's browser once to approve it (`--device` prints a code for any
   device; `--with-token` reads a key from stdin). That approval is the one step a person may have to take.
2. **Read the app before you deploy it**, so it doesn't fail on something you could have seen:
   - **What runs:** Next.js, Astro and Vite need nothing. Any other Node app needs a `"start"` script that listens on
     `$PORT` (3000 by default) on `$HOST` (`0.0.0.0`; both are set for it). Read its server file for a hard-coded
     port or `localhost`: change it to `process.env.PORT` and `process.env.HOST` (keeping the old values as the
     fallback for local runs), or, to leave the code alone, set that port in a loaner.json. A folder with only an
     `index.html` is served as it is.
   - **Anything else** gets a `loaner.json` at the app's top: `{"install": "…", "build": "…", "start": "…",
     "port": 8080}`, or `"static": "public"` for a built folder served as files. Every field is optional except
     `start` or `static`.
   - **Its package manager** comes from the lockfile in the app's folder: pnpm, bun or npm (`npm ci` with a
     package-lock, else `npm install`). A `yarn.lock` is ignored and npm installs instead. Node is 26.
   - **In a monorepo,** deploy the app's own folder (`path` for git, the folder for `loaner deploy`). The lockfile
     at the repository's top isn't in it, so it installs with `npm install`: fine for an app whose dependencies come
     from npm. One that depends on another package of the repository (`workspace:*`, a `file:` path) needs the whole
     repository: deploy its top with a loaner.json whose `build` and `start` work from there (e.g.
     `pnpm --filter web build`, `pnpm --filter web start`).
   - **Its environment:** look in `.env.example`, `.env.sample`, the README and `process.env.` uses. Pass every
     value it needs in `env` (build and start both get them). Use values the user gave you or ones you can see;
     ask only for secrets you can't find, all in one question. Never put a secret in a file you deploy.
   - **What it needs that Loaner doesn't host** (a database, a queue): it must reach one on the internet, by a URL
     in `env`. Say so if there is none.
3. **Name it and pick its kind.** The name is in its URL (`<name>-…`), so make it short and clear: the repository's
   or package's name, lowercase with dashes, 3 to 40 characters. `kind` "app" keeps it online until
   delete_deployment; a `preview` (the default over MCP) stops after 2 idle hours. Use "app" when the user wants it
   deployed, hosted or kept up, and a preview when they want a quick look or a branch to review. (`loaner deploy`
   makes an app; `--preview` makes a preview.)
4. **Deploy, and wait:** deploy_app answers at once; get_deployment with `wait` 25 until `status` is `ready` (its
   `url`) or `failed`. A build of a big app takes a few minutes: keep waiting, never deploy again to check on it.
5. **Failed:** `step` and `error` say where and why, with the end of that step's output; deployment_logs with `of`
   "build" shows each step's state and last lines (`lines` for more).

   | Step | Usual cause | Fix |
   |---|---|---|
   | `source` | wrong URL, `ref` or `path`; a private repository without `token` | correct it and deploy again |
   | `detect` | no package.json, index.html or loaner.json at the top of `path` | point `path` at the app, or add a loaner.json |
   | `install` | a lockfile out of date with package.json, or a package that needs another Node | update the lockfile, or set `install` in loaner.json (`npm install`) |
   | `build` | a variable the build reads is missing, a type or lint error | pass it in `env`, or fix the code |
   | `install` or `build`, killed (exit 137) | out of memory: image optimisation, a big bundle | deploy again with the `memoryMiB` the error names (`--memory` for `loaner deploy`) |
   | `start` | it listens on another port or on localhost, or crashes at start | listen on `$PORT` on `0.0.0.0`; deployment_logs `of` "app" says why it crashed |

   To fix a git repository you can't push to, make a machine from the `node` template, `git clone` it there, change
   it (or add the loaner.json), and deploy that folder with `machine` and `path`. Then deploy_app again with the
   same name.
6. **Check it before you say it works:** open the `url` (curl it, or fetch_port on its `machine` and `port`) and look
   for the page or answer you expect, not only a 200. deployment_logs with `of` "app" shows what the running app
   printed; read_output on the command it names reads on from there.
7. **Tell the user:** its URL, its name and kind, what you passed in `env` (names only), and what you changed in
   their code. A change later is deploy_app again with the same name: the version that serves keeps serving until
   the new one is ready, at the same URL. delete_deployment takes it down.

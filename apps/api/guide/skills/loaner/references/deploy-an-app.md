# Deploy an app

For a web app or a repository someone should open at a URL: a Next.js, Astro, Vite, Hono or other Node app, or a
folder with an index.html. Loaner builds it on a machine of its own, starts it, keeps it running and serves it at a
URL of its name. Aim to finish without asking the user anything they didn't already tell you: read the code, decide,
deploy, check, then report.

1. **Find where the code is, and pick the way in.** A folder the user already has is the first choice, even for a
   private repository: it needs no git token at all.

   | The code is… | Deploy it with |
   |---|---|
   | in a folder on the computer you or the user work on (a checked-out repository too) | deploy_app with `upload: true`; its answer has a link and one command (`npx -y loaner-sdk deploy <folder> --upload '<link>'`): run it where the folder is. It packs the folder as it is now, uncommitted files included, leaving out what `.gitignore` leaves out (never `.env` files or `node_modules`), sends it, waits and prints the URL. No key, no sign-in: the link is the key, for an hour, and takes the same command again after a fix |
   | the same, and the `loaner` command is signed in there | `npx loaner-sdk deploy <folder>` (the npm package `loaner-sdk`, whose command is `loaner`) |
   | in a public git repository you have the URL of | deploy_app with `git` (`ref` for a branch or tag, `path` for an app inside a monorepo, e.g. `apps/web`) |
   | in a private git repository that isn't on this computer | over HTTP, `git.token` with a token that reads it, put into the request inside the same command (`"token": "'"$(gh auth token)"'"`) so it never prints; it is used for the clone and never kept. Over MCP, ask the user to check it out, then upload the folder |
   | only in this conversation, or on one of your machines | write the files on a machine (write_files to `~/app/…`), then deploy_app with `machine` and `path` |

   **Never print a secret** (a git token, an API key, a `.env` value): no `gh auth token`, `cat .env` or `echo $KEY` on
   its own line, since whatever a command prints stays in the conversation. Read it into the command that uses it.
   The `loaner` command signs in with `LOANER_URL` (the server's address, e.g. `https://loaner.example.com`) and
   `LOANER_API_KEY`, or once with `npx loaner-sdk auth login <url>` (the user approves it in the browser; `--device`
   prints a code for any device). A deployment's name is package.json's (`@shop/api` becomes `shop-api`) unless you
   give `--name`.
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
     package-lock, else `npm install`). A `yarn.lock` is ignored and npm installs instead. Node is 26 unless
     the app pins another (`.nvmrc`, `.node-version`, `.tool-versions`, Volta, or `engines.node` that 26 doesn't
     satisfy): then that release is fetched, and the install log's first lines say which. A `pnpm-lock.yaml` older
     than 9.0 gets the pnpm that wrote it. Leave pins as they are; add one only when the app needs an older Node.
   - **In a monorepo,** deploy the app's own folder (`path` for git, the folder for `loaner deploy`). The lockfile
     at the repository's top isn't in it, so it installs with `npm install`: fine for an app whose dependencies come
     from npm. One that depends on another package of the repository (`workspace:*`, a `file:` path) needs the whole
     repository: deploy its top with a loaner.json whose `build` and `start` work from there (e.g.
     `pnpm --filter web build`, `pnpm --filter web start`).
   - **Its environment:** look in `.env.example`, `.env.sample`, the README and `process.env.` uses. Pass every
     value it needs in `env` (build and start both get them). Use values the user gave you or ones you can see;
     ask only for secrets you can't find, all in one question. Never put a secret in a file you deploy.
   - **What it must keep:** files it writes are gone at its next deploy. An app you are writing, or may change, can keep
     what it stores in a small document database with `data: true` (`--data`): `dataClient()` from `loaner-sdk/data` (the
     loaner-artifacts skill's save-data playbook has its calls). `db_query` and `db_write` reach it by the
     deployment's name, and deleting the deployment deletes it.
   - **What it needs that Loaner doesn't host** (PostgreSQL, a queue): it must reach one on the internet, by a URL
     in `env`. Say so if there is none.
3. **Name it and pick its kind.** The name is in its URL (`<name>-…`), so make it short and clear: the repository's
   or package's name, lowercase with dashes, 3 to 40 characters. `kind` "app" keeps it online until
   delete_deployment; a `preview` (the default over MCP) stops after 2 idle hours. Use "app" when the user wants it
   deployed, hosted or kept up, and a preview when they want a quick look or a branch to review. (`loaner deploy`
   makes an app; `--preview` makes a preview.)
Only some people should see it? Send `password` with the deploy (`--password` for `loaner deploy`): every visitor is
   asked for it first, from the first moment, and the app needs no change. lock_url adds one later, and the next
   deploys keep it. Leave it off what a webhook or another service calls, unless it can send `x-loaner-password`.
4. **Deploy, and wait:** deploy_app answers at once; get_deployment with `wait` 25 until `status` is `ready` (its
   `url`) or `failed`. A build of a big app takes a few minutes: keep waiting, never deploy again to check on it.
5. **Failed:** `step` and `error` say where and why, with the end of that step's output; deployment_logs with `of`
   "build" shows each step's state and last lines (`lines` for more).

   | Step | Usual cause | Fix |
   |---|---|---|
   | `source` | wrong URL, `ref` or `path`; a private repository without `token` | correct it and deploy again |
   | `detect` | no package.json, index.html or loaner.json at the top of `path` | point `path` at the app, or add a loaner.json |
   | `install` | a lockfile out of date with package.json, a package that needs another Node, or a Node pin no release matches | update the lockfile; pin the Node it needs in an `.nvmrc` (e.g. `20`); fix the pin the error names; or set `install` in loaner.json (`npm install`) |
   | `build` | a variable the build reads is missing, a type or lint error | pass it in `env`, or fix the code |
   | `install` or `build`, killed (exit 137) | out of memory: image optimisation, a big bundle | deploy again with the `memoryMiB` the error names (`--memory` for `loaner deploy`) |
   | `start` | it listens on another port or on localhost, or crashes at start | listen on `$PORT` on `0.0.0.0`; deployment_logs `of` "app" says why it crashed |

   To fix a git repository you can't push to, make a machine from the `node` template, `git clone` it there, change
   it (or add the loaner.json), and deploy that folder with `machine` and `path`. Then deploy_app again with the
   same name.
6. **Check it before you say it works:** open the `url` (curl it, or fetch_port on its `machine` and `port`) and look
   for the page or answer you expect, not only a 200; a site with its own `404.html` answers missing pages with it and a 404; one without (a single-page app) answers them with its home page, so its routes work. deployment_logs with `of` "app" shows what the running app
   printed; read_output on the command it names reads on from there.
7. **Tell the user:** its URL, its name and kind, its password if it has one, what you passed in `env` (names only), and what you changed in
   their code. A change later is deploy_app again with the same name: the version that serves keeps serving until
   the new one is ready, at the same URL. delete_deployment takes it down.

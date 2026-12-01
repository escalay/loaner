# Deploy an app

For a web app someone should open at a URL, not just a server you check: a Next.js, Astro, Vite or Node app, or a
folder with an index.html. Loaner builds it on a machine of its own and keeps it served.

1. Put the app somewhere Loaner can take it from:
   - a git repository (deploy_app with `git`, and `ref` for a branch); or
   - a folder on one of your machines: write its files there (write_files, e.g. `~/app/package.json`,
     `~/app/src/...`), then deploy_app with `machine` and `path`.
2. Make it say how to run, if it isn't a framework Loaner knows: a `"start"` script in package.json that listens on
   `$PORT` on `0.0.0.0`, or a `loaner.json` with `start` (or `static` for a built folder), `build`, `port`.
   Next.js, Astro and Vite need nothing; a Vite app is served from its `dist/`, so no `allowedHosts` or `--host`.
3. Pick its kind: a `preview` (the default) stops after 2 idle hours; `kind` "app" keeps it online until
   delete_deployment. Either way it starts again by itself if it crashes.
4. deploy_app answers at once: get_deployment with `wait` 25 until `status` is `ready` (its `url`) or `failed`.
5. Failed: `step` and `error` say where and why, with the end of that step's output; deployment_logs with `of`
   "build" has each step's state and last lines. Fix the files and deploy_app again with the same name.
6. Served but misbehaving: deployment_logs with `of` "app" shows what the running app printed (`lines` for more);
   read_output on the command it names reads on from there.
7. A change: deploy_app again with the same name. The version that serves keeps serving until the new one is ready,
   then the same URL (its name is in it) serves the new one.
8. delete_deployment takes it down when it isn't wanted any more.

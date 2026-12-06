# Follow a long command

For anything that may take more than a few seconds: package installs, clones, builds, test suites.

1. create_machine (or reuse a running one: list_machines with status running).
2. run_command with the whole job as one command line, and flags that never ask questions:
   `sudo apt-get install -y python3 git && git clone --depth 1 https://github.com/expressjs/express && cd express && ls`.
   Set `timeoutSeconds` above how long it can take (default 600).
3. If it answers with an exit code, you are done: read `state` and `exitCode` (0 is success).
4. If it says it is still running, note its id and call get_command with `wait: 25`. Each call returns as soon as the
   command ends, or after 25 s (no call waits longer: proxies give up near 30 s), so a 3-minute build is about 8
   calls. Repeat until its status is not running. Tell the user how far it is from the output tail in between. A
   client that supports MCP tasks gets the answer when the command ends, with no calls in between. A running command
   keeps its machine from stopping idle, however long it takes.
5. When you need more than the tail: read_output from offset 0, then from each `nextOffset` until the end.
6. No new output for minutes? machine_stats says whether it is busy (a process near 100% CPU) or stuck (nothing
   busy). Stuck: signal_command stops it and everything it started; read its output to see where. Lost: read_console
   shows what the kernel said (an out-of-memory kill, for example).
7. For common tools (python, node, git, postgres…), install_app installs them the tested way instead of guessing packages.
8. Set-up that took minutes (installs, a toolchain): save_snapshot the machine once it works, and start the next
   machines with fromSnapshot. They are ready in about a second instead of installing again
   ([save-a-base-machine](save-a-base-machine.md)).

Mistakes agents make here: starting the same command again because the first one "didn't answer" (check
list_commands with state running instead); reading `status: done` as success without looking at `exitCode`; using
`timeoutSeconds: 0` for a job that should end.

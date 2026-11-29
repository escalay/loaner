# Follow a long command

For anything that may take more than a few seconds: package installs, clones, builds, test suites.

1. create_machine (or reuse a running one: list_machines with status running).
2. run_command with the whole job as one command line, and flags that never ask questions:
   `sudo apt-get install -y python3 git && git clone --depth 1 https://github.com/expressjs/express && cd express && ls`.
   Set `timeoutSeconds` above how long it can take (default 600).
3. If it answers with an exit code, you are done: read `state` and `exitCode` (0 is success).
4. If it says it is still running, note its id and call get_command with `wait: 25`. Each call returns as soon as the
   command ends, or after 25 s. Repeat until its status is not running. Tell the user how far it is from the output
   tail in between.
5. When you need more than the tail: read_output from offset 0, then from each `nextOffset` until the end.
6. If it hangs (no new output for minutes), signal_command stops it and everything it started; read its output to
   see where it stuck.

Mistakes agents make here: starting the same command again because the first one "didn't answer" (check
list_commands with state running instead); reading `status: done` as success without looking at `exitCode`; using
`timeoutSeconds: 0` for a job that should end.

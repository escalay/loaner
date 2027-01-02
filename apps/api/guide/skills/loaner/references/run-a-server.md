# Run a server

1. Write the server's files with write_file.
2. Start it with run_command, `timeoutSeconds: 0` (it runs until stopped) and `wait: 3`: you get its id back while it
   keeps running, plus its first output (a port, or an error).
   Example: `cd ~/app && python3 -m http.server 8000`.
3. wait_for_port with the machine and the port answers the moment it listens (up to 25 s). Not listening by then:
   read_output on its id says why (an error, or still installing); its hint says when it listens where fetch_port
   can't reach (bind it to 0.0.0.0).
4. fetch_port with the machine, the port and a path checks it answers, from outside the machine.
5. For someone outside to open it: share_port answers a public URL. Send `password` with it, or lock_url later, when only
   some people should get in. unshare_port ends it.
6. Change files and fetch again; restart it by signal_command, then run_command again.
7. signal_command stops it (and its children) when you are done.

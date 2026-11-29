# Run a server

1. Write the server's files with write_file.
2. Start it with run_command, `timeoutSeconds: 0` (it runs until stopped) and `wait: 3`: you get its id back while it
   keeps running, plus its first output (a port, or an error).
   Example: `cd ~/app && python3 -m http.server 8000`.
3. fetch_port with the machine, the port and a path checks it answers, from outside the machine. "Nothing listens"
   means it has not started yet or crashed: read_output on its id says which.
4. Change files and fetch again; restart it by signal_command, then run_command again.
5. signal_command stops it (and its children) when you are done.

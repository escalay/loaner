# Try in parallel

Try several fixes or approaches at the same time instead of one after another, then keep the one that works.

## Steps

1. Get one machine to the starting point: the code, its tools installed, the failing test reproduced.
2. fork_machine with that machine and `count` (one per idea, up to the free slots) and a `name`: copies named
   `<name>-1` … appear in about a second, each with the same files and running processes.
3. On each copy, make one change (edit_file) and run the check (run_command, or run_script for several steps). Start
   them all before waiting on any: each is a separate command you follow with get_command.
4. Compare: the copy whose check exited 0 is the answer. Note its change (read_file, or git diff in it).
5. delete_machine every copy you don't keep, and the source if you are done.

A machine whose `capabilities.fork` is `memory` copies its running processes too; `files` copies only its files
(start the servers again on each copy); `none` can't fork (a 409): make the copies with create_machine instead.

A 429 means the copies don't fit: its detail says how many do. Ask for fewer, or delete machines you no longer need.

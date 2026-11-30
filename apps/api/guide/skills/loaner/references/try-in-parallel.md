# Try in parallel

Try several fixes or approaches at the same time instead of one after another, then keep the one that works.

## Steps

1. Get one machine to the starting point: the code, its tools installed, the failing test reproduced.
2. fork_machine with that machine, a `name`, and `commands`: one shell command per idea, each making its change and
   running the check (`sed -i 's/a - b/a + b/' calc.py && python3 -m unittest`), with `cwd` where they run. One copy
   per command appears in about a second and runs it; the answer has each copy's exit code and the end of its output.
   For changes too big for one command, fork with `count` instead, then edit_file and run_command on each copy.
3. Compare: the copy whose command exited 0 is the answer. Note its change (read_file, or git diff in it).
4. delete_machine every copy you don't keep (list_machines with `forkedFrom` and status=running lists them), and the
   source if you are done.

A machine whose `capabilities.fork` is `memory` copies its running processes too; `files` copies only its files
(start the servers again on each copy); `none` can't fork (a 409): make the copies with create_machine instead.

A 429 means the copies don't fit: its detail says how many do. Ask for fewer, or delete machines you no longer need.

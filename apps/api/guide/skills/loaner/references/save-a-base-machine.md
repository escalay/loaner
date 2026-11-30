# Save a base machine

When every task starts by installing the same tools, install them once and start copies.

1. create_machine, then run_command for the setup (for example
   `sudo apt-get install -y python3 python3-pip git curl`), followed by get_command until it exited 0.
2. Make sure nothing still runs on it (list_commands with the machine and state running), then save_snapshot with a
   name that says what is in it.
3. From then on, create_machine with `fromSnapshot` gives a machine with all of it already installed, in well under a
   second. Each copy is separate: changes in one never reach the others or the snapshot.
4. list_snapshots shows what you saved; delete_snapshot removes one.

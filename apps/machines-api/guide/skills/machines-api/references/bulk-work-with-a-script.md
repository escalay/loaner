# Bulk work with a script

Do many steps, or the same step for many things, in one call instead of dozens of run_command calls.

## Steps

1. Write the whole job as one script: a loop over files, a list of packages, setup then build then test. Print a line
   per item so the output says how far it got.
2. run_script with `script` (bash by default; `interpreter` sh, node or python3 once installed) and any `args`.
   bash stops at the first failing line (`failFast`, on by default); pass `failFast: false` to run every step and
   report failures yourself.
3. It answers like run_command: the exit code and output when it ends within `wait`, otherwise its id. Follow a long
   one with get_command (wait 25) and read_output from the offset you have.
4. When it fails, `output.errorLines` point at the lines that look like the reason, each with its byte offset:
   read_output from there reads around it.

The script is saved on the machine (its path is in `cmd`): read_file shows exactly what ran.

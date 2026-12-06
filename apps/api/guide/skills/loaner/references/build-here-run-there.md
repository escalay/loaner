# Build here, run there

Build on one machine and use the result on another: compile on a fast container, then run or mount it on a wasm
machine (its own kernel, FUSE), or the reverse.

## Steps

1. list_runtimes. Note each runtime's arch (`x86_64` or `aarch64`), whether it has its own kernel, and FUSE. A
   program runs only on the arch it was built for.
2. create_machine for the build, on the runtime with native speed (usually container), and one for running it, on
   the runtime that has what it needs (FUSE, its own kernel: wasm). Name both: every tool takes a running machine's
   name where it asks for `machine`.
3. Build. When the two archs differ, build for the target's: Rust `--target aarch64-unknown-linux-gnu` with
   `gcc-aarch64-linux-gnu`, Go `GOARCH=arm64`, C with the cross compiler. Follow the build with get_command until it
   ends.
4. copy_files with `machine` the target, `from` the build machine (its id or name), `path` the output (a binary or a
   folder) and `dest` where it goes. Nothing goes public and nothing passes through you; up to 50 MB packed.
5. On the target: chmod +x if needed, run it, check `uname -m` matches what you built for. A FUSE program run as
   the machine's user mounts without `allow_other` (bindfs: `--no-allow-other`; others: leave out `-o allow_other`):
   `/etc/fuse.conf` doesn't allow it, and only you read the mount anyway.
6. delete_machine the build machine when you have what you need, or save_snapshot it to build again later.

A 413 means the output is over 50 MB packed: copy its parts one by one, or build on the target machine instead
(slower, but no copy). A program that fails with "Exec format error" was built for the other arch.

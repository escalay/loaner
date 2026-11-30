# Benchmarks

What an agent does most, timed through the TypeScript SDK on a running Loaner: make a container machine, run a
command in it, write a file to it, and fork it into five copies. Each step ran 20 times after one untimed warm-up round
(which builds the machine images); the tables give the median (p50) and the slowest one in twenty (p95). Every machine
was deleted after its round.

## On a workstation

An Apple M4 Max (16 CPUs given to OrbStack), Loaner 0.3.0 from `ghcr.io/escalay/loaner:0.3.0`, called on localhost.

| Step | p50 | p95 |
|---|---|---|
| Make a machine | 213 ms | 897 ms |
| Run a command (`echo ok`, output back) | 91 ms | 396 ms |
| Write a 1 KB file | 18 ms | 31 ms |
| Fork into 5 copies, all running | 768 ms | 1.3 s |

## On a small VPS

A cloud VPS with 4 shared vCPUs (AMD EPYC, 2.0 GHz), 8 GB RAM, sharing the box with another app; Loaner 0.3.0 on
Coolify, called from a container on the same box.

| Step | p50 | p95 |
|---|---|---|
| Make a machine | 1.3 s | 3.2 s |
| Run a command | 574 ms | 3.1 s |
| Write a 1 KB file | 170 ms | 548 ms |
| Fork into 5 copies, all running | 4.0 s | 22.6 s |

Repeated runs on this box swing a lot: across four more runs of the same version, the median machine took between
1.3 and 1.9 s. Read the VPS numbers as a range, not a point.

### Where the time goes

The same Docker calls, run straight on Loaner's engine on this box with no Loaner in between, take about what the
steps above take: starting a container 0.9 to 1.3 s, an exec 0.3 to 0.7 s, a commit (the heart of a fork) 1.4 to
5.4 s. The CPU was idle with no steal. The disk was the cost: it streams at 413 MB/s, but every synced 4 KB write
takes 6.3 ms, where a local NVMe disk takes well under 1 ms, and Docker syncs on every container it makes or commits.

### Wasm machines on the same box

| Step (`runtime: "wasm"`, 10 runs) | p50 | p95 |
|---|---|---|
| Make a machine | 1.2 s | 1.9 s |
| Run a command | 136 ms | 317 ms |
| Write a 1 KB file | 70 ms | 193 ms |
| Fork into 5 copies, all running | 2.5 s | 6.4 s |

A wasm machine never touches Docker or the disk: commands and forks are several times faster on this box, at the cost
of slower compute inside the machine (it runs Linux compiled to WebAssembly).

### Warm machines

`WARM_MACHINES=2` keeps two machines booted ahead. With creates spaced the way an agent makes them (one, then a pause),
making a machine on this box took:

| `WARM_MACHINES` | p50 | p95 |
|---|---|---|
| 0 | 1.2 s | 8.4 s |
| 2 | 51 ms | 972 ms |

A burst of creates larger than the warm set boots the rest as usual: the benchmark above, which deletes its six
machines and makes the next at once, sees no difference.

## Choosing a server

- **The disk's sync time matters more than its speed or the core count.** Container machines are made, forked and
  saved through Docker, which waits on the disk for each. A local NVMe disk (dedicated servers, most bare-metal hosts)
  makes these several times faster than a network or shared VPS disk. `dd if=/dev/zero of=t bs=4k count=500
  oflag=dsync` shows it: under a second is good, the VPS above took 3.2 s.
- **Keep machines warm** (`WARM_MACHINES`) when agents make machines one at a time: they get one in tens of
  milliseconds. Each costs its memory while it waits.
- **Use wasm machines on a small box** when agents mostly run commands, edit files and fork, and compute little.
- **Keep machines rather than make them** where you can: a machine is reused across commands, and a snapshot or
  template (`fromSnapshot`, `template`) starts with everything installed.
- Loaner's own database writes no longer wait for the disk (WAL mode, from the release after 0.3.0); on a slow disk that saved 12 ms
  per write in isolation, too little to show against Docker's time above.

## Run it yourself

```sh
npm install loaner-sdk
curl -fsSLO https://raw.githubusercontent.com/escalay/loaner/main/scripts/bench.ts
LOANER_URL=https://loaner.example.com LOANER_KEY=… RUNS=20 FORKS=5 node bench.ts
```

It needs room for `FORKS + 1` machines at once (`MAX_MACHINES`), and it prints the same table for your server.
Measured on 2026-11-30.

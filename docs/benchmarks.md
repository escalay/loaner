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

**A fork is one commit and one boot.** Its `machine.forked` event says where its time went (0.7.0 on), so a fork was
timed again on a 4 vCPU / 8 GB VPS (Loaner 0.7.0, 2026-12-01): saving the source took 1.4 to 2 s, and its copies
boot from that image at the same time, one copy in 1.1 to 1.4 s and each of five in 1.6 to 2 s. Copying five
costs about half a second more than copying one, so Loaner adds no queue; the rest is Docker's commit and start on
that disk. Five copies took 4.9 s at the median and 8.3 s at p95 there, called from another continent.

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

## How far one box goes

On 2026-11-30 a throwaway Loaner (main as of that day) ran on the same VPS beside the live one, held to **3 vCPU and
3 GB with no swap**, while a watchdog on the host sampled memory pressure and the health of the box's other services
every 5 s and stopped each run at the first sign of strain. Nothing failed in the container runs, and the other
services answered in 1 to 17 ms throughout. `scripts/stress.ts`, `scripts/stress-agents.ts` and
`scripts/stress-watchdog.sh` are the whole setup.

**Waiting machines are cheap.** 250 container machines, made five at a time and kept, used 71% of the 3 GB (about
8.5 MB each); a batch of five took 1.6 to 2.7 s from the first to the last, with no slowdown as the count grew. 250
was the run's limit, not the box's. Wasm machines made fresh hold about 75 MB each: 40 filled the 3 GB.

**Agents doing data work share the CPU.** Each simulated agent ran the way a coding agent uses a sandbox for data, with
1 to 4 s of thinking between steps: a machine from a template with pandas, DuckDB and matplotlib, a 50,000-row orders
file uploaded, an analysis written and run (SQL, a pivot, a chart, an HTML report), the report read, the script edited
to ask one more question and run again, the report served and fetched with its chart, and one session in four forked
into three copies that each sliced the data another way.

| Step, p50 / p95 | 5 agents at once | 10 | 20 |
|---|---|---|---|
| Make a machine from the template | 1.7 / 2.2 s | 1.6 / 3.1 s | 5.6 / 6.6 s |
| Upload the dataset | 0.4 / 0.6 s | 0.4 / 1.1 s | 1.3 / 1.9 s |
| Run the analysis | 6.7 / 8.8 s | 12.5 / 21.4 s | 27.1 / 33.0 s |
| Edit the script, read the report | under 1 s | 1 to 2 s | 1.5 to 2.5 s |
| Serve the report, fetch it and its chart | under 2 s | about 2 s | under 3.5 s |
| Steps failed | 0 of 169 | 0 of 233 | 0 of 246 |

The analysis slows in step with the number of agents running one at the same moment: three cores shared. The steps
around it stay quick. At 20 agents the 3 GB came under memory pressure (each busy pandas process holds about 150 MB),
which ended the run. (The three-way fork took 72 to 149 s, almost all of it one copy drawing a chart of 4,000
customers; that slice is the test's, not Loaner's.)

**Wasm machines from a template held several copies of it.** Each machine made from a wasm template (or forked from a
wasm machine) kept copies of the saved memory on the server for its whole life, besides the one it runs in: two
agents and one fork filled the 3 GB. Since 0.7.0 it keeps one: a machine from a template that saved 226 MiB takes
about 480 MB of the server, where it took 1,160 MB before (Linux, Node 26, 2026-12-01). Since 0.8.2 the machine's
worker lets go of that one too once the machine is running: three machines from a 512 MiB template holding 64 MiB of
data took 97 MiB each, where they took 185 MiB (Linux, Node 26, 2026-12-02). Installing pandas, matplotlib and DuckDB into a wasm template had not finished
after 95 minutes on this box, where a wasm machine runs on one emulated core; plain Python built in 4 minutes, and
its analysis took 9.3 s where a container takes well under one. Data work belongs on container machines.

## Choosing a server

- **The disk's sync time matters more than its speed or the core count.** Container machines are made, forked and
  saved through Docker, which waits on the disk for each. A local NVMe disk (dedicated servers, most bare-metal hosts)
  makes these several times faster than a network or shared VPS disk. `dd if=/dev/zero of=t bs=4k count=500
  oflag=dsync` shows it: under a second is good, the VPS above took 3.2 s.
- **Keep machines warm** (`WARM_MACHINES`, 10 in the release's compose file) when agents make machines one at a time:
  they get one in tens of milliseconds. Each costs its memory while it waits.
- **Set `MAX_MACHINES` from the box, not from caution.** On 3 vCPU and 3 GB: hundreds of waiting container machines,
  and 10 to 15 agents doing data work at once (about 3 per vCPU and 150 MB each while they compute) before the work
  itself slows past 20 s.
- **Use wasm machines on a small box** when agents mostly run commands, edit files and fork, and compute little. A
  machine made from a wasm template costs the server about what the template saved (its install's files live in
  memory), whatever its `memoryMiB`.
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

To find your box's limits, run `scripts/stress.ts` (machines held, the same job on more of them at once, bursts) and
`scripts/stress-agents.ts` (agents doing data work, rising until something strains) against a Loaner given its own
memory and CPU caps, with `scripts/stress-watchdog.sh` on the host to stop them when memory pressure shows or a
neighbour slows down. Each header says what it reads. Measured on 2026-11-30.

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

A container machine's fork copies its files (`docker commit`), so forks follow the disk: on a small shared VPS disk the
slowest one in twenty took 22 seconds. Give Loaner a fast local disk and a few dedicated cores if your agents fork
often, or use wasm machines (`runtime: "wasm"`), whose forks copy running memory instead.

## Run it yourself

```sh
npm install loaner-sdk
curl -fsSLO https://raw.githubusercontent.com/escalay/loaner/main/scripts/bench.ts
LOANER_URL=https://loaner.example.com LOANER_KEY=… RUNS=20 FORKS=5 node bench.ts
```

It needs room for `FORKS + 1` machines at once (`MAX_MACHINES`), and it prints the same table for your server.
Measured on 2026-11-30.

// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
// From pithings/unkernel web/src/stats.ts (the snippet and its pure parsers, unchanged): one guest read of /proc
// with shell builtins only, and the numbers two reads in a row give. Re-copy it after an upstream pull.

/** How often a sample is taken, in ms, while a full user (the Overview) is mounted. */
export const INTERVAL = 2000;
/** How often a light sample is taken, in ms, while only light users (the top bar) are. */
export const LITE_INTERVAL = 5000;
/** Samples kept: three minutes. */
export const RING = 90;
/** df runs every this many samples (and on the first). */
export const DF_EVERY = 15;
/** The guest's page size: the wasm kernel has 4 KiB pages only (arch/wasm Kconfig). */
const PAGE = 4096;
/** Two samples further apart than this (ms: the page was hidden, the window closed) give no rates. */
export const GAP = INTERVAL * 5;

/**
 * Prints the sections the parsers read, each after a line `@name`. $1 = df:
 * df too; $2 = lite: only stat, mem, load, up and net. Builtins only, so it is cheap in the guest and reads nothing from
 * the distro image; a file that cannot be read leaves its section empty.
 */
export const STATS_SH = [
	"w=$1 l=$2",
	"p() { while IFS= read -r l; do printf '%s\\n' \"$l\"; done; }",
	"echo @stat",
	"while IFS= read -r l; do case $l in cpu*|ctxt*|procs_r*) printf '%s\\n' \"$l\";; esac; done 2>/dev/null </proc/stat",
	"echo @mem",
	"while IFS= read -r l; do case $l in Mem*|Buffers:*|Cached:*|Swap[TF]*|Shmem:*|SReclaimable:*) printf '%s\\n' \"$l\";; esac; done 2>/dev/null </proc/meminfo",
	"echo @load",
	"p 2>/dev/null </proc/loadavg",
	"echo @up",
	"p 2>/dev/null </proc/uptime",
	"echo @net",
	"p 2>/dev/null </proc/net/dev",
	"[ \"$l\" = lite ] && exit 0",
	"echo @rel",
	"p 2>/dev/null </proc/sys/kernel/osrelease",
	"echo @if",
	"for f in /sys/class/net/*/operstate; do read -r s 2>/dev/null <\"$f\" && { f=${f%/operstate}; printf '%s %s\\n' \"${f##*/}\" \"$s\"; }; done",
	"echo @ps",
	// pid, utime+stime (ticks), rss (pages), comm; not kernel threads (kthreadd, pid 2, and its children), nor this shell.
	"for d in /proc/[0-9]*; do i=${d#/proc/}; [ \"$i\" = \"$$\" ] && continue; read -r s 2>/dev/null <\"$d/stat\" || continue; " +
		"c=${s#*\\(}; c=${c%\\)*}; set -- ${s##*\\) }; { [ \"$i\" = 2 ] || [ \"$2\" = 2 ]; } && continue; " +
		"printf '%s %s %s %s\\n' \"$i\" \"$(( ${12} + ${13} ))\" \"${22}\" \"$c\"; done",
	"if [ \"$w\" = df ]; then echo @df; df -kP / /data 2>/dev/null; fi",
	":",
].join("\n");

// ---- parsing (pure) ----------------------------------------------------------

export interface CpuTimes { busy: number; total: number }
export interface ProcStat { all: CpuTimes; cpus: CpuTimes[]; ctxt: number | null; running: number | null }
/** /proc/meminfo, in bytes (null: not listed). */
export interface MemInfo {
	total: number; free: number; available: number; buffers: number; cached: number;
	shmem: number; reclaimable: number; swapTotal: number; swapFree: number;
}
export interface LoadAvg { one: number; five: number; fifteen: number; running: number; tasks: number }
export interface NetDev { name: string; rx: number; tx: number }
export interface Proc { pid: number; ticks: number; rss: number; comm: string }
export interface DfRow { fs: string; size: number; used: number; avail: number; mount: string }

/** What one run of STATS_SH printed. */
export interface Raw {
	stat: ProcStat | null;
	mem: MemInfo | null;
	load: LoadAvg | null;
	/** Seconds since the guest booted. */
	uptime: number | null;
	release: string;
	net: NetDev[];
	/** Interface name: operstate (up, down, unknown). */
	ifs: Record<string, string>;
	procs: Proc[];
	/** null: df did not run this time. */
	df: DfRow[] | null;
}

/** The snippet's output by section. */
export function sections(text: string): Record<string, string[]> {
	const out: Record<string, string[]> = {};
	let cur: string[] | null = null;
	for (const line of text.split("\n")) {
		if (/^@[a-z]+$/.test(line)) { cur = out[line.slice(1)] = []; continue; }
		if (cur && line.trim()) cur.push(line);
	}
	return out;
}

const nums = (s: string): number[] => s.trim().split(/\s+/).map(Number);

/** /proc/stat's cpu lines: busy and total jiffies (user..steal; guest time is already in user and nice). */
export function parseStat(lines: string[]): ProcStat | null {
	let all: CpuTimes | null = null, ctxt: number | null = null, running: number | null = null;
	const cpus: CpuTimes[] = [];
	for (const l of lines) {
		const m = /^(cpu\d*)\s+(.*)$/.exec(l);
		if (m) {
			const f = nums(m[2]!).slice(0, 8).map((n) => (Number.isFinite(n) ? n : 0));
			const total = f.reduce((a, b) => a + b, 0), idle = (f[3] ?? 0) + (f[4] ?? 0);
			const t = { busy: total - idle, total };
			if (m[1] === "cpu") all = t;
			else cpus[Number(m[1]!.slice(3))] = t;
			continue;
		}
		const k = /^(ctxt|procs_running)\s+(\d+)/.exec(l);
		if (k) (k[1] === "ctxt" ? (ctxt = Number(k[2])) : (running = Number(k[2])));
	}
	return all ? { all, cpus: cpus.filter(Boolean), ctxt, running } : null;
}

export function parseMeminfo(lines: string[]): MemInfo | null {
	const kv: Record<string, number> = {};
	for (const l of lines) {
		const m = /^(\w+):\s+(\d+)(?:\s+kB)?/.exec(l);
		if (m) kv[m[1]!] = Number(m[2]) * 1024;
	}
	if (!kv.MemTotal) return null;
	const free = kv.MemFree ?? 0, buffers = kv.Buffers ?? 0, cached = kv.Cached ?? 0, reclaimable = kv.SReclaimable ?? 0;
	return {
		total: kv.MemTotal, free, buffers, cached, reclaimable, shmem: kv.Shmem ?? 0,
		// Kernels since 3.14 list MemAvailable; the estimate free + cache stands in for an older one.
		available: kv.MemAvailable ?? free + buffers + cached + reclaimable,
		swapTotal: kv.SwapTotal ?? 0, swapFree: kv.SwapFree ?? 0,
	};
}

export function parseLoadavg(line: string | undefined): LoadAvg | null {
	const m = /^([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+(\d+)\/(\d+)/.exec(line?.trim() ?? "");
	return m ? { one: +m[1]!, five: +m[2]!, fifteen: +m[3]!, running: +m[4]!, tasks: +m[5]! } : null;
}

export function parseUptime(line: string | undefined): number | null {
	const n = Number.parseFloat(line ?? "");
	return Number.isFinite(n) ? n : null;
}

/** /proc/net/dev: bytes received and sent per interface (its two header lines have a |). */
export function parseNetDev(lines: string[]): NetDev[] {
	const out: NetDev[] = [];
	for (const l of lines) {
		const i = l.indexOf(":");
		if (i < 0 || l.includes("|")) continue;
		const f = nums(l.slice(i + 1));
		if (f.length >= 9 && Number.isFinite(f[0]) && Number.isFinite(f[8])) out.push({ name: l.slice(0, i).trim(), rx: f[0]!, tx: f[8]! });
	}
	return out;
}

export function parseIfs(lines: string[]): Record<string, string> {
	const out: Record<string, string> = {};
	for (const l of lines) {
		const [name, state] = l.trim().split(/\s+/);
		if (name && state) out[name] = state;
	}
	return out;
}

/** The snippet's process lines: pid, ticks, rss in pages, comm (which may hold spaces). */
export function parsePs(lines: string[]): Proc[] {
	const out: Proc[] = [];
	for (const l of lines) {
		const m = /^(\d+) (\d+) (\d+) (.*)$/.exec(l);
		if (m) out.push({ pid: +m[1]!, ticks: +m[2]!, rss: +m[3]! * PAGE, comm: m[4]! });
	}
	return out;
}

/** df -kP: size, used and available in bytes per file system (repeats of one mount once). */
export function parseDf(lines: string[]): DfRow[] {
	const out: DfRow[] = [];
	for (const l of lines) {
		const m = /^(\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+\S+\s+(\/.*)$/.exec(l);
		if (!m || out.some((r) => r.mount === m[5])) continue;
		out.push({ fs: m[1]!, size: +m[2]! * 1024, used: +m[3]! * 1024, avail: +m[4]! * 1024, mount: m[5]! });
	}
	return out;
}

export function parseSample(text: string): Raw {
	const s = sections(text);
	return {
		stat: parseStat(s.stat ?? []),
		mem: parseMeminfo(s.mem ?? []),
		load: parseLoadavg(s.load?.[0]),
		uptime: parseUptime(s.up?.[0]),
		release: s.rel?.[0]?.trim() ?? "",
		net: parseNetDev(s.net ?? []),
		ifs: parseIfs(s.if ?? []),
		procs: parsePs(s.ps ?? []),
		df: s.df ? parseDf(s.df) : null,
	};
}

/** A process with its share of one CPU since the last sample (0 to 1 per CPU, null on the first sample it is in). */
export interface TopProc { pid: number; comm: string; cpu: number | null; rss: number }

/** What two reads in a row give: shares of the CPUs and rates. */
export interface Derived {
	/** Share of all CPUs busy, 0 to 1. */
	cpu: number | null;
	cpus: number[] | null;
	/** Bytes per second, all interfaces but lo. */
	rx: number | null;
	tx: number | null;
	/** Guest context switches per second. */
	ctxt: number | null;
	/** Every user process of a full read, the busiest first (then by memory); empty for a light read. */
	procs: TopProc[];
}

const share = (a: CpuTimes, b: CpuTimes) => (b.total > a.total ? Math.min(1, Math.max(0, (b.busy - a.busy) / (b.total - a.total))) : null);
const netSum = (r: Raw) => r.net.filter((n) => n.name !== "lo").reduce((a, n) => ({ rx: a.rx + n.rx, tx: a.tx + n.tx }), { rx: 0, tx: 0 });

/**
 * Deltas between two reads; `dt` is the wall time between them in seconds,
 * used where the guest's own uptime does not say (it is the better clock:
 * the read's latency does not skew it).
 */
export function derive(prev: Raw | null, cur: Raw, dt: number): Derived {
	const d: Derived = { cpu: null, cpus: null, rx: null, tx: null, ctxt: null, procs: [] };
	const secs = prev?.uptime != null && cur.uptime != null && cur.uptime > prev.uptime ? cur.uptime - prev.uptime : dt;
	const ps = prev?.stat, cs = cur.stat;
	if (ps && cs) {
		d.cpu = share(ps.all, cs.all);
		if (cs.cpus.length > 1 && ps.cpus.length === cs.cpus.length) d.cpus = cs.cpus.map((c, i) => share(ps.cpus[i]!, c) ?? 0);
		if (ps.ctxt != null && cs.ctxt != null && secs > 0) d.ctxt = Math.max(0, (cs.ctxt - ps.ctxt) / secs);
	}
	if (prev && secs > 0 && cur.net.length && prev.net.length) {
		const a = netSum(prev), b = netSum(cur);
		if (b.rx >= a.rx && b.tx >= a.tx) { d.rx = (b.rx - a.rx) / secs; d.tx = (b.tx - a.tx) / secs; }
	}
	// A process's ticks against one CPU's jiffies over the same span (the cpu line sums every CPU's).
	const n = Math.max(1, cs?.cpus.length ?? 1);
	const span = ps && cs ? (cs.all.total - ps.all.total) / n : 0;
	const before = new Map(prev?.procs.map((p) => [p.pid, p.ticks]));
	const top = cur.procs.map((p): TopProc => {
		const was = before.get(p.pid);
		return { pid: p.pid, comm: p.comm, rss: p.rss, cpu: was != null && span > 0 ? Math.max(0, (p.ticks - was) / span) : null };
	});
	top.sort((a, b) => (b.cpu ?? -1) - (a.cpu ?? -1) || b.rss - a.rss);
	d.procs = top;
	return d;
}

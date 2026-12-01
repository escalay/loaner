/**
 * A folder as the tar.gz a deployment takes: its files at the top. Inside a git repository it holds what git would
 * (tracked and untracked files, not ignored ones); elsewhere everything but `node_modules` and `.git`. `.env` files are
 * always left out: secrets go in a deployment's `env`.
 */
import { execFile } from "node:child_process";
import { lstat, readdir, readFile, readlink } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";

/** The most a deployment upload may be, gzipped. */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const BLOCK = 512;
const left = (path: string) =>
  path
    .split("/")
    .some((part) => part === "node_modules" || part === ".git" || part.startsWith(".env"));

/** The files git would keep, relative to the folder; undefined when it isn't in a repository or git is missing. */
const gitFiles = async (folder: string) => {
  try {
    const { stdout } = await promisify(execFile)(
      "git",
      ["ls-files", "-co", "--exclude-standard", "-z"],
      {
        cwd: folder,
        maxBuffer: 256 * 1024 * 1024,
      },
    );
    return stdout.split("\0").filter(Boolean);
  } catch {
    return undefined;
  }
};

const walk = async (folder: string, under = folder): Promise<string[]> => {
  const found: string[] = [];
  for (const entry of await readdir(under, { withFileTypes: true })) {
    const path = join(under, entry.name);
    const name = relative(folder, path).split(sep).join("/");
    if (left(name)) continue;
    if (entry.isDirectory()) found.push(...(await walk(folder, path)));
    else found.push(name);
  }
  return found;
};

/** The paths that go in, relative to the folder and sorted. */
export const filesOf = async (folder: string) =>
  ((await gitFiles(folder)) ?? (await walk(folder))).filter((path) => !left(path)).sort();

const encoder = new TextEncoder();
const field = (block: Uint8Array, at: number, length: number, text: string) =>
  block.set(encoder.encode(text).subarray(0, length), at);
const octal = (block: Uint8Array, at: number, length: number, value: number) =>
  field(block, at, length, `${value.toString(8).padStart(length - 1, "0")}\0`);

/** A tar header: name, mode, size and type, with its checksum. */
const header = (name: string, { mode, size, mtime, type, link = "" }: Entry) => {
  const block = new Uint8Array(BLOCK);
  field(block, 0, 100, name);
  octal(block, 100, 8, mode);
  octal(block, 108, 8, 0);
  octal(block, 116, 8, 0);
  octal(block, 124, 12, size);
  octal(block, 136, 12, mtime);
  block.fill(0x20, 148, 156);
  field(block, 156, 1, type);
  field(block, 157, 100, link);
  field(block, 257, 8, "ustar\u000000");
  const sum = block.reduce((total, byte) => total + byte, 0);
  field(block, 148, 8, `${sum.toString(8).padStart(6, "0")}\0 `);
  return block;
};

interface Entry {
  mode: number;
  size: number;
  mtime: number;
  type: string;
  link?: string;
}

/** A pax record (`<length> <key>=<value>\n`), its length counting itself. */
const paxRecord = (key: string, value: string) => {
  const body = encoder.encode(` ${key}=${value}\n`).length;
  let digits = String(body).length;
  while (String(body + digits).length !== digits) digits++;
  return `${body + digits} ${key}=${value}\n`;
};

const padded = (bytes: Uint8Array) => {
  const out = new Uint8Array(Math.ceil(bytes.length / BLOCK) * BLOCK);
  out.set(bytes);
  return out;
};

/** One file's blocks: a pax header first when its name or link doesn't fit ustar's 100 bytes. */
const entryBlocks = (name: string, entry: Entry, content: Uint8Array) => {
  const blocks: Uint8Array[] = [];
  const long = encoder.encode(name).length > 100 || encoder.encode(entry.link ?? "").length > 100;
  if (long) {
    const pax = encoder.encode(
      paxRecord("path", name) +
        (entry.link && encoder.encode(entry.link).length > 100
          ? paxRecord("linkpath", entry.link)
          : ""),
    );
    blocks.push(
      header("PaxHeader", { mode: 0o644, size: pax.length, mtime: entry.mtime, type: "x" }),
      padded(pax),
    );
  }
  blocks.push(header(name, entry));
  if (content.length) blocks.push(padded(content));
  return blocks;
};

/** The tar.gz of a folder, ready for a deployment's upload. Throws when it is over the upload limit. */
export const packFolder = async (folder: string) => {
  const blocks: Uint8Array[] = [];
  for (const name of await filesOf(folder)) {
    const path = join(folder, name);
    const stat = await lstat(path).catch(() => undefined);
    // Tracked by git but deleted here
    if (!stat) continue;
    const mtime = Math.floor(stat.mtimeMs / 1000);
    if (stat.isSymbolicLink())
      blocks.push(
        ...entryBlocks(
          name,
          { mode: 0o777, size: 0, mtime, type: "2", link: await readlink(path) },
          new Uint8Array(),
        ),
      );
    else if (stat.isFile()) {
      const content = new Uint8Array(await readFile(path));
      blocks.push(
        ...entryBlocks(
          name,
          { mode: stat.mode & 0o777, size: content.length, mtime, type: "0" },
          content,
        ),
      );
    }
  }
  blocks.push(new Uint8Array(BLOCK * 2));
  const tar = new Uint8Array(blocks.reduce((total, block) => total + block.length, 0));
  let at = 0;
  for (const block of blocks) {
    tar.set(block, at);
    at += block.length;
  }
  const gzipped = new Uint8Array(gzipSync(tar));
  if (gzipped.length > MAX_UPLOAD_BYTES)
    throw new Error(
      `${folder} packs to ${Math.ceil(gzipped.length / 1024 / 1024)} MB, over the ${MAX_UPLOAD_BYTES / 1024 / 1024} MB upload limit: leave build output and large assets out (.gitignore).`,
    );
  return gzipped;
};

/** A `LogFile` on Node's file system: appends as they come, reads at any position. Node only. */
import { closeSync, openSync, readSync, statSync, writeSync } from 'node:fs'
import type { LogFile } from './log.js'

/** A finished log's file, read on demand: it holds no file handle between reads. */
export const nodeLogFileReader = (path: string): LogFile => {
  const size = statSync(path).size
  return {
    size,
    append: () => {
      throw new Error('a finished log takes no more bytes')
    },
    read: async (position, length) => {
      const fd = openSync(path, 'r')
      try {
        const out = new Uint8Array(length)
        return out.subarray(0, length ? readSync(fd, out, 0, length, position) : 0)
      } finally {
        closeSync(fd)
      }
    },
  }
}

/** Opens (or creates) `path` for a log; an existing file's bytes count as already written. */
export const nodeLogFile = (path: string): LogFile & { close(): void } => {
  const fd = openSync(path, 'a+')
  let size = statSync(path).size
  return {
    get size() {
      return size
    },
    append: (bytes) => {
      writeSync(fd, bytes)
      size += bytes.length
    },
    read: async (position, length) => {
      const out = new Uint8Array(length)
      const n = length ? readSync(fd, out, 0, length, position) : 0
      return out.subarray(0, n)
    },
    close: () => closeSync(fd),
  }
}

/**
 * Makes bash print a dim `[#N exit S]` line before every prompt, so a reader of the
 * terminal's text knows when command N ended and with which status. The typed line
 * itself never contains `[#<digits> exit`, so it cannot be mistaken for a marker.
 */
export const SETUP_LINE =
  `__kwa_n=0; __kwa() { local s=$?; __kwa_n=$((__kwa_n+1)); printf '\\e[2m[#%d exit %d]\\e[0m\\n' "$__kwa_n" "$s"; }; ` +
  `PROMPT_COMMAND="__kwa\${PROMPT_COMMAND:+;$PROMPT_COMMAND}"; clear\n`

const OUTPUT_LIMIT = 8 * 1024

const markerAt = (lines: string[], n: number) => {
  const pattern = new RegExp(`^\\[#${n} exit (\\d+)\\]\\s*$`)
  for (let i = lines.length - 1; i >= 0; i--) {
    const match = pattern.exec(lines[i] ?? '')
    if (match) return { index: i, exitCode: Number(match[1]) }
  }
  return null
}

/**
 * Finds marker n in a terminal's text and returns what the command printed: the lines
 * between marker n-1 and marker n, minus the first one (the prompt and the typed command).
 */
export const findExit = (text: string, n: number) => {
  const lines = text.split('\n')
  const end = markerAt(lines, n)
  if (!end) return null
  const start = markerAt(lines.slice(0, end.index), n - 1)
  const body = lines.slice(start ? start.index + 2 : 0, end.index)
  while (body.length && body.at(-1)?.trim() === '') body.pop()
  const output = body.join('\n')
  return {
    exitCode: end.exitCode,
    output: output.length > OUTPUT_LIMIT ? `[first ${output.length - OUTPUT_LIMIT} bytes cut]\n${output.slice(-OUTPUT_LIMIT)}` : output,
  }
}

/** The highest marker number on screen, or 0. */
export const lastMarker = (text: string) => {
  let last = 0
  for (const match of text.matchAll(/^\[#(\d+) exit \d+\]\s*$/gm)) last = Math.max(last, Number(match[1]))
  return last
}

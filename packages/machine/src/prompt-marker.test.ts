import { describe, expect, it } from 'vitest'
import { findExit, lastMarker } from './prompt-marker.ts'

const screen = [
  '[#1 exit 0]',
  '~ ⇒ ls /etc | head -2',
  'adduser.conf',
  'alternatives',
  '[#2 exit 0]',
  '~ ⇒ false',
  '[#3 exit 1]',
  '~ ⇒ ',
].join('\n')

describe('findExit', () => {
  it('returns what a command printed and its exit code', () => {
    expect(findExit(screen, 2)).toEqual({ exitCode: 0, output: 'adduser.conf\nalternatives' })
  })

  it('reports a failing command with no output', () => {
    expect(findExit(screen, 3)).toEqual({ exitCode: 1, output: '' })
  })

  it('waits while the marker has not appeared', () => {
    expect(findExit(screen, 4)).toBeNull()
  })

  it('never mistakes the typed setup line for a marker', () => {
    const typed = `~ ⇒ __kwa() { printf '[#%d exit %d]' "$n" "$s"; }`
    expect(findExit(typed, 1)).toBeNull()
    expect(lastMarker(typed)).toBe(0)
  })

  it('keeps only the end of very long output', () => {
    const long = ['[#1 exit 0]', '~ ⇒ yes | head', ...Array(3000).fill('yyyyyyyy'), '[#2 exit 0]'].join('\n')
    const found = findExit(long, 2)!
    expect(found.output.length).toBeLessThan(9 * 1024)
    expect(found.output.startsWith('[first ')).toBe(true)
  })
})

describe('lastMarker', () => {
  it('finds the newest marker number', () => {
    expect(lastMarker(screen)).toBe(3)
  })
})

import { describe, expect, it } from 'vitest'
import { applyEdit, manyMatches, NO_MATCH, numbered, snippetsOf } from './edit.js'

const problemOf = (run: () => unknown) => {
  try {
    run()
  } catch (error) {
    return error as { code: string; options: { detail?: string } }
  }
  throw new Error('it did not refuse')
}

describe('editing text', () => {
  it('replaces text that is there once, and says where it landed', () => {
    const { content, changed } = applyEdit('a\nb\nc\n', { edits: [{ oldText: 'b', newText: 'B\nB2' }] })
    expect(content).toBe('a\nB\nB2\nc\n')
    expect(changed).toEqual([[2, 3]])
  })

  it('answers with the text editor tool’s own words when the text is missing or not unique', () => {
    expect(problemOf(() => applyEdit('abc', { edits: [{ oldText: 'x', newText: 'y' }] }))).toMatchObject({
      code: 'unprocessable',
      options: { detail: NO_MATCH },
    })
    const many = problemOf(() => applyEdit('a a a', { edits: [{ oldText: 'a', newText: 'b' }] }))
    expect(many.options.detail).toContain(manyMatches(3))
    expect(manyMatches(3)).toBe(
      'Error: Found 3 matches for replacement text. Please provide more context to make a unique match.',
    )
  })

  it('replaces every match with replaceAll, and applies several edits in order or none', () => {
    expect(applyEdit('a a a', { edits: [{ oldText: 'a', newText: 'b', replaceAll: true }] }).content).toBe('b b b')
    expect(
      applyEdit('one two', {
        edits: [
          { oldText: 'one', newText: '1' },
          { oldText: 'two', newText: '2' },
        ],
      }).content,
    ).toBe('1 2')
    const second = problemOf(() =>
      applyEdit('one two', {
        edits: [
          { oldText: 'one', newText: '1' },
          { oldText: 'three', newText: '3' },
        ],
      }),
    )
    expect(second.options.detail).toContain('(edit 2 of 2)')
  })

  it('inserts after a line, at the top with 0, and refuses past the end', () => {
    expect(applyEdit('a\nb\n', { insertAfterLine: 1, text: 'x' }).content).toBe('a\nx\nb\n')
    expect(applyEdit('a\nb\n', { insertAfterLine: 0, text: 'x' }).content).toBe('x\na\nb\n')
    expect(applyEdit('a\nb\n', { insertAfterLine: 2, text: 'x' }).content).toBe('a\nb\nx\n')
    expect(problemOf(() => applyEdit('a\nb\n', { insertAfterLine: 3, text: 'x' })).options.detail).toContain(
      'has 2 lines',
    )
  })

  it('shows the lines around a change, numbered like cat -n', () => {
    const content = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n')
    expect(snippetsOf(content, [[10, 10]])).toEqual([
      { startLine: 6, text: content.split('\n').slice(5, 14).join('\n') },
    ])
    expect(numbered('x\ny', 9)).toBe('     9\tx\n    10\ty')
  })
})

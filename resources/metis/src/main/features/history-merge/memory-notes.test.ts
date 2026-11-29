import { describe, expect, it } from 'vitest'
import { memoryNoteDocument, memoryNoteMatches, syncMemoryNotes, type MemoryNoteIo } from './memory-notes'

const id = 'ab'.repeat(16)
const item = { id, kind: 'preference', text: 'Use metric units' }

function io(names: string[], reads: Record<string, string | null> = {}): MemoryNoteIo & {
  written: string[]
  removed: string[]
} {
  const written: string[] = []
  const removed: string[] = []
  return {
    written,
    removed,
    list: async () => names,
    read: async (name) => (name in reads ? reads[name] : null),
    write: async (name) => {
      written.push(name)
    },
    remove: async (name) => {
      removed.push(name)
    }
  }
}

describe('memory brain notes', () => {
  it('writes a note and does not remove an ask file or a name that is not a memory note', async () => {
    const gate = io([`ask-c_${id}.md`, 'notes.md'])
    await syncMemoryNotes(gate, [item])
    expect(gate.written).toEqual([`memory-${id}.md`])
    expect(gate.removed).toEqual([])
    const doc = memoryNoteDocument(item)
    expect(doc).toContain('type: note')
    expect(doc).not.toContain('path')
  })

  it('leaves an unreadable note in place and skips a note that already matches', async () => {
    const name = `memory-${id}.md`
    const unreadable = io([name], { [name]: null })
    await syncMemoryNotes(unreadable, [item])
    expect(unreadable.written).toEqual([])
    const doc = memoryNoteDocument(item)!
    const same = io([name], { [name]: doc })
    await syncMemoryNotes(same, [item])
    expect(same.written).toEqual([])
    expect(memoryNoteMatches(doc, item)).toBe(true)
  })

  it('rewrites a changed note and removes a note whose memory is gone', async () => {
    const name = `memory-${id}.md`
    const gone = `memory-${'cd'.repeat(16)}.md`
    const gate = io([name, gone], { [name]: 'old', [gone]: null })
    await syncMemoryNotes(gate, [{ ...item, text: 'Use metric units now' }])
    expect(gate.written).toEqual([name])
    expect(gate.removed).toEqual([gone])
  })

  it('refuses an empty text, a bad id and an unknown kind', () => {
    expect(memoryNoteDocument({ ...item, text: '   ' })).toBeNull()
    expect(memoryNoteDocument({ ...item, id: 'nope' })).toBeNull()
    expect(memoryNoteDocument({ ...item, kind: 'secret' })).toBeNull()
  })
})

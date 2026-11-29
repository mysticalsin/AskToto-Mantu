import { describe, expect, it } from 'vitest'
import {
  askFileName,
  askHistoryDocument,
  askHistoryVerified,
  askSearchText,
  attachmentTopics,
  parseAskDocument,
  safeAttachmentName,
  type SavedAsk
} from './ask-document'

const id = `c_${'ab'.repeat(16)}`

function ask(over: Partial<SavedAsk> = {}): SavedAsk {
  return {
    id,
    updatedAt: 1_700_000_000_000,
    turns: [
      { seq: 2, role: 'assistant', text: 'Answer' },
      { seq: 1, role: 'user', text: 'Question' }
    ],
    attachments: [],
    ...over
  }
}

describe('ask history documents', () => {
  it('keeps every turn, sorts them, and round-trips quotes, slashes and blank lines', () => {
    const saved = ask({
      turns: [
        { seq: 2, role: 'assistant', text: 'line\n"quoted" \\ path' },
        { seq: 1, role: 'user', text: '  hello   world  ' }
      ]
    })
    const document = askHistoryDocument(saved)
    expect(document).not.toBeNull()
    expect(document).toContain('type: ask')
    expect(askHistoryVerified(document!, saved)).toBe(true)
    expect(parseAskDocument(document!)?.turns.map((turn) => turn.seq)).toEqual([1, 2])
    expect(parseAskDocument(document!)?.turns[1]?.text).toBe('line\n"quoted" \\ path')
  })

  it('still writes an ask that has no turns, titled Ask', () => {
    const document = askHistoryDocument(ask({ turns: [] }))
    expect(document).toContain('title: "Ask"')
    expect(document).toContain('"turns":[]')
    expect(askHistoryVerified(document!, ask({ turns: [] }))).toBe(true)
  })

  it('refuses a bad id, a bad role, and a non-integer time', () => {
    expect(askHistoryDocument(ask({ id: 'c_nope' }))).toBeNull()
    expect(askHistoryDocument(ask({ updatedAt: 1.5 }))).toBeNull()
    expect(askHistoryDocument(ask({ updatedAt: -1 }))).toBeNull()
    expect(askHistoryDocument(ask({ turns: [{ seq: 1, role: 'system' as 'user', text: 'x' }] }))).toBeNull()
    expect(askFileName('not-an-id')).toBeNull()
    expect(askFileName(id)).toBe(`ask-${id}.md`)
  })

  it('keeps a basename and drops a path, a blank name, and a control character', () => {
    expect(safeAttachmentName('C:\\Users\\x\\a.txt')).toBe('a.txt')
    expect(safeAttachmentName('/tmp/a.txt')).toBe('a.txt')
    expect(safeAttachmentName('..\\secret.txt')).toBe('secret.txt')
    expect(safeAttachmentName('..')).toBeNull()
    expect(safeAttachmentName('.')).toBeNull()
    expect(safeAttachmentName('   ')).toBeNull()
    expect(safeAttachmentName('a\nb.txt')).toBeNull()
    expect(safeAttachmentName('a'.repeat(121))).toBeNull()
    const document = askHistoryDocument(
      ask({
        attachments: [
          { name: 'C:\\Users\\x\\a.txt', bytes: 4 },
          { name: '/tmp/b.txt', bytes: 1.5 },
          { name: '', bytes: 1 },
          { name: 'notes, final.txt', bytes: 2 }
        ]
      })
    )
    expect(attachmentTopics(document!)).toEqual(['a.txt', 'notes, final.txt'])
    expect(document).not.toContain('Users')
    expect(document).not.toContain('/tmp')
  })

  it('caps attachment names at ten and still writes the turns', () => {
    const attachments = Array.from({ length: 12 }, (_, i) => ({ name: `f${i}.txt`, bytes: i }))
    const document = askHistoryDocument(ask({ attachments }))
    expect(attachmentTopics(document!)).toHaveLength(10)
    expect(parseAskDocument(document!)?.turns).toHaveLength(2)
  })

  it('searches the words the user wrote and the attachment name, not the file shape', () => {
    const document = askHistoryDocument(
      ask({
        turns: [{ seq: 1, role: 'user', text: 'Where is the brief' }],
        attachments: [{ name: 'C:\\Users\\x\\brief.txt', bytes: 8 }]
      })
    )
    const searchable = askSearchText(document!)
    expect(searchable).toContain('Where is the brief')
    expect(searchable).toContain('brief.txt')
    expect(searchable).not.toContain('turns')
    expect(searchable).not.toContain('Users')
    expect(askSearchText('not a document')).toBe('')
  })

  it('does not treat a broken body as the ask', () => {
    expect(parseAskDocument('---\ntype: ask\n---\nnot-json\n')).toBeNull()
    expect(attachmentTopics('nope')).toEqual([])
  })
})

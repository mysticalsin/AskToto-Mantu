import { describe, expect, it } from 'vitest'
import { askHistoryDocument, type SavedAsk } from './ask-document'
import { migrateAsksIntoHistory, settleAskMigration, type AskMigrationIo } from './migrate-asks'

const id = `c_${'ab'.repeat(16)}`
const other = `c_${'cd'.repeat(16)}`

function ask(over: Partial<SavedAsk> = {}): SavedAsk {
  return {
    id,
    updatedAt: 50,
    turns: [{ seq: 1, role: 'user', text: 'Keep this' }],
    attachments: [],
    ...over
  }
}

function io(files: AskMigrationIo['files'] = []): AskMigrationIo & { written: string[] } {
  const disk = new Map(files.map((file) => [file.name, file.text]))
  const written: string[] = []
  return {
    files,
    written,
    async write(name, document) {
      written.push(name)
      disk.set(name, document)
    },
    async read(name) {
      return disk.get(name) ?? null
    }
  }
}

describe('migrate asks into history', () => {
  it('copies an ask, then leaves a matching file alone, and does not change the source list', async () => {
    const source = [ask()]
    const frozen = JSON.stringify(source)
    const first = io()
    expect(await migrateAsksIntoHistory(source, first)).toMatchObject({ copied: 1, already: 0, failed: 0 })
    expect(first.written).toEqual([`ask-${id}.md`])
    const text = await first.read(`ask-${id}.md`)
    const second = io([{ name: `ask-${id}.md`, text }])
    expect(await migrateAsksIntoHistory(source, second)).toMatchObject({ copied: 0, already: 1 })
    expect(second.written).toEqual([])
    expect(JSON.stringify(source)).toBe(frozen)
  })

  it('does not overwrite a file that cannot be read', async () => {
    const gate = io([{ name: `ask-${id}.md`, text: null }])
    expect(await migrateAsksIntoHistory([ask()], gate)).toMatchObject({ kept: 1, copied: 0 })
    expect(gate.written).toEqual([])
  })

  it('does not pick a winner when two copies of one id disagree', async () => {
    const gate = io()
    const result = await migrateAsksIntoHistory(
      [ask(), ask({ turns: [{ seq: 1, role: 'user', text: 'other' }] })],
      gate
    )
    expect(result.failed).toBe(1)
    expect(gate.written).toEqual([])
  })

  it('writes identical duplicates once', async () => {
    const gate = io()
    expect(await migrateAsksIntoHistory([ask(), ask()], gate)).toMatchObject({ copied: 1, failed: 0 })
    expect(gate.written).toEqual([`ask-${id}.md`])
  })

  it('counts a write failure and still copies the next ask', async () => {
    const gate = io()
    const write = gate.write.bind(gate)
    gate.write = async (name, document) => {
      if (name === `ask-${id}.md`) throw new Error('disk')
      await write(name, document)
    }
    const result = await migrateAsksIntoHistory([ask(), ask({ id: other })], gate)
    expect(result).toMatchObject({ failed: 1, copied: 1 })
  })

  it('counts a read-back that does not match, and a null read-back, as not copied', async () => {
    const mismatch = io()
    mismatch.read = async () => askHistoryDocument(ask({ turns: [{ seq: 1, role: 'user', text: 'nope' }] }))
    expect(await migrateAsksIntoHistory([ask()], mismatch)).toMatchObject({ failed: 1, copied: 0 })
    const missing = io()
    missing.read = async () => null
    expect(await migrateAsksIntoHistory([ask()], missing)).toMatchObject({ failed: 1, copied: 0 })
  })

  it('copies an empty ask and refuses a bad id without dropping the rest', async () => {
    const gate = io()
    const result = await migrateAsksIntoHistory([ask({ id: 'bad', turns: [] }), ask({ turns: [] })], gate)
    expect(result).toMatchObject({ failed: 1, copied: 1 })
    expect(await gate.read(`ask-${id}.md`)).toContain('"turns":[]')
  })

  it('skips a repeat of the same asks unless attachment names are still pending', async () => {
    const gate = io()
    const first = await settleAskMigration([ask()], false, '', gate)
    expect(first.result.copied).toBe(1)
    expect(first.clear).toBe(true)
    const again = await settleAskMigration([ask()], false, first.fingerprint, gate)
    expect(again.result).toMatchObject({ copied: 0, already: 0 })
    const pending = await settleAskMigration(
      [ask({ attachments: [{ name: 'a.txt', bytes: 3 }] })],
      true,
      first.fingerprint,
      gate
    )
    expect(pending.result.copied).toBe(1)
  })
})

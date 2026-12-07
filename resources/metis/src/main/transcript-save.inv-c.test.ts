import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { SaveMeetingSchema, stripProvisionalLines, type TranscriptLine } from '@shared/ipc'
import {
  TranscriptSaveReceiptStore,
  transcriptAutoSaveAllowsWrite,
  transcriptSaveFingerprint
} from './transcript-save-receipts'

const SEED = 20261128

function meeting(text: string, extra: TranscriptLine[] = []) {
  return SaveMeetingSchema.parse({
    title: '',
    mode: 'general',
    startedAt: 1_700_000_000_000,
    lines: [{ speaker: 'you', text, t: 1 }, ...extra],
    recap: ''
  })
}

function finger(raw: ReturnType<typeof meeting>): string {
  const copy = { ...raw, lines: stripProvisionalLines(raw.lines) }
  return transcriptSaveFingerprint(copy)
}

const AUTO_SAVE_OFF =
  "if (!transcriptAutoSaveAllowsWrite(saveSettings)) throw new Error('Transcript auto-save is off.')"

function saveTranscriptHandler(source: string): string {
  const start = source.indexOf('ipcMain.handle(IPC.saveTranscript')
  if (start < 0) throw new Error('IPC.saveTranscript handler not found')
  const next = source.indexOf('ipcMain.handle(', start + 'ipcMain.handle('.length)
  return source.slice(start, next === -1 ? undefined : next)
}

describe('INV-51 auto-save flag', () => {
  it('INV-51 omitted or true allows a write and explicit false does not', () => {
    expect(transcriptAutoSaveAllowsWrite({})).toBe(true)
    expect(transcriptAutoSaveAllowsWrite({ autoSaveTranscripts: true })).toBe(true)
    expect(transcriptAutoSaveAllowsWrite({ autoSaveTranscripts: false })).toBe(false)
  })

  it('INV-51 the save handler refuses before the hot path and after a finished receipt returns', () => {
    const handler = saveTranscriptHandler(readFileSync(join(__dirname, 'index.ts'), 'utf8'))
    const finished = handler.indexOf(
      "if (receipt.completed.has('complete') && receipt.durablePath !== undefined) return receipt.durablePath"
    )
    const gate = handler.indexOf(AUTO_SAVE_OFF)
    const hot = handler.indexOf("takeHotPath('save-transcript')")
    expect(handler.split(AUTO_SAVE_OFF)).toHaveLength(2)
    expect(finished).toBeGreaterThanOrEqual(0)
    expect(gate).toBeGreaterThan(finished)
    expect(hot).toBeGreaterThan(gate)
  })
})

describe('INV-43 save identity', () => {
  it('INV-43 a provisional line does not change the fingerprint and a final edit does', () => {
    const plain = meeting('alpha plan budget')
    const withHold = meeting('alpha plan budget', [{ speaker: 'them', text: '…', t: 2, provisional: true }])
    expect(finger(plain)).toBe(finger(withHold))
    expect(finger(meeting('bravo plan budget'))).not.toBe(finger(plain))
  })

  it('INV-43 the same fingerprint writes once and a discarded meeting writes nothing', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            phrase: fc.constantFrom('alpha plan budget', 'bravo plan budget'),
            n: fc.integer({ min: 0, max: 4 })
          }),
          { minLength: 1, maxLength: 6 }
        ),
        async (parts) => {
          const store = new TranscriptSaveReceiptStore()
          const writes = new Map<string, number>()
          for (const part of parts) {
            const key = `7:${transcriptSaveFingerprint(part)}`
            await store.run(key, { startedAt: 42, authGeneration: 7 }, async (receipt) => {
              if (receipt.completed.has('complete') && receipt.durablePath !== undefined) return receipt.durablePath
              writes.set(key, (writes.get(key) ?? 0) + 1)
              receipt.durablePath = 'synthetic-meeting.txt'
              receipt.completed.add('complete')
              return receipt.durablePath
            })
          }
          for (const count of writes.values()) expect(count).toBe(1)
        }
      ),
      { seed: SEED, numRuns: 100 }
    )

    const discarded = new TranscriptSaveReceiptStore()
    discarded.markMeetingDiscarded(42, 7)
    let writes = 0
    await expect(
      discarded.run('7:gone', { startedAt: 42, authGeneration: 7 }, async () => {
        writes += 1
        return 'synthetic-meeting.txt'
      })
    ).rejects.toThrow('This meeting is being discarded.')
    expect(writes).toBe(0)
  })
})

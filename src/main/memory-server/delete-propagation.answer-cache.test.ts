/** A deleted meeting takes the saved answers made from meetings with it: nothing outlives its meeting. */
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildGeneralCacheKey } from '@shared/general-answer-cache'
import { createGeneralAnswerCache } from '../features/answer-cache'
import { propagateMeetingMemoryDeletion } from './delete-propagation'

vi.mock('electron')
vi.mock('./meeting-deletion', () => ({ deleteMemoryForLocalMeeting: async () => undefined }))
vi.mock('../features/meetings/meeting-audio-lifecycle', () => ({ meetingAudioDeleted: async () => undefined }))

const PID = '0123456789abcdef01234567'
const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('saved answers and meeting deletion', () => {
  it('removes answers made from meetings, keeps general ones, and removes files of other accounts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'metis-ans-del-'))
    dirs.push(dir)
    const cache = createGeneralAnswerCache(
      dir,
      { currentOwnerKey: () => 'a'.repeat(64), currentTenantKey: () => 'b'.repeat(64) },
      { seal: (plain) => Buffer.from(plain), open: (sealed) => sealed.toString() },
      () => PID
    )
    const general = buildGeneralCacheKey('What is a hash table?', 'auto', 'off')
    const fromMeeting = {
      ...buildGeneralCacheKey('What did we tell Acme?', 'auto', 'off'),
      basis: { brain: 's1', meetings: { corpus: 'c1', sources: [], records: [] } }
    }
    const tokens = { inputTokens: 1, outputTokens: 1 }
    await cache.put(general, 'A table that maps keys to values.', tokens)
    await cache.put(fromMeeting, 'We told Acme the price holds.', tokens)
    const other = join(dir, 'general-answer-cache', `${'f'.repeat(24)}.bin`)
    writeFileSync(other, 'sealed answers of another account')

    await propagateMeetingMemoryDeletion('2026-01-01_10-00-00_acme.md')

    cache.dropMemory()
    expect(await cache.lookup(fromMeeting)).toBeNull()
    expect(await cache.lookup(general)).not.toBeNull()
    expect(existsSync(other)).toBe(false)
  })

  it('removes every rewording of an answer the person asked to redo', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'metis-ans-del-'))
    dirs.push(dir)
    const cache = createGeneralAnswerCache(
      dir,
      { currentOwnerKey: () => 'a'.repeat(64), currentTenantKey: () => 'b'.repeat(64) },
      { seal: (plain) => Buffer.from(plain), open: (sealed) => sealed.toString() },
      () => PID
    )
    const first = buildGeneralCacheKey('What is the difference between TCP and UDP?', 'auto', 'off')
    const reworded = buildGeneralCacheKey('Explain the difference between TCP and UDP', 'auto', 'off')
    await cache.put(first, 'TCP keeps order, UDP does not.', { inputTokens: 1, outputTokens: 1 })
    await cache.drop(reworded.exactKey)
    expect(await cache.lookup(first)).toBeNull()
  })
})

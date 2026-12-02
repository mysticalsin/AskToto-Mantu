// An explicit person erasure must never replace an erasure suppression list it cannot read.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Settings } from '@shared/ipc'
import { MeetingExtractionSchema } from '@shared/brain'

const audit = vi.hoisted(() => vi.fn())
vi.mock('./../logger', async (orig) => ({ ...(await orig<typeof import('../logger')>()), auditLog: audit }))
vi.mock('electron')

import { useStorageForTests } from '../infra/storage/meetings-storage'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { ingestExtraction } from './ingest'
import { brainDir, readPerson, slugify } from './store'
import { forgetPerson } from './forget-person'
import { addSuppressedForms, isSuppressed } from './forget-suppress'

const TORN = '{"v":1,"salt":"0123456789abcdef0123456789abcdef","hashes":["aa11bb22","cc33dd44"'
const NAME = 'Maria Silva'

describe('an unreadable suppression list is never replaced by an erasure', () => {
  let folder: string
  let s: Settings
  beforeEach(() => {
    useStorageForTests()
    audit.mockClear()
    folder = mkdtempSync(join(tmpdir(), 'asktoto-forget-unreadable-'))
    s = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  })
  afterEach(async () => {
    await settleBrainWritesForTests()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })
  const listPath = (): string => join(brainDir(s), 'forgotten.json')

  it('addSuppressedForms refuses and leaves the bytes alone', async () => {
    await addSuppressedForms(s, ['Earlier Person'])
    writeFileSync(listPath(), TORN)
    await expect(addSuppressedForms(s, [NAME])).rejects.toThrow()
    expect(readFileSync(listPath(), 'utf8')).toBe(TORN)
  })

  it('forgetPerson refuses with a clear message, writes nothing and audits without the name', async () => {
    const x = MeetingExtractionSchema.parse({
      account: { name: 'Acme Corp', sector: 'banking', confidence: 'EXTRACTED' },
      people: [{ name: NAME, role: 'CFO', org: null, confidence: 'EXTRACTED' }]
    })
    const file = join(folder, 'm1.md')
    writeFileSync(file, '---\ntype: meeting-transcript\nmode: "meeting"\ndate: 2026-06-01\n---\n\n## Full transcript\n')
    await ingestExtraction(s, x, readFileSync(file, 'utf8'), file)
    await addSuppressedForms(s, ['Earlier Person'])
    writeFileSync(listPath(), TORN)
    const r = await forgetPerson(s, slugify(NAME))
    expect(r).toEqual({ ok: false, error: 'Try again shortly.' })
    expect(readFileSync(listPath(), 'utf8')).toBe(TORN)
    expect(readPerson(s, slugify(NAME))).not.toBeNull()
    expect(isSuppressed(s, NAME)).toBe(false)
    expect(audit).toHaveBeenCalledWith(
      'brain.person_forgotten',
      expect.objectContaining({ complete: false, refused: 'suppression_list_unreadable' })
    )
    expect(JSON.stringify(audit.mock.calls).toLowerCase()).not.toMatch(/maria|silva/)
  })
})

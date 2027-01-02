import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/ipc'
import type { MonidMeetingPrepResult } from '@shared/monid-prep'
import { readPerson } from '../../brain/store'
import { useStorageForTests } from '../../infra/storage/meetings-storage'
import { settleBrainWritesForTests } from '../../test-helpers/settle-brain-writes'
import { upsertMonidPrepIntoBrain } from './brain-upsert'

vi.mock('electron')

const PREP = {
  ok: true,
  subject: 'Discovery',
  generatedAtIso: '2026-12-13T01:30:00.000Z',
  estimatedCostUsd: 0,
  company: null,
  people: [{ name: 'Dana Whitfield', title: 'VP Engineering', company: 'Northwind', sources: ['ploid/profile'] }]
} as unknown as MonidMeetingPrepResult

const zone = process.env.TZ
let folder: string

beforeEach(() => {
  useStorageForTests()
  folder = mkdtempSync(join(tmpdir(), 'metis-monid-upsert-'))
  process.env.TZ = 'America/Toronto'
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-13T01:30:00Z') })
})
afterEach(async () => {
  vi.useRealTimers()
  if (zone === undefined) delete process.env.TZ
  else process.env.TZ = zone
  await settleBrainWritesForTests()
  rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

it('a role found in the evening carries the day it was for the person', async () => {
  const s = { meetingsFolder: folder, encryptTranscripts: false } as Settings
  expect(await upsertMonidPrepIntoBrain(s, PREP)).toEqual({ accountsUpserted: 1, peopleUpserted: 1 })
  const person = readPerson(s, 'dana-whitfield')
  expect(person?.role_provenance).toMatchObject({ value: 'VP Engineering', date: '2026-12-12' })
  expect(person?.org_provenance).toMatchObject({ value: 'Northwind', date: '2026-12-12' })
})

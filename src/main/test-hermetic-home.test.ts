import { describe, it, expect, vi } from 'vitest'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'

// MQA-348 — the unit suite must never resolve the developer's real profile. Brain-ingest and
// update-persistence tests call resolveMeetingsFolder() without a meetings folder, which falls back to
// detectOneDrive() (derived from the home directory) and then copies the pre-rebrand "AskToto Meetings"
// sibling into "Métis Meetings" — on a developer Mac that meant writing into the real OneDrive meeting
// store, and a cloud-only placeholder hung the whole run inside a synchronous copyFileSync. vitest.config
// now hands every worker a fresh temporary home; these assertions keep that isolation from quietly
// disappearing.
vi.mock('electron')

import { detectOneDrive, resolveMeetingsFolder } from './transcripts'
import type { Settings } from '@shared/ipc'

describe('MQA-348 — test workers run under a hermetic home', () => {
  it('MQA-348 — homedir() is the fresh per-run test home, not the real user profile', () => {
    const home = homedir()
    expect(process.env.METIS_TEST_HOME).toBeTruthy()
    expect(home).toBe(process.env.METIS_TEST_HOME)
    expect(basename(home)).toMatch(/^metis-test-home-/)
    expect(existsSync(join(home, 'Library', 'CloudStorage'))).toBe(false)
    expect(existsSync(join(home, 'OneDrive'))).toBe(false)
  })

  it('MQA-348 — the default meeting store cannot resolve into a real OneDrive folder', () => {
    expect(detectOneDrive()).toBe('')
    const folder = resolveMeetingsFolder({ meetingsFolder: '' } as Settings)
    expect(folder).toBe(join('/tmp/asktoto-test-documents', 'Métis Meetings'))
    expect(folder).not.toMatch(/CloudStorage|OneDrive/)
  })
})

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type Settings } from '@shared/ipc'

let userData = ''

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (name: string) => (name === 'userData' ? userData : join(userData, name)),
    getVersion: () => '2.20.0'
  },
  safeStorage: { isEncryptionAvailable: () => false },
  BrowserWindow: { getAllWindows: () => [] }
}))

import { mainLog } from '../logger'
import { configureMemoryPartitions, resetMemoryAccessForTests } from '../memory-partition/memory-access'
import type { MemoryAccess, MemoryPartitions } from '../memory-partition/memory-partitions'
import { resetSettingsCacheForTests } from '../store'
import { resetConsolidationLockForTests, runConsolidationIfDue } from './consolidate'
import {
  reconcileMeetingsInBackground,
  resumeBackfillIfPending,
  whenDrainSettles,
  whenIndexWritesSettle
} from './ingest'
import { catchUpIntelligenceIndexIfNeeded } from './intelligence-index'

function makePartitions(access: () => MemoryAccess): MemoryPartitions {
  return {
    access,
    activate: async () => access(),
    verifiedScope: () => null,
    onChange: () => () => undefined
  }
}

describe('signed-out boot brain guard (zero MemoryClosedError spam at t=+15s)', () => {
  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'metis-signed-out-brain-'))
    process.env.ASKTOTO_USERDATA = userData
    resetSettingsCacheForTests()
    resetConsolidationLockForTests()
    resetMemoryAccessForTests()
  })

  afterEach(async () => {
    await whenDrainSettles()
    await whenIndexWritesSettle()
    resetMemoryAccessForTests()
    resetConsolidationLockForTests()
    resetSettingsCacheForTests()
    delete process.env.ASKTOTO_USERDATA
    rmSync(userData, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('skips all four boot brain passes silently without MemoryClosedError when signed out', async () => {
    configureMemoryPartitions(makePartitions(() => ({ status: 'signed-out' })))
    const warnSpy = vi.spyOn(mainLog, 'warn').mockImplementation(() => undefined)
    const errSpy = vi.spyOn(mainLog, 'error').mockImplementation(() => undefined)
    const settings: Settings = {
      ...DEFAULT_SETTINGS,
      meetingsFolder: join(userData, 'meetings')
    }

    const consolidation = await runConsolidationIfDue(settings)
    expect(consolidation).toEqual({ ran: false, queued: 0, reason: 'memory-closed' })

    await resumeBackfillIfPending()
    await reconcileMeetingsInBackground()

    const intelligence = await catchUpIntelligenceIndexIfNeeded(Date.now(), settings)
    expect(intelligence).toEqual({ ran: false, queued: 0, reason: 'current' })

    await whenDrainSettles()
    await whenIndexWritesSettle()

    const allLogs = [
      ...warnSpy.mock.calls.map((c) => c.map(String).join(' ')),
      ...errSpy.mock.calls.map((c) => c.map(String).join(' '))
    ]
    expect(allLogs.filter((line) => line.includes('MemoryClosedError') || line.includes('signed-out'))).toEqual([])
  })

  it('resumes brain passes normally once memory partition opens after sign-in', async () => {
    let signedIn = false
    configureMemoryPartitions(
      makePartitions(() =>
        signedIn ? { status: 'ok', partitionId: 'acct-1', relRoot: '.brain', legacy: false } : { status: 'signed-out' }
      )
    )
    const settings: Settings = {
      ...DEFAULT_SETTINGS,
      meetingsFolder: join(userData, 'meetings')
    }

    expect(await runConsolidationIfDue(settings)).toEqual({ ran: false, queued: 0, reason: 'memory-closed' })

    signedIn = true
    const afterSignIn = await runConsolidationIfDue(settings)
    expect(afterSignIn.reason).not.toBe('memory-closed')
    expect(afterSignIn.queued).toBe(0)
  })

  it('index.ts triggers deferred brain boot work once the user signs in', () => {
    const src = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8')
    expect(src).toContain('runDeferredBrainBootIfNeeded')
    const signInIdx = src.indexOf('ipcMain.handle(IPC.authSignIn')
    expect(signInIdx).toBeGreaterThan(-1)
    const signInSlice = src.slice(signInIdx, signInIdx + 2_000)
    expect(signInSlice).toContain('runDeferredBrainBootIfNeeded()')
  })
})

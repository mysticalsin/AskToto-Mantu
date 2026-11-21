/** G95: the erasers added by the privacy and data-rights audit fixes (P1-3 custom MCP, P-05 minidumps, P-06 rotated log). */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { dataStoresFor } from '@shared/data-store-inventory'
import { createProductionErasers, type ErasureHost } from './erasers'

const roots: string[] = []
afterEach(() => {
  while (roots.length) rmSync(roots.pop() as string, { recursive: true, force: true })
})

function userDataRoot(): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'synthetic-g95-')))
  roots.push(path)
  return path
}

function hostFor(user: string, extra: Partial<ErasureHost> = {}): ErasureHost {
  const noop = (): never => {
    throw new Error('not called')
  }
  return {
    userData: () => user,
    partitionId: () => 'a1'.repeat(12),
    meetingsFolder: noop,
    brainRoot: noop,
    deleteMeetings: noop,
    meetingCount: noop,
    purgeBrain: noop,
    removeWiki: noop,
    purgeGraph: noop,
    clearArtifacts: noop,
    clearHistoryCache: noop,
    clearTaskBrowserProfile: noop,
    purgeOperatorQueue: noop,
    clearMainLog: async () => undefined,
    clearRendererStorage: async () => undefined,
    runCredentialCleanup: noop,
    ...extra
  } as ErasureHost
}

const put = (path: string): void => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, 'synthetic')
}

describe('custom MCP registry erasure (P1-3)', () => {
  it('is a delete row that removes the whole custom-mcp folder', async () => {
    expect(dataStoresFor('delete').map((e) => e.id)).toContain('custom-mcp')
    const user = userDataRoot()
    put(join(user, 'custom-mcp', `${'a'.repeat(64)}.json`))
    put(join(user, 'custom-mcp', `${'b'.repeat(64)}.json`))
    const eraser = createProductionErasers(hostFor(user))['custom-mcp']
    expect(await eraser?.present?.()).toBe(true)
    expect(await eraser?.erase()).toEqual({ outcome: 'erased', count: 1 })
    expect(existsSync(join(user, 'custom-mcp'))).toBe(false)
    expect(await eraser?.present?.()).toBe(false)
  })
})

describe('Microsoft 365 research state erasure (CAP-30)', () => {
  it('is a delete row that removes m365-research.json', async () => {
    expect(dataStoresFor('delete').map((e) => e.id)).toContain('m365-research')
    const user = userDataRoot()
    put(join(user, 'm365-research.json'))
    const eraser = createProductionErasers(hostFor(user))['m365-research']
    expect(await eraser?.present?.()).toBe(true)
    expect(await eraser?.erase()).toEqual({ outcome: 'erased', count: 1 })
    expect(existsSync(join(user, 'm365-research.json'))).toBe(false)
    expect(await eraser?.present?.()).toBe(false)
  })
})

describe('Microsoft 365 research state leftover temp file [REVIEW-S1213-S12-4]', () => {
  it('erases a crash-leftover m365-research.json.tmp too', async () => {
    const user = userDataRoot()
    put(join(user, 'm365-research.json.tmp'))
    const eraser = createProductionErasers(hostFor(user))['m365-research']
    expect(await eraser?.present?.()).toBe(true)
    expect(await eraser?.erase()).toMatchObject({ outcome: 'erased' })
    expect(existsSync(join(user, 'm365-research.json.tmp'))).toBe(false)
    expect(await eraser?.present?.()).toBe(false)
  })
})

describe('Crashpad minidump erasure (P-05)', () => {
  it('removes the dump files and leaves the crash handler its folders and settings', async () => {
    const user = userDataRoot()
    for (const folder of ['completed', 'pending', 'new', 'attachments', 'reports']) {
      put(join(user, 'Crashpad', folder, 'synthetic.dmp'))
    }
    put(join(user, 'Crashpad', 'settings.dat'))
    const eraser = createProductionErasers(hostFor(user))['crashpad-minidumps']
    expect(await eraser?.present?.()).toBe(true)
    expect((await eraser?.erase())?.outcome).toBe('erased')
    expect(await eraser?.present?.()).toBe(false)
    expect(existsSync(join(user, 'Crashpad', 'settings.dat'))).toBe(true)
    expect(existsSync(join(user, 'Crashpad', 'completed'))).toBe(true)
  })

  it('reports nothing to erase when there is no Crashpad folder', async () => {
    const eraser = createProductionErasers(hostFor(userDataRoot()))['crashpad-minidumps']
    expect((await eraser?.erase())?.outcome).toBe('nothing')
  })
})

describe('application log erasure (P-06)', () => {
  it('fails, and reports present, while a rotated log is still on disk', async () => {
    let rotated = true
    const eraser = createProductionErasers(hostFor(userDataRoot(), { rotatedMainLogPresent: async () => rotated }))[
      'main-log'
    ]
    expect(await eraser?.present?.()).toBe(true)
    expect((await eraser?.erase())?.outcome).toBe('failed')
    rotated = false
    expect((await eraser?.erase())?.outcome).toBe('erased')
    expect(await eraser?.present?.()).toBe(false)
  })
})

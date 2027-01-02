import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('electron')

const OTHER = 'b'.repeat(24)

describe('personal settings follow the memory partition in force', () => {
  let userData: string
  let priorLocalKeystore: string | undefined
  let inForce: 'legacy' | 'other' | 'none' | 'unverified'

  beforeEach(async () => {
    vi.resetModules()
    const { app, safeStorage } = await import('electron')
    userData = mkdtempSync(join(tmpdir(), 'metis-account-settings-'))
    priorLocalKeystore = process.env.ASKTOTO_LOCAL_KEYSTORE
    process.env.ASKTOTO_LOCAL_KEYSTORE = '1'
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? userData : join(userData, name)
    )
    ;(safeStorage.isEncryptionAvailable as ReturnType<typeof vi.fn>).mockReturnValue(true)
    ;(safeStorage.encryptString as ReturnType<typeof vi.fn>).mockImplementation((value: string) =>
      Buffer.from(`wrapped:${value}`, 'utf8')
    )
    ;(safeStorage.decryptString as ReturnType<typeof vi.fn>).mockImplementation((value: Buffer) =>
      value.toString('utf8').slice('wrapped:'.length)
    )
    const { configureMemoryPartitions } = await import('./memory-partition/memory-access')
    inForce = 'legacy'
    configureMemoryPartitions({
      access: () =>
        inForce === 'none'
          ? { status: 'signed-out' }
          : inForce === 'unverified'
            ? { status: 'unavailable' }
            : inForce === 'legacy'
              ? { status: 'ok', partitionId: 'legacy', relRoot: '.brain', legacy: true }
              : { status: 'ok', partitionId: OTHER, relRoot: `.brain-p-${OTHER}`, legacy: false },
      verifiedScope: () => null,
      activate: async () => ({ status: 'signed-out' }),
      onChange: () => () => undefined
    })
  })

  afterEach(() => {
    if (priorLocalKeystore === undefined) delete process.env.ASKTOTO_LOCAL_KEYSTORE
    else process.env.ASKTOTO_LOCAL_KEYSTORE = priorLocalKeystore
    rmSync(userData, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  const personal = (name: string) => ({
    profile: { name, role: '', company: 'Northwind', resume: `${name} resume`, jobDescription: '', notes: '' },
    contextDocs: { general: [{ name: `${name}.txt`, text: `${name} reference` }] },
    systemPrompt: `${name} instructions`
  })

  it('says so when an entry cannot be kept yet, instead of dropping it', async () => {
    const { getSettings, setSettings } = await import('./store')
    inForce = 'unverified'
    expect(() => setSettings(personal('Robin'))).toThrow(/not saved/i)
    inForce = 'legacy'
    expect(getSettings().systemPrompt).not.toBe('Robin instructions')
  })

  it('shows each partition only what it saved, and gives it back on return', async () => {
    const { getSettings, setSettings } = await import('./store')
    setSettings(personal('first'))

    inForce = 'other'
    expect(getSettings().profile.resume).toBe('')
    expect(getSettings().contextDocs).toEqual({})
    expect(getSettings().systemPrompt).not.toBe('first instructions')
    setSettings(personal('second'))
    expect(getSettings().profile.resume).toBe('second resume')

    inForce = 'legacy'
    expect(getSettings().profile.resume).toBe('first resume')
    expect(getSettings().contextDocs.general[0].text).toBe('first reference')

    inForce = 'other'
    expect(getSettings().contextDocs.general[0].text).toBe('second reference')
  })

  it('keeps what a signed-out person types apart from every account', async () => {
    const { getSettings, setSettings } = await import('./store')
    setSettings(personal('first'))

    inForce = 'none'
    expect(getSettings().profile.resume).toBe('')
    expect(getSettings().contextDocs).toEqual({})
    setSettings(personal('nobody'))
    expect(getSettings().profile.resume).toBe('nobody resume')

    inForce = 'legacy'
    expect(getSettings().profile.resume).toBe('first resume')
    inForce = 'other'
    expect(getSettings().profile.resume).toBe('')
  })
})

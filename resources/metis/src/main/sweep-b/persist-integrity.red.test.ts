/**
 * Sweep B red tests. Corrupt files are quarantined before replace, settings and meeting
 * rewrites are durable, the audit chain does not advance on a failed append, and the
 * settings recovery sibling is in the data-rights inventory.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MeetingExtractionSchema } from '@shared/brain'
import { DATA_STORES } from '@shared/data-store-inventory'

vi.mock('electron')

const SHA = '2'.repeat(64)

describe('data-rights inventory names the settings recovery file', () => {
  it('lists settings.json.recovered for export and erase', () => {
    const names = DATA_STORES.flatMap((entry) => entry.names ?? [])
    expect(names).toContain('settings.json.recovered')
  })
})

describe('settings writes are durable', () => {
  it('syncs settings.json before rename', () => {
    const src = readFileSync(join(__dirname, '../store.ts'), 'utf8')
    const start = src.indexOf('writeFileSync(tmp, serializeUserRaw(next)')
    expect(start).toBeGreaterThan(-1)
    const block = src.slice(start, start + 400)
    expect(block).toContain('renameSync(tmp, p)')
    expect(block).toMatch(/fsyncSync|atomicSavedWrite|\.sync\(\)/)
  })
})

describe('voiceprints survive a bad file and a full disk', () => {
  const seal = {
    encrypt: (text: string): Buffer => Buffer.from(`SEAL1:${Buffer.from(text, 'utf8').reverse().toString('base64')}`),
    decrypt: (buf: Buffer): string => {
      const text = buf.toString('utf8')
      if (!text.startsWith('SEAL1:')) throw new Error('not sealed')
      return Buffer.from(text.slice(6), 'base64').reverse().toString('utf8')
    }
  }
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'metis-sweep-b-voice-'))
  })

  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  async function store(encrypt: (text: string) => Buffer = seal.encrypt) {
    const { createVoiceprintStore } = await import('../speaker-voiceprint-store')
    return createVoiceprintStore({
      path: () => join(dir, 'voiceprints.json'),
      seal: { encrypt, decrypt: seal.decrypt },
      modelSha: async () => SHA,
      audit: () => undefined
    })
  }

  it('quarantines a malformed voiceprints.bin instead of replacing it', async () => {
    const path = join(dir, 'voiceprints.bin')
    const original = Buffer.from('not a sealed file')
    writeFileSync(path, original)
    const voice = await store()
    await voice.ready()
    voice.setOwner({ centroid: [0, 1, 0, 0], samples: 3, modelSha: SHA, dim: 4 })
    expect(readFileSync(path).equals(original)).toBe(true)
    expect(readdirSync(dir).some((name) => name.includes('corrupt'))).toBe(true)
  })

  it('returns false from decideLegacy when the rewrite throws ENOSPC', async () => {
    const path = join(dir, 'voiceprints.bin')
    const legacy = {
      version: 2,
      owner: null,
      legacy: [
        {
          id: 'legacy-1',
          label: 'Synthetic',
          decision: 'pending',
          centroid: [0, 1, 0, 0],
          samples: 1,
          modelSha: SHA,
          dim: 4
        }
      ]
    }
    writeFileSync(path, seal.encrypt(JSON.stringify(legacy)))
    const original = readFileSync(path)
    const voice = await store(() => {
      throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
    })
    await voice.ready()
    expect(voice.decideLegacy('legacy-1', 'keep')).toBe(false)
    expect(readFileSync(path).equals(original)).toBe(true)
  })
})

describe('meeting prints discard a partial file instead of committing it', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'metis-sweep-b-prints-'))
  })

  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('keeps malformed bytes when a later put or consume runs', async () => {
    const path = join(dir, 'voiceprint-meetings.bin')
    const original = Buffer.from('{"meetings":')
    writeFileSync(path, original)
    const { createMeetingPrintsStore } = await import('../features/speaker-identity/meeting-prints')
    const store = createMeetingPrintsStore({
      path: () => path,
      seal: {
        encrypt: (text: string): Buffer => Buffer.from(Buffer.from(text, 'utf8').reverse().toString('base64')),
        decrypt: (buf: Buffer): string => Buffer.from(Buffer.from(buf.toString(), 'base64').reverse()).toString('utf8')
      },
      enabled: () => true,
      now: () => 1_700_000_000_000
    })
    const vector = new Float32Array([0.1, 0.2, 0.3, 0.4])
    await store.put('synthetic.md', [{ label: 'Speaker 1', windows: 1, embeddings: [vector] }])
    expect(readFileSync(path).equals(original)).toBe(true)
    await store.consume('synthetic.md', 'Speaker 1')
    expect(existsSync(path)).toBe(true)
    expect(readFileSync(path).equals(original)).toBe(true)
  })
})

describe('brain extraction files are quarantined before rewrite', () => {
  let userData: string
  let meetings: string

  beforeEach(async () => {
    for (const name of Object.keys(process.env)) {
      if (name.endsWith('_API_KEY') || name === 'METIS_PROXY_KEY') vi.stubEnv(name, '')
    }
    userData = mkdtempSync(join(tmpdir(), 'metis-sweep-b-brain-'))
    meetings = join(userData, 'meetings')
    mkdirSync(meetings, { recursive: true })
    const { app } = await import('electron')
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? userData : join(userData, name)
    )
    const store = await import('../store')
    store.resetSettingsCacheForTests()
    store.setSettings({ meetingsFolder: meetings, encryptTranscripts: false })
  })

  afterEach(() => {
    rmSync(userData, { recursive: true, force: true })
    vi.unstubAllEnvs()
  })

  it('renames a malformed meeting extraction aside before writing a new one', async () => {
    const { getSettings } = await import('../store')
    const { brainDir, readMeetingExtraction, writeMeetingExtraction } = await import('../brain/store')
    const settings = getSettings()
    const dir = join(brainDir(settings), 'meetings')
    mkdirSync(dir, { recursive: true })
    const target = join(dir, 'synthetic-meeting.json')
    const original = Buffer.from('{"schema_version":1,"title24":"do-not-clobber"')
    writeFileSync(target, original)
    expect(readMeetingExtraction(settings, 'synthetic-meeting')).toBeNull()
    await writeMeetingExtraction(settings, 'synthetic-meeting', MeetingExtractionSchema.parse({ title24: 'Synthetic' }))
    const names = readdirSync(dir)
    expect(names.some((name) => name.includes('corrupt'))).toBe(true)
    expect(readFileSync(target).equals(original)).toBe(true)
  })
})

describe('audit chain stays put when the append fails', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it('does not advance the tip on EACCES', async () => {
    const { auditLog, auditChainTip, auditLogPath } = await import('../logger')
    const path = auditLogPath()
    mkdirSync(dirname(path), { recursive: true })
    auditLog('auth.signout', {})
    const before = auditChainTip()
    chmodSync(path, 0o000)
    try {
      auditLog('auth.signout', {})
      expect(auditChainTip().seq).toBe(before.seq)
    } finally {
      chmodSync(path, 0o600)
    }
  })
})

describe('meeting rewrap is durable', () => {
  it('syncs the replacement envelope before rename', () => {
    const src = readFileSync(join(__dirname, '../transcripts.ts'), 'utf8')
    const start = src.indexOf('if (unwrapped.keychainRecovery && filePath && useFileBackend())')
    expect(start).toBeGreaterThan(-1)
    const block = src.slice(start, start + 900)
    expect(block).toMatch(/atomicSavedWrite|fsyncSync|\.sync\(\)/)
  })
})

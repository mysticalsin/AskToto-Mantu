import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app, safeStorage } from 'electron'
import type { SaveMeeting, Settings } from '@shared/ipc'
import { takeDecryptedTemps } from './decrypted-temps'
import { removeMeetingFile } from './meeting-files'
import { decryptMeetingToTempAsync, decryptToTemp, saveMeeting } from './transcripts'

vi.mock('electron')

const marker = 'synthetic temp marker'

describe('decrypted temp copies follow their meeting', () => {
  let folder = ''
  let tempDir = ''

  beforeEach(() => {
    delete process.env.ASKTOTO_ESCROW_PUBKEY
    delete process.env.ASKTOTO_LOCAL_KEYSTORE
    folder = mkdtempSync(join(tmpdir(), 'metis-temp-copy-'))
    tempDir = mkdtempSync(join(tmpdir(), 'metis-temp-copy-open-'))
    const sandbox = process.env.ASKTOTO_TEST_SANDBOX_ROOT
    if (!sandbox) throw new Error('ASKTOTO_TEST_SANDBOX_ROOT is not set')
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
      if (name === 'temp') return tempDir
      if (name === 'userData') return join(sandbox, 'userdata')
      if (name === 'documents') return join(sandbox, 'documents')
      return join(sandbox, name)
    })
    vi.spyOn(safeStorage, 'encryptString').mockImplementation((value: string) =>
      Buffer.from(`B64:${Buffer.from(value, 'utf8').toString('base64')}`)
    )
    vi.spyOn(safeStorage, 'decryptString').mockImplementation((bytes: Buffer) => {
      const text = bytes.toString('utf8')
      return text.startsWith('B64:') ? Buffer.from(text.slice(4), 'base64').toString('utf8') : text
    })
  })

  afterEach(() => {
    delete process.env.ASKTOTO_ESCROW_PUBKEY
    delete process.env.ASKTOTO_LOCAL_KEYSTORE
    rmSync(folder, { recursive: true, force: true })
    rmSync(tempDir, { recursive: true, force: true })
    takeDecryptedTemps()
    vi.restoreAllMocks()
  })

  async function saveEncryptedMeeting(): Promise<string> {
    const settings = {
      meetingsFolder: folder,
      autoSaveTranscripts: true,
      encryptTranscripts: true
    } as Settings
    const meeting: SaveMeeting = {
      title: 'Ada notes',
      mode: 'meeting',
      startedAt: 1_700_000_000_000,
      lines: [{ speaker: 'them', text: marker, t: 1_700_000_000_000 }],
      recap: ''
    }
    return saveMeeting(settings, meeting)
  }

  it('the copy made for History Open goes when its meeting file is removed', async () => {
    const file = await saveEncryptedMeeting()
    const tmp = await decryptMeetingToTempAsync(file, readFileSync(file))
    expect(readFileSync(tmp, 'utf8')).toContain(marker)

    await removeMeetingFile(dirname(file), basename(file))

    expect(existsSync(tmp)).toBe(false)
    expect(existsSync(file)).toBe(false)
  })

  it('the synchronous Open path registers its copy the same way', async () => {
    const file = await saveEncryptedMeeting()
    const tmp = decryptToTemp(file)
    expect(readFileSync(tmp, 'utf8')).toContain(marker)

    await removeMeetingFile(dirname(file), basename(file))

    expect(existsSync(tmp)).toBe(false)
  })
})

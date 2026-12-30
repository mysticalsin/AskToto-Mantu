import { type Dirent, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const refusals = vi.hoisted(() => [] as string[])
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  return {
    ...real,
    rename: async (from: string, to: string) => {
      const code = refusals.shift()
      if (code) throw Object.assign(new Error('held by a virus scanner'), { code })
      await real.rename(from, to)
    }
  }
})

import {
  isEncryptedProfileFileName,
  isProfileRecoveryFileName,
  lockedProfileEntries,
  setAsideSealedMemos
} from './profile-recovery-files'

const realPlatform = process.platform
/** Windows, where another program holds the next file for a moment. */
function heldOnWindows(...codes: string[]): void {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  refusals.push(...codes)
}
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true })
  refusals.length = 0
})

describe('profile recovery file names', () => {
  it('settings.json.recovered is recognised, so the archive carries the recovery copy with the old key', () => {
    // D7-7: readUserRaw's fail-closed path leaves settings.json.recovered in the profile root; before this
    // it stayed behind after an archive and read as live evidence of the old profile.
    expect(isProfileRecoveryFileName('settings.json.recovered')).toBe(true)
  })

  it('takes along the settings that a killed app was writing', () => {
    expect(isProfileRecoveryFileName('settings.json.tmp')).toBe(true)
    expect(isProfileRecoveryFileName('settings.json.later.tmp')).toBe(true)
  })

  it('still recognises the existing profile evidence and ignores unrelated files', () => {
    for (const name of ['secret-key.bin', 'settings.json', 'auth-session.bin', 'key-openai.bin', 'key-dust.bin.tmp']) {
      expect(isProfileRecoveryFileName(name), name).toBe(true)
    }
    for (const name of ['ordinary-user-file.txt', 'settings.json.bak', 'key-.bin', 'machine-id.txt']) {
      expect(isProfileRecoveryFileName(name), name).toBe(false)
    }
  })

  it('names only the files that are encrypted under the file key as encrypted profile state', () => {
    // D7-8: these are the files a freshly minted key could never open. A plaintext settings.json is not one.
    expect(isEncryptedProfileFileName('key-anthropic.bin')).toBe(true)
    expect(isEncryptedProfileFileName('auth-session.bin')).toBe(true)
    for (const name of ['settings.json', 'settings.json.recovered', 'secret-key.bin', 'key-x.bin.tmp', 'notes.txt']) {
      expect(isEncryptedProfileFileName(name), name).toBe(false)
    }
  })
})

describe('everything of a locked profile', () => {
  const entry = (name: string): Dirent =>
    ({ name: name.replace(/\/$/, ''), isFile: () => !name.endsWith('/') }) as Dirent
  const folder =
    (root: string[], identity: string[] = []) =>
    (path: string) =>
      (path === '' ? root : path === 'identity' ? identity : []).map(entry)

  it('takes the stores only the old key opens, also those of a second account, and whose profile it was', () => {
    const second = '~u-0123456789abcdef01234567'
    const sealed = [
      'conversations/',
      'assistants/',
      'user-memory/',
      'meeting-journal/',
      'import-jobs/',
      `import-jobs${second}/`,
      'voiceprints.bin',
      `voiceprints${second}.bin`,
      'desktop-action-tasks.bin'
    ]
    const own = ['secret-key.bin', 'settings.json', 'key-openai.bin']
    const kept = ['metis-workflows/', 'Crashpad/', 'logs/', '.metis-recovery-earlier/', 'machine-id.txt', 'identity/']
    const identity = ['owner-key-salt.v1', 'memory-partitions.v1.json', 'last-owner-key.v1']

    const found = lockedProfileEntries(folder([...own, ...sealed, ...kept], [...identity, 'erasures.v1.json']))

    // What was erased stays on record: erasures.v1.json is not in the list.
    expect(found.sort()).toEqual(
      [
        ...own,
        ...sealed.map((name) => name.replace(/\/$/, '')),
        ...identity.map((name) => join('identity', name))
      ].sort()
    )
  })

  it('still finds the rest after a recovery that was cut off anywhere', () => {
    const root = ['secret-key.bin', 'settings.json', 'key-openai.bin', 'conversations/', 'user-memory/', 'identity/']
    const all = lockedProfileEntries(folder(root, ['owner-key-salt.v1']))
    expect(all).toHaveLength(6)
    for (let moved = 1; moved < all.length; moved += 1) {
      const gone = new Set(all.slice(0, moved))
      const left = root.filter((name) => !gone.has(name.replace(/\/$/, '')))
      const salt = gone.has(join('identity', 'owner-key-salt.v1')) ? [] : ['owner-key-salt.v1']
      expect(lockedProfileEntries(folder(left, salt)), `${moved} moved`).toEqual(all.slice(moved))
    }
  })

  it('finds nothing to set aside where no profile was ever saved', () => {
    expect(lockedProfileEntries(folder(['conversations/', 'identity/'], ['owner-key-salt.v1']))).toEqual([])
  })
})

describe('damaged settings copies', () => {
  it('are archived with the profile they belong to', () => {
    expect(isProfileRecoveryFileName('settings.json.damaged-2026-10-14T12-00-00-000Z')).toBe(true)
  })
})

describe('the voice memos of a locked profile', () => {
  it('are set aside even when Windows holds the file for a moment, so a new memo can be saved', async () => {
    const userData = mkdtempSync(join(tmpdir(), 'synthetic-locked-profile-'))
    try {
      const folder = join(userData, 'metis-workflows')
      mkdirSync(folder)
      writeFileSync(join(folder, 'voice-memos.json'), 'sealed-under-the-old-key')
      heldOnWindows('EPERM', 'EBUSY')
      await setAsideSealedMemos({ backupDir: join(userData, '.metis-recovery-1') })
      expect(readdirSync(folder)).toEqual(['voice-memos.metis-recovery-1.json'])
    } finally {
      rmSync(userData, { recursive: true, force: true })
    }
  })
})

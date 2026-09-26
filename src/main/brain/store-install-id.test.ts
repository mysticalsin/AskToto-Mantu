import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes, createCipheriv } from 'node:crypto'
import { app } from 'electron'
import type { Settings } from '@shared/ipc'
import { brainDir, readIndex, writeIndex } from './store'

vi.mock('electron')

/**
 * W0-HERMETIC round 1 (validator finding #2) — `store.ts`'s ownership gate used to resolve "this
 * device's installId" via `readInstallIdentity()` directly, on both the read side
 * (`quarantineUnusableIndex`, reached from `readIndex`) and the write side (`writeIndexOwner`, reached
 * from `writeIndex`). Two bugs followed:
 *
 *   P3 — `readInstallIdentity()` persists a freshly-minted identity.json the first time it finds none.
 *   Calling it from the READ path meant a plain `readIndex()` could create `identity.json` as a side
 *   effect, before the app had ever done anything that should touch userData.
 *
 *   P4 — if userData can never be written, `readInstallIdentity()` returns a brand-new `randomUUID()` on
 *   EVERY call. Without memoisation, `writeIndex` would stamp a different id on every write, and the next
 *   `quarantineUnusableIndex` comparison would mint yet another id that could never match what was just
 *   stamped — this device's own (merely torn) `index.json` would be misread as foreign and left
 *   quarantined forever, silently breaking the very self-healing MQA-175 exists to provide.
 *
 * Each test below gets its OWN userData directory (never the shared per-worker sandbox default — other
 * test files in the same worker may already have stamped a real identity.json there) so "no identity
 * persisted yet" is a real, controlled precondition rather than an accident of test order.
 */

const ENC_MARKER_V2 = Buffer.from('ATKENC2\n', 'utf8')

/** A v2 envelope whose ciphertext auth tag no longer matches — undecryptable, same shape as the
 *  MQA-175 field fixture, without needing the full mqa-175 test file's helpers. */
function poisonedIndexBytes(): Buffer {
  const contentKey = randomBytes(32)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', contentKey, iv)
  const ct = Buffer.concat([
    cipher.update(JSON.stringify({ schema_version: 5, ingested: {} }), 'utf8'),
    cipher.final()
  ])
  ct[0] ^= 0xff
  const env = {
    v: 2,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ct: ct.toString('base64'),
    kLocal: 'S:' + Buffer.from(`enc:${contentKey.toString('base64')}`, 'utf8').toString('base64')
  }
  return Buffer.concat([ENC_MARKER_V2, Buffer.from(JSON.stringify(env), 'utf8')])
}

describe('W0-HERMETIC round 1 — installId resolution: no read-side write, stable across calls', () => {
  let folder: string
  let userData: string
  let s: Settings

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'asktoto-installid-'))
    userData = mkdtempSync(join(tmpdir(), 'asktoto-installid-ud-'))
    vi.mocked(app.getPath).mockImplementation((n: string) => (n === 'userData' ? userData : join(userData, n)))
    s = { meetingsFolder: folder } as Settings
    mkdirSync(join(folder, '.brain'), { recursive: true })
  })
  afterEach(() => {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('P3 — readIndex on a foreign-owned index.json never creates identity.json', () => {
    const idPath = join(userData, 'identity.json')
    expect(existsSync(idPath)).toBe(false)

    writeFileSync(
      join(brainDir(s), 'index.owner.json'),
      JSON.stringify({ installId: '00000000-0000-4000-8000-000000000003', updatedAt: new Date().toISOString() })
    )
    writeFileSync(join(brainDir(s), 'index.json'), poisonedIndexBytes())

    const idx = readIndex(s)

    expect(idx.ingested).toEqual({}) // in-memory-only empty index — file left alone
    expect(existsSync(idPath)).toBe(false) // the read never minted or persisted an identity
  })

  it('P4 — an install whose userData can never persist still recognises and quarantines its OWN corrupt index.json', async () => {
    // Make every persist() attempt inside license/install.ts fail: userData's PARENT is a plain file,
    // so mkdirSync(..., { recursive: true }) throws ENOTDIR on every single call, exactly like a locked
    // or unwritable profile directory in the field.
    const blocker = join(userData, 'blocker-is-a-file')
    writeFileSync(blocker, 'x')
    vi.mocked(app.getPath).mockImplementation((n: string) => (n === 'userData' ? join(blocker, 'ud') : join(userData, n)))

    // First-ever write in this process: writeIndexOwner has to resolve "this device's id" with nothing
    // on disk to peek and no way to persist one — it mints an in-memory-only id and must remember it.
    await writeIndex(s, readIndex(s))
    const ownerAfterFirstWrite = JSON.parse(
      readFileSync(join(brainDir(s), 'index.owner.json'), 'utf8')
    ) as { installId: string }

    // The SAME device's index.json now tears (interrupted write, disk full, whatever) — genuinely its
    // own corruption, nothing to do with another device.
    const primary = join(brainDir(s), 'index.json')
    const ownCorruptBytes = poisonedIndexBytes()
    writeFileSync(primary, ownCorruptBytes)

    const idx = readIndex(s)

    // Without memoisation this reads as "foreign" (a fresh random id every call never matches what was
    // just stamped) and the file would be left in place forever, unhealed. With it, the same in-memory id
    // is reused for the comparison, so the gate recognises this as its own file and quarantines it exactly
    // like the no-sidecar backward-compatible case.
    expect(idx.ingested).toEqual({})
    expect(existsSync(primary)).toBe(false)
    const preserved = readdirSync(brainDir(s)).filter((f) => /^index\.corrupt-.*\.json$/.test(f))
    expect(preserved).toHaveLength(1)
    expect(readFileSync(join(brainDir(s), preserved[0]))).toEqual(ownCorruptBytes)

    // A second write in the same session stamps the identical id again (still memoised, not re-rolled).
    await writeIndex(s, readIndex(s))
    const ownerAfterSecondWrite = JSON.parse(
      readFileSync(join(brainDir(s), 'index.owner.json'), 'utf8')
    ) as { installId: string }
    expect(ownerAfterSecondWrite.installId).toBe(ownerAfterFirstWrite.installId)
  })
})

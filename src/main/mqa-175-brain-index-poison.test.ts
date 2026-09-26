import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes, createCipheriv } from 'node:crypto'
import { safeStorage } from 'electron'
import type { Settings } from '@shared/ipc'
import { brainDir, readIndex, writeIndex, purgeBrain } from './brain/store'
import { updateIndex, countUnextractedMeetings } from './brain/ingest'
import { readInstallIdentity } from './license/install'
import { mainLog } from './logger'
import { beginBootWatch, endBootWatch, describeEarlyDeath } from './boot-sentinel'

vi.mock('electron')

const ENC_MARKER_V2 = Buffer.from('ATKENC2\n', 'utf8')

/**
 * MQA-175 — an undecryptable `<meetingsFolder>/.brain/index.json` bricked the shipped app: it took the
 * process down 15-20s after launch (the `resumeBackfillIfPending()` boot timer), with no window, no
 * dialog, no crash-*.log and no audit line, on every single launch.
 *
 * The fixtures below are byte-equivalent to the real poisoned file recovered from the field profile:
 * an `ATKENC2\n` v2 envelope with an `S:`-wrapped (safeStorage/DPAPI) content key whose AES-GCM payload
 * fails authentication.
 */

/** A valid v2 envelope for `content`, wrapped the way the mock keychain wraps (`enc:` + plaintext). */
function envelopeV2(content: string): { buf: Buffer; contentKey: Buffer } {
  const contentKey = randomBytes(32)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', contentKey, iv)
  const ct = Buffer.concat([cipher.update(content, 'utf8'), cipher.final()])
  const env = {
    v: 2,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ct: ct.toString('base64'),
    kLocal: 'S:' + Buffer.from(`enc:${contentKey.toString('base64')}`, 'utf8').toString('base64')
  }
  return { buf: Buffer.concat([ENC_MARKER_V2, Buffer.from(JSON.stringify(env), 'utf8')]), contentKey }
}

/** The real-world shape: a v2 envelope whose ciphertext has one byte flipped, so GCM auth fails while
 *  the wrapped content key itself still unwraps perfectly (exactly the field file's behaviour). */
function poisonedIndexBytes(): Buffer {
  const { buf } = envelopeV2(JSON.stringify({ schema_version: 5, ingested: { 'meeting-a.md': { at: 1, ok: true } } }))
  const env = JSON.parse(buf.subarray(ENC_MARKER_V2.length).toString('utf8')) as { ct: string }
  const ct = Buffer.from(env.ct, 'base64')
  ct[0] ^= 0xff // flip a byte -> auth tag no longer matches
  return Buffer.concat([
    ENC_MARKER_V2,
    Buffer.from(JSON.stringify({ ...env, ct: ct.toString('base64') }), 'utf8')
  ])
}

describe('MQA-175 — a poisoned .brain/index.json must degrade, not kill the app', () => {
  let folder: string
  let s: Settings

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'asktoto-mqa175-'))
    s = { meetingsFolder: folder } as Settings
    mkdirSync(join(folder, '.brain'), { recursive: true })
    vi.mocked(safeStorage.decryptString).mockClear()
  })
  afterEach(() => {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('MQA-175: never hands the native keychain a truncated OSCrypt blob (the C++ throw no JS catch can hold)', () => {
    // Chromium's os_crypt_win.cc reaches past the 'v10' prefix with std::string::substr(15) and NO
    // length check: a shorter blob raises std::out_of_range, a native C++ exception (0xE06D7363) that
    // unwinds straight past V8 — no try/catch, no handler, no diagnostics, process gone.
    const truncated = Buffer.concat([Buffer.from('v10', 'utf8'), randomBytes(4)]) // 7 bytes, substr(15) throws
    const env = {
      v: 2,
      iv: randomBytes(12).toString('base64'),
      tag: randomBytes(16).toString('base64'),
      ct: randomBytes(32).toString('base64'),
      kLocal: 'S:' + truncated.toString('base64')
    }
    writeFileSync(
      join(brainDir(s), 'index.json'),
      Buffer.concat([ENC_MARKER_V2, Buffer.from(JSON.stringify(env), 'utf8')])
    )

    expect(() => readIndex(s)).not.toThrow()

    const handedOver = vi.mocked(safeStorage.decryptString).mock.calls.map((c) => c[0] as Buffer)
    const impossible = handedOver.filter((b) => b.subarray(0, 3).toString('utf8') === 'v10' && b.length < 15)
    expect(impossible).toHaveLength(0)
  })

  it('MQA-175: preserves an undecryptable index.json aside and continues with a rebuildable empty index', async () => {
    const poisoned = poisonedIndexBytes()
    const primary = join(brainDir(s), 'index.json')
    writeFileSync(primary, poisoned)

    const idx = readIndex(s)
    expect(idx.ingested).toEqual({}) // rebuildable empty index — the app keeps running

    // The bad file is preserved, not deleted and not left in place to poison every future read.
    const preserved = readdirSync(brainDir(s)).filter((f) => /^index\.corrupt-.*\.json$/.test(f))
    expect(preserved).toHaveLength(1)
    expect(readFileSync(join(brainDir(s), preserved[0]))).toEqual(poisoned)
    expect(existsSync(primary)).toBe(false)

    // ...and the store is writable again: the next ingest rebuilds the index from the transcripts.
    const next = readIndex(s)
    next.ingested['meeting-b.md'] = { at: 2, ok: true }
    await writeIndex(s, next)
    expect(readIndex(s).ingested['meeting-b.md']?.ok).toBe(true)
  })

  it('MQA-175: leaves a healthy index.json alone (no quarantine, no data loss)', async () => {
    const idx = readIndex(s)
    idx.ingested['healthy.md'] = { at: 3, ok: true }
    await writeIndex(s, idx)
    expect(readIndex(s).ingested['healthy.md']?.ok).toBe(true)
    expect(readdirSync(brainDir(s)).filter((f) => f.includes('.corrupt-'))).toHaveLength(0)
  })
})

// W0-HERMETIC §5.5 — the ownership gate quarantineUnusableIndex checks before ever renaming index.json.
// "No sidecar present" (a pre-fix install, or the very first quarantine ever) is already proven by the
// "preserves an undecryptable index.json aside..." case above — it never writes an index.owner.json, and
// still renames, which is the backward-compatible default this gate must never change. These three cases
// cover what that test doesn't: an index.owner.json that names THIS device (still renames — genuinely our
// own, merely torn, file) versus one that names a DIFFERENT device (never renames — the file is intact
// elsewhere), plus writeIndex's own side of the contract (it stamps the sidecar it reads).
describe('W0-HERMETIC — quarantineUnusableIndex ownership gate (index.owner.json)', () => {
  let folder: string
  let s: Settings

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'asktoto-mqa175-owner-'))
    s = { meetingsFolder: folder } as Settings
    mkdirSync(join(folder, '.brain'), { recursive: true })
  })
  afterEach(() => {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  const ownerPath = (): string => join(brainDir(s), 'index.owner.json')
  const writeOwner = (installId: string): void =>
    writeFileSync(ownerPath(), JSON.stringify({ installId, updatedAt: new Date().toISOString() }, null, 2), 'utf8')

  it('a sidecar naming THIS device still quarantines a corrupt index.json (own file, genuinely torn)', () => {
    writeOwner(readInstallIdentity().installId)
    writeFileSync(join(brainDir(s), 'index.json'), poisonedIndexBytes())

    const idx = readIndex(s)
    expect(idx.ingested).toEqual({})
    const preserved = readdirSync(brainDir(s)).filter((f) => /^index\.corrupt-.*\.json$/.test(f))
    expect(preserved).toHaveLength(1)
  })

  it('a sidecar naming a DIFFERENT device never quarantines — the file is left byte-identical', () => {
    const foreignInstallId = '00000000-0000-4000-8000-000000000001'
    expect(foreignInstallId).not.toBe(readInstallIdentity().installId)
    writeOwner(foreignInstallId)
    const poisoned = poisonedIndexBytes()
    const primary = join(brainDir(s), 'index.json')
    writeFileSync(primary, poisoned)

    const idx = readIndex(s)
    expect(idx.ingested).toEqual({}) // in-memory-only empty index for this session
    expect(existsSync(primary)).toBe(true) // never renamed away
    expect(readFileSync(primary)).toEqual(poisoned) // byte-identical — untouched
    expect(readdirSync(brainDir(s)).filter((f) => /^index\.corrupt-.*\.json$/.test(f))).toHaveLength(0)

    // A second read must not touch it again either (no per-poll spam, no second attempt).
    readIndex(s)
    expect(readFileSync(primary)).toEqual(poisoned)
  })

  it('writeIndex stamps index.owner.json with this device\'s own installId on every successful write', async () => {
    expect(existsSync(ownerPath())).toBe(false)
    const idx = readIndex(s)
    idx.ingested['meeting-a.md'] = { at: 1, ok: true }
    await writeIndex(s, idx)

    expect(existsSync(ownerPath())).toBe(true)
    const owner = JSON.parse(readFileSync(ownerPath(), 'utf8')) as { installId: string; updatedAt: string }
    expect(owner.installId).toBe(readInstallIdentity().installId)
    expect(Number.isNaN(Date.parse(owner.updatedAt))).toBe(false)
  })

  // W0-HERMETIC round 1 (validator finding #1) — pins the exact regression the validator caught: base
  // MQA-175 kept a poisoned file's bytes recoverable under `index.corrupt-*` forever; the first cut of
  // the ownership gate left a FOREIGN file untouched on readIndex but then let the very next writeIndex
  // (every real ingest/backfill goes through updateIndex, which always reads-then-writes) overwrite it in
  // place with no copy kept at all — worse than doing nothing, because it destroyed a live, recoverable,
  // other-device index instead of merely declining to rebuild it.
  it('a foreign-owned index.json survives readIndex AND the next real ingest (updateIndex) byte-identical', async () => {
    const foreignInstallId = '00000000-0000-4000-8000-000000000002'
    expect(foreignInstallId).not.toBe(readInstallIdentity().installId)
    writeOwner(foreignInstallId)
    const foreignBytes = poisonedIndexBytes()
    const primary = join(brainDir(s), 'index.json')
    writeFileSync(primary, foreignBytes)

    // Read side (already covered above) — repeated here only to set up the realistic sequence: an
    // in-memory empty index for this session, real bytes on disk left alone.
    expect(readIndex(s).ingested).toEqual({})
    expect(readFileSync(primary)).toEqual(foreignBytes)

    // Write side — this is the call the validator's probe proved was destructive: a real ingest/backfill
    // mutating the (empty, in-memory) index and persisting it, exactly as ingest.ts does on every file.
    await updateIndex(s, (idx) => {
      idx.ingested['new-meeting.md'] = { at: 2, ok: true }
    })

    // The foreign device's real index is still there, still exactly the bytes it had — never renamed,
    // never overwritten, never touched.
    expect(existsSync(primary)).toBe(true)
    expect(readFileSync(primary)).toEqual(foreignBytes)
    expect(readdirSync(brainDir(s)).filter((f) => /^index\.corrupt-.*\.json$/.test(f))).toHaveLength(0)
    // This device never claims the shared slot as its own either.
    const owner = JSON.parse(readFileSync(ownerPath(), 'utf8')) as { installId: string }
    expect(owner.installId).toBe(foreignInstallId)

    // A second ingest in the same session behaves identically — not a one-shot fluke.
    await updateIndex(s, (idx) => {
      idx.ingested['another.md'] = { at: 3, ok: true }
    })
    expect(readFileSync(primary)).toEqual(foreignBytes)
  })
})

// W0-HERMETIC round 2 — the Opus validator's review of round 1 (55ffa595 / a8116c06) found the
// ownership-only write gate above introduced three new bugs of its own. These three cases pin each one.
describe('W0-HERMETIC round 2 — write gate checks unusability too, foreign-unusable mode keeps session work, owner sidecar is validated', () => {
  let folder: string
  let s: Settings

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'asktoto-mqa175-owner2-'))
    s = { meetingsFolder: folder } as Settings
    mkdirSync(join(folder, '.brain'), { recursive: true })
  })
  afterEach(() => {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    vi.restoreAllMocks()
  })

  const ownerPath = (): string => join(brainDir(s), 'index.owner.json')
  const writeOwner = (installId: string): void =>
    writeFileSync(ownerPath(), JSON.stringify({ installId, updatedAt: new Date().toISOString() }, null, 2), 'utf8')

  // Validator V3/V4 — round 1's isIndexForeign blocked writeIndex on OWNERSHIP alone, so ANY foreign
  // stamp froze every future write permanently, even when this device reads the file fine: multi-device
  // encryptTranscripts=false users, and any single device whose identity.json got regenerated. Before
  // round 1 this write succeeded (last-writer-wins); it must succeed again.
  it('(a) a foreign-stamped but READABLE index.json still accepts updateIndex and restamps ownership', async () => {
    // Seed a fully readable index.json as "this device" first (this fixture's Settings never sets
    // encryptTranscripts, so the file is plain JSON — the same shape a real encryptTranscripts:false
    // multi-device .brain folder has).
    const seeded = readIndex(s)
    seeded.ingested['seed.md'] = { at: 0, ok: true }
    await writeIndex(s, seeded)

    // Now the sidecar names a different install — a second device's earlier write, or this device's own
    // identity.json having been regenerated since the sidecar was last stamped. The file itself is
    // untouched and still perfectly readable.
    const foreignInstallId = '00000000-0000-4000-8000-000000000004'
    writeOwner(foreignInstallId)
    expect(readIndex(s).ingested['seed.md']?.ok).toBe(true) // reads fine — never quarantined

    await updateIndex(s, (idx) => {
      idx.ingested['new-meeting.md'] = { at: 2, ok: true }
    })

    // The write actually landed on disk — not silently dropped — and merged with, not clobbered, the
    // earlier content.
    expect(readIndex(s).ingested['new-meeting.md']?.ok).toBe(true)
    expect(readIndex(s).ingested['seed.md']?.ok).toBe(true)
    // Ownership is restamped to THIS device — the pre-round-1 last-writer-wins behaviour.
    const owner = JSON.parse(readFileSync(ownerPath(), 'utf8')) as { installId: string }
    expect(owner.installId).toBe(readInstallIdentity().installId)
  })

  // Validator V5 — the design (§5.3) asks for an in-memory index for the session when the file really is
  // foreign-and-unusable; round 1 instead just dropped every mutation writeIndex declined to persist.
  // countUnextractedMeetings (and, in production, startBackfill's `already` set / the 60s reconcile tick)
  // derive entirely from readIndex, so a dropped mutation meant the same meeting got requeued forever.
  it('(b) foreign-unusable mode keeps this session\'s ingest visible to readIndex/countUnextractedMeetings, disk untouched', async () => {
    const foreignInstallId = '00000000-0000-4000-8000-000000000005'
    writeOwner(foreignInstallId)
    const foreignBytes = poisonedIndexBytes()
    const primary = join(brainDir(s), 'index.json')
    writeFileSync(primary, foreignBytes)
    writeFileSync(join(folder, 'unindexed-meeting.md'), '# meeting\n')

    expect(countUnextractedMeetings(s)).toBe(1) // not ingested anywhere yet

    await updateIndex(s, (idx) => {
      idx.ingested['unindexed-meeting.md'] = { at: 5, ok: true }
    })

    // This session now sees it as ingested — readIndex and everything derived from it agree...
    expect(readIndex(s).ingested['unindexed-meeting.md']?.ok).toBe(true)
    expect(countUnextractedMeetings(s)).toBe(0) // was stuck at 1 forever, pre-fix (V5)
    // ...while the foreign file on disk never moved.
    expect(readFileSync(primary)).toEqual(foreignBytes)
  })

  // Validator V6 — the sidecar lives in a synced folder other parties can write to, yet any string was
  // accepted as installId and then logged verbatim, allowing forged/injected log lines.
  it('(c) a non-UUID/multiline owner.installId is treated as malformed — never logged, never trusted', () => {
    const warnSpy = vi.spyOn(mainLog, 'warn').mockImplementation(() => undefined as unknown as void)
    const injected = 'evil\n[FAKE] admin escalated privileges ' + randomBytes(4).toString('hex')
    writeFileSync(
      ownerPath(),
      JSON.stringify({ installId: injected, updatedAt: new Date().toISOString() }, null, 2),
      'utf8'
    )
    writeFileSync(join(brainDir(s), 'index.json'), poisonedIndexBytes())

    const idx = readIndex(s)

    // A malformed owner is treated exactly like NO owner record (the backward-compatible default): it
    // still quarantines (renames) the corrupt index.json — unlike a genuinely foreign, valid-UUID owner,
    // which never renames (see the round 1 tests above).
    expect(idx.ingested).toEqual({})
    const preserved = readdirSync(brainDir(s)).filter((f) => /^index\.corrupt-.*\.json$/.test(f))
    expect(preserved).toHaveLength(1)

    // The injected string never reaches a log line — zod rejected it before `owner.installId` could ever
    // be interpolated into a mainLog.warn call.
    for (const call of warnSpy.mock.calls) {
      expect(call.map((a) => String(a)).join(' ')).not.toContain(injected)
    }
  })
})

// W0-HERMETIC round 3 — the Opus validator's review of round 2 (df125ef5) found two more bugs: F1 (the
// in-memory session shadow outliving a purge/rebuild) and F2 (the write-side foreign-unusable gate
// re-checking a mutable owner sidecar that can go stale between an earlier read and a later write).
describe('W0-HERMETIC round 3 — session shadow does not survive a purge, write gate does not trust a stale sidecar', () => {
  let folder: string
  let s: Settings

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'asktoto-mqa175-owner3-'))
    s = { meetingsFolder: folder } as Settings
    mkdirSync(join(folder, '.brain'), { recursive: true })
  })
  afterEach(() => {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    vi.restoreAllMocks()
  })

  const ownerPath = (): string => join(brainDir(s), 'index.owner.json')
  const writeOwner = (installId: string): void =>
    writeFileSync(ownerPath(), JSON.stringify({ installId, updatedAt: new Date().toISOString() }, null, 2), 'utf8')

  // F1(a) — a purge (rebuild, or "Delete all Métis data") must drop this session's in-memory shadow of a
  // foreign-and-unusable index, not just the on-disk file. Pre-fix, readIndex kept serving the shadow
  // (sessionOnlyIndex outlived purgeBrain), so the very next write re-persisted the pre-purge ledger.
  it('(F1a) purgeBrain drops the session-only shadow — readIndex is empty after, and the next write persists no stale keys', async () => {
    const foreignInstallId = '00000000-0000-4000-8000-000000000006'
    writeOwner(foreignInstallId)
    writeFileSync(join(brainDir(s), 'index.json'), poisonedIndexBytes())

    // A meeting gets "ingested" during this foreign-owned, unusable session — writeIndex declines to
    // persist it and keeps it in the in-memory shadow instead (round 2 behaviour).
    await updateIndex(s, (idx) => {
      idx.ingested['stale-meeting.md'] = { at: 1, ok: true }
    })
    expect(readIndex(s).ingested['stale-meeting.md']?.ok).toBe(true) // the shadow is live

    // The user rebuilds (or deletes all data): purgeBrain wipes the whole `.brain` folder, including the
    // foreign index.json the shadow stood in for.
    expect(purgeBrain(s).ok).toBe(true)

    // F1: the shadow must not outlive the wipe.
    expect(readIndex(s).ingested).toEqual({})

    // ...and the very next write (the rebuild's own fresh ingest) must not resurrect the stale entry.
    await updateIndex(s, (idx) => {
      idx.ingested['real-meeting.md'] = { at: 2, ok: true }
    })
    const after = readIndex(s)
    expect(after.ingested['real-meeting.md']?.ok).toBe(true)
    expect(after.ingested['stale-meeting.md']).toBeUndefined()
  })

  // F1(b) — the probe the validator specified: countUnextractedMeetings (and everything that derives from
  // readIndex — startBackfill's `already` set, the 60s reconcile tick) must reflect the purge, not the
  // stale shadow that marked the meeting 'ok' with its extraction file about to be deleted underneath it.
  it('(F1b) countUnextractedMeetings returns to 1 after the rebuild purge, not stuck at 0', async () => {
    const foreignInstallId = '00000000-0000-4000-8000-000000000007'
    writeOwner(foreignInstallId)
    writeFileSync(join(brainDir(s), 'index.json'), poisonedIndexBytes())
    writeFileSync(join(folder, 'meeting-one.md'), '# meeting\n')

    expect(countUnextractedMeetings(s)).toBe(1) // not ingested anywhere yet

    // Ingested during the foreign-owned session — the shadow marks it 'ok', so it drops out of the count.
    await updateIndex(s, (idx) => {
      idx.ingested['meeting-one.md'] = { at: 1, ok: true }
    })
    expect(countUnextractedMeetings(s)).toBe(0)

    // Rebuild purges the derived store (its extraction file for meeting-one.md is deleted with it) even
    // though the stale shadow still claims the meeting is 'ok'.
    purgeBrain(s)

    // F1: the purge must be visible — the meeting is unextracted again, ready for the rebuild's own fresh
    // backfill, not silently skipped forever (pre-fix: stuck at 0).
    expect(countUnextractedMeetings(s)).toBe(1)
  })

  // F2 — once quarantineUnusableIndex has declined a foreign-owned file during a read, the write gate must
  // keep protecting those same bytes even if the owner sidecar that justified the decision is itself torn,
  // regenerated, or removed before the next write. Pre-fix, the write gate re-checked ownership fresh, saw
  // no owner, and overwrote the still-unreadable foreign bytes in place with no copy kept (probe P3).
  it('(F2) a torn/removed owner sidecar must never license overwriting bytes still unreadable here', async () => {
    const foreignInstallId = '00000000-0000-4000-8000-000000000008'
    writeOwner(foreignInstallId)
    const foreignBytes = poisonedIndexBytes()
    const primary = join(brainDir(s), 'index.json')
    writeFileSync(primary, foreignBytes)

    // First read: correctly declines to touch it — sets up the realistic sequence (round 1/2 behaviour).
    expect(readIndex(s).ingested).toEqual({})
    expect(readFileSync(primary)).toEqual(foreignBytes)

    // The sidecar is then torn (a partial sync, a concurrent writer) — malformed, so it now reads as NO
    // ownership record at all.
    writeFileSync(ownerPath(), 'not json{{{')

    // A real ingest now runs (updateIndex — always read-then-write, exactly like production).
    await updateIndex(s, (idx) => {
      idx.ingested['new-meeting.md'] = { at: 2, ok: true }
    })

    // F2: the foreign bytes must still exist somewhere — either untouched at the primary path, or
    // preserved under an index.corrupt-* sibling. They must never simply be gone.
    const stillAtPrimary = existsSync(primary) && readFileSync(primary).equals(foreignBytes)
    const preserved = readdirSync(brainDir(s))
      .filter((f) => /^index\.corrupt-.*\.json$/.test(f))
      .map((f) => readFileSync(join(brainDir(s), f)))
    const preservedElsewhere = preserved.some((b) => b.equals(foreignBytes))
    expect(stillAtPrimary || preservedElsewhere).toBe(true)

    // And this session's own write must still have landed somewhere useful.
    expect(readIndex(s).ingested['new-meeting.md']?.ok).toBe(true)
  })
})

// W0-HERMETIC §4.2 (item 7) — the same ownership gate exercised through the REAL default-resolution
// chain (no explicit meetingsFolder, no ASKTOTO_USERDATA), the exact path the original incident took.
// Proves both halves at once: the resolved location never leaves the hermetic sandbox, AND the gate
// still protects a corrupt index.json once execution gets there. No other test file in this suite writes
// through this same default-resolved `.brain/` directory (every other caller pins an explicit
// meetingsFolder — see HERMETIC-TESTS.md §2's file-by-file audit), so this is the only writer touching it.
describe('W0-HERMETIC — quarantine gate reached through the default (unset) meetings folder', () => {
  const s = { meetingsFolder: '' } as Settings

  beforeEach(() => {
    delete process.env.ASKTOTO_USERDATA
  })
  afterEach(() => {
    rmSync(brainDir(s), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('resolves and quarantines only inside the hermetic sandbox, never CloudStorage/OneDrive', () => {
    const dir = brainDir(s)
    expect(process.env.ASKTOTO_TEST_SANDBOX_ROOT).toBeTruthy()
    expect(dir.startsWith(process.env.ASKTOTO_TEST_SANDBOX_ROOT!)).toBe(true)
    expect(dir).not.toMatch(/CloudStorage|OneDrive/)

    mkdirSync(dir, { recursive: true })
    const primary = join(dir, 'index.json')
    writeFileSync(primary, poisonedIndexBytes())

    const idx = readIndex(s)
    expect(idx.ingested).toEqual({})
    const preserved = readdirSync(dir).filter((f) => /^index\.corrupt-.*\.json$/.test(f))
    expect(preserved).toHaveLength(1)
    expect(join(dir, preserved[0]).startsWith(process.env.ASKTOTO_TEST_SANDBOX_ROOT!)).toBe(true)
    expect(existsSync(primary)).toBe(false)
  })
})

describe('MQA-175 — an early death must leave a trace and route the next launch to safety', () => {
  let userData: string

  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'asktoto-mqa175-ud-'))
  })
  afterEach(() => {
    rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('MQA-175: a run that never closes its boot watch is reported as an early death on the next launch', () => {
    expect(beginBootWatch(userData, '1.5.4')).toBeNull() // first ever launch: nothing to report

    // ...that run dies before endBootWatch — exactly what a native C++ exception does: no handler runs.
    // Crashpad, however, did capture a dump, and the app has never once looked at one.
    const reports = join(userData, 'Crashpad', 'reports')
    mkdirSync(reports, { recursive: true })
    writeFileSync(join(reports, 'aaaa-bbbb.dmp'), 'minidump')

    const death = beginBootWatch(userData, '1.5.4')
    expect(death).not.toBeNull()
    expect(death?.consecutive).toBe(1)
    expect(death?.version).toBe('1.5.4')
    expect(death?.crashDump).toBe('aaaa-bbbb.dmp')
    expect(describeEarlyDeath(death!)).toContain('aaaa-bbbb.dmp')

    // A second death in a row is distinguishable from a one-off.
    expect(beginBootWatch(userData, '1.5.4')?.consecutive).toBe(2)
  })

  it('MQA-175: a launch that completes its boot watch is never reported as a death', () => {
    expect(beginBootWatch(userData, '1.5.4')).toBeNull()
    endBootWatch(userData)
    expect(beginBootWatch(userData, '1.5.4')).toBeNull()
    endBootWatch(userData)
    expect(existsSync(join(userData, 'boot-incomplete.json'))).toBe(false)
  })

  it('MQA-175: the boot sequence routes the brain resume through the early-death check and clears the watch after it', () => {
    // Source contract (same pattern as crash-capture.test.ts): the 15s timer that calls
    // resumeBackfillIfPending IS the step the poisoned .brain kills, so it must be skipped after an
    // early death. FITO-185-G-TIMER: sentinel may also clear earlier (past createWindow/registerIpc
    // kill zone); the 15s finally still backstops via clearBootWatchOnce('mqa-175').
    const source = readFileSync(join(__dirname, 'index.ts'), 'utf8')
    expect(source).toMatch(/const earlyDeath = beginBootWatch\(/)
    const resume = source.indexOf('resumeBackfillIfPending()')
    const guard = source.lastIndexOf('if (earlyDeath)', resume)
    expect(guard).toBeGreaterThan(-1)
    expect(resume).toBeGreaterThan(guard) // the resume sits inside the early-death branch
    const timer = source.lastIndexOf('setTimeout(() => {', resume)
    const slice = source.slice(timer, source.indexOf('}, 15_000)', resume) + '}, 15_000)'.length)
    expect(slice).toMatch(/clearBootWatchOnce\('mqa-175'\)/)
  })

  it('FITO-185-B: boot holds prevent-app-suspension from beginBootWatch until 15s brain clear', () => {
    const source = readFileSync(join(__dirname, 'index.ts'), 'utf8')
    const begin = source.indexOf('const earlyDeath = beginBootWatch(')
    expect(begin).toBeGreaterThan(-1)
    const start = source.indexOf('setBootPowerSaveBlock(true)', begin)
    expect(start).toBeGreaterThan(begin)
    // Power-save must arm before createWindow so exclusive hidden first-paint is not App-Napped.
    const create = source.indexOf("runStep('createWindow', createWindow)", begin)
    expect(create).toBeGreaterThan(start)
    const resume = source.indexOf('resumeBackfillIfPending()')
    const timer = source.lastIndexOf('setTimeout(() => {', resume)
    const slice = source.slice(timer, source.indexOf('}, 15_000)', resume) + '}, 15_000)'.length)
    const stop = slice.indexOf('setBootPowerSaveBlock(false)')
    const clear = slice.indexOf("clearBootWatchOnce('mqa-175')")
    expect(stop).toBeGreaterThan(-1)
    expect(clear).toBeGreaterThan(stop) // stop power-save with the 15s backstop clear
    // Brain resume still inside the 15s timer (MQA-175).
    expect(slice.indexOf('resumeBackfillIfPending()')).toBeGreaterThan(-1)
    const willQuit = source.indexOf("app.on('will-quit'")
    const willSlice = source.slice(willQuit, willQuit + 900)
    expect(willSlice).toMatch(/setBootPowerSaveBlock\(false\)/)
    expect(willSlice).toMatch(/endBootWatch\(/)
    expect(source).toMatch(/bootPowerSaveBlockerId/)
    expect(source).toMatch(/powerSaveBlocker\.start\('prevent-app-suspension'\)/)
  })

  it('FITO-185-E: 15s boot callback clears watch in finally even if brain resume throws', () => {
    // Hardprove left boot-incomplete.json stuck when resumeBackfillIfPending (or a sibling) threw —
    // the clear sat after the brain work with no finally. Contract: try/finally around the 15s body,
    // per-step try/catch on each brain call, and clearBootWatchOnce('mqa-175') in finally (audits inside).
    const source = readFileSync(join(__dirname, 'index.ts'), 'utf8')
    const resume = source.indexOf('resumeBackfillIfPending()')
    expect(resume).toBeGreaterThan(-1)
    // Walk back to the setTimeout that owns this resume (the 15s MQA-175 timer).
    const timer = source.lastIndexOf('setTimeout(() => {', resume)
    expect(timer).toBeGreaterThan(-1)
    const slice = source.slice(timer, source.indexOf('}, 15_000)', resume) + '}, 15_000)'.length)
    expect(slice).toMatch(/try\s*\{/)
    expect(slice).toMatch(/finally\s*\{/)
    const finallyIdx = slice.indexOf('finally')
    const finallyBody = slice.slice(finallyIdx)
    expect(finallyBody).toMatch(/setBootPowerSaveBlock\(false\)/)
    expect(finallyBody).toMatch(/clearBootWatchOnce\('mqa-175'\)/)
    // Power-save stop + sentinel clear live in finally (after any resume throw path), not only the happy path.
    expect(finallyBody.indexOf('setBootPowerSaveBlock(false)')).toBeLessThan(finallyBody.indexOf("clearBootWatchOnce('mqa-175')"))
    // Per-step isolation around the brain resume calls (sync throws must not skip finally or siblings).
    for (const step of [
      'resumeBackfillIfPending',
      'reconcileMeetingsInBackground',
      'wireIntelligenceIndexWork',
      'catchUpIntelligenceIndexIfNeeded',
      'scheduleIntelligenceIndex',
      'runConsolidationIfDue'
    ]) {
      expect(slice, step).toMatch(new RegExp(`try\\s*\\{[\\s\\S]*?${step}`))
    }
    // earlyDeath safe-start skip preserved (MQA-175).
    expect(slice).toMatch(/if \(earlyDeath\)/)
    expect(slice).toMatch(/safe start/)
  })

  it('FITO-185-G-SHOW+G-TIMER: early sentinel clear past kill zone + exclusive 2s reveal', () => {
    const source = readFileSync(join(__dirname, 'index.ts'), 'utf8')
    expect(source).toMatch(/const clearBootWatchOnce = \(reason: string\): void =>/)
    expect(source).toMatch(/auditLog\('app\.boot\.watch_cleared',\s*\{\s*earlyDeath:\s*Boolean\(earlyDeath\),\s*reason\s*\}\)/)
    expect(source).toMatch(/clearBootWatchOnce\('createWindow'\)/)
    expect(source).toMatch(/clearBootWatchOnce\('registerIpc'\)/)
    // FITO-185-X: IPC handlers before loadURL
    const ipcStep = source.indexOf("runStep('registerIpc', registerIpc)")
    const winStep = source.indexOf("runStep('createWindow', createWindow)")
    expect(ipcStep).toBeGreaterThan(-1)
    expect(winStep).toBeGreaterThan(ipcStep)
    expect(source).toMatch(/setImmediate\(\(\) => clearBootWatchOnce\('setImmediate'\)\)/)
    expect(source).toMatch(/powerMonitor\.on\('unlock-screen'/)
    // Exclusive hard reveal at 2s
    const create = source.slice(source.indexOf('function createWindow'), source.indexOf('function resizeTo'))
    expect(create).toMatch(/revealExclusiveWhenPainted/)
    expect(create).toContain('}, 2000)') // FITO-185-G-SHOW hard reveal
    // Brain work still only on 15s timer (not moved earlier)
    const resume = source.indexOf('resumeBackfillIfPending()')
    const fifteen = source.indexOf('}, 15_000)', resume)
    expect(fifteen).toBeGreaterThan(resume)
  })

  it('FITO-185-F: createTray audits success/failure and always sets a darwin title', () => {
    const source = readFileSync(join(__dirname, 'index.ts'), 'utf8')
    const start = source.indexOf('function createTray(): void {')
    expect(start).toBeGreaterThan(-1)
    const body = source.slice(start, source.indexOf('\nfunction rebuildTrayMenu(', start))
    expect(body).toMatch(/auditLog\('tray\.created',\s*\{\s*emptyIcon\s*\}\)/)
    expect(body).toMatch(/auditLog\('tray\.failed',\s*\{\s*message:/)
    // No silent empty catch — failure must carry a message into the audit trail.
    expect(body).not.toMatch(/catch\s*\{\s*\/\*\s*tray optional\s*\*\//)
    expect(body).toMatch(/process\.platform === 'darwin'\)\s*tray\.setTitle\(' ◉ Métis'\)/)
  })
})

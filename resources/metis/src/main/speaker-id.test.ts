import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Mutable so the parakeet suite below can flip to the packaged layout (resourcesPath) without a second
// mock registration — vi.mock is hoisted per file, one electron stub has to serve both suites.
const electron = vi.hoisted(() => ({ app: { isPackaged: false, getPath: () => '/tmp' } }))
vi.mock('electron', () => electron)
vi.mock('./logger', () => ({
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  auditLog: vi.fn()
}))

import { createSpeakerId, isEchoBleed } from './speaker-id'
import type { SpeakerWindowAnalysis } from './speaker-turns'
import { sourceIndexOf } from '../../scripts/lib/source-layout'

/** Fake extractor: derives the "embedding" from the first sample value — window [v, ...] becomes a
 *  one-hot-ish vector along axis v, so tests choose voices by constructing windows. */
function fakeExtractor() {
  return {
    compute: async (samples: Float32Array): Promise<Float32Array | null> => {
      if (samples.length === 0) return null
      const v = new Float32Array(8)
      v[Math.round(samples[0])] = 1
      v[7] = 0.1 // small shared component so similarities are non-trivial
      return v
    }
  }
}

function windowFor(axis: number): Float32Array {
  return Float32Array.from([axis, 0.5, 0.5])
}

/** A reversible stand-in for the app's at-rest cipher: the ciphertext never contains the plaintext. */
const testSeal = {
  encrypt: (text: string): Buffer => Buffer.from(`SEAL1:${Buffer.from(text, 'utf8').reverse().toString('base64')}`),
  decrypt: (buf: Buffer): string => {
    const s = buf.toString('utf8')
    if (!s.startsWith('SEAL1:')) throw new Error('not sealed')
    return Buffer.from(s.slice(6), 'base64').reverse().toString('utf8')
  }
}

const TEST_SHA = 'e'.repeat(64)

/** An identifier whose owner has consented and whose Voice memory is on: the most permissive settings, so a test
 *  that still saves or names nobody proves the policy. */
function makeId(dir: string, opts: { extractor?: ReturnType<typeof fakeExtractor> | null; now?: () => number } = {}) {
  return createSpeakerId({
    createExtractor: () => (opts.extractor === undefined ? fakeExtractor() : opts.extractor),
    storePath: () => join(dir, 'voiceprints.json'),
    seal: testSeal,
    ownerVoiceConsented: () => true,
    voiceMemoryOn: () => true,
    modelSha: async () => TEST_SHA,
    now: opts.now
  })
}

/** The vector the fake extractor gives a window on `axis`. */
function voiceOf(axis: number): number[] {
  const v = new Array<number>(8).fill(0)
  v[axis] = 1
  v[7] = 0.1
  return v
}

/** Write a sealed version-2 store: voices kept (or not yet decided) from an earlier version, and an optional owner. */
function seedStore(
  dir: string,
  legacy: Array<{ label: string; axis: number; samples?: number; decision?: 'keep' | 'pending'; modelSha?: string }>,
  owner: { axis: number; modelSha?: string } | null = null
): void {
  const print = (axis: number, samples: number, modelSha: string) => ({
    centroid: voiceOf(axis),
    samples,
    modelSha,
    dim: 8
  })
  const store = {
    version: 2,
    owner: owner ? print(owner.axis, 3, owner.modelSha ?? TEST_SHA) : null,
    legacy: legacy.map((p, i) => ({
      id: `legacy-${i + 1}`,
      label: p.label,
      decision: p.decision ?? 'keep',
      ...print(p.axis, p.samples ?? 1, p.modelSha ?? TEST_SHA)
    }))
  }
  writeFileSync(join(dir, 'voiceprints.bin'), testSeal.encrypt(JSON.stringify(store)))
}

/** A meeting where the consenting owner is the only mic voice: the owner's print is learned at close. */
async function learnOwnerPrint(dir: string, key = 'live:own'): Promise<void> {
  const id = makeId(dir)
  id.createSession(key)
  for (let i = 0; i < 3; i++) await id.observeSessionOperatorWindow(key, windowFor(3), 'live')
  id.snapshotSession(key)
}

/** Let the construction-time model stamp and store move settle. */
async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'speaker-id-'))
})

describe('labelWindow', () => {
  it('labels un-enrolled voices with stable session cluster names', async () => {
    const id = makeId(dir)
    expect(await id.labelWindow(windowFor(0))).toMatchObject({ name: 'Speaker 1', source: 'cluster' })
    expect(await id.labelWindow(windowFor(3))).toMatchObject({ name: 'Speaker 2', source: 'cluster' })
    expect(await id.labelWindow(windowFor(0))).toMatchObject({ name: 'Speaker 1' })
  })

  it('prefers a kept earlier voice over a cluster label once the voice is known', async () => {
    seedStore(dir, [{ label: 'Jane Doe', axis: 2, samples: 2 }])
    const id = makeId(dir)
    const label = await id.labelWindow(windowFor(2))
    expect(label).toMatchObject({ name: 'Jane Doe', source: 'profile' })
    expect(label!.similarity).toBeGreaterThanOrEqual(0.55)
    // A different voice still clusters.
    expect(await id.labelWindow(windowFor(5))).toMatchObject({ source: 'cluster' })
  })

  it('kept earlier voices persist across instances (Voice memory survives restarts)', async () => {
    seedStore(dir, [{ label: 'Jane Doe', axis: 2 }])
    const fresh = makeId(dir)
    expect(fresh.listProfiles()).toEqual([{ name: 'Jane Doe', samples: 1 }])
    expect(await fresh.labelWindow(windowFor(2))).toMatchObject({ name: 'Jane Doe', source: 'profile' })
  })

  it('enrolling again reinforces nothing: enrol refuses every name (ISSUES 12:03, 12:06)', async () => {
    seedStore(dir, [{ label: 'Jane Doe', axis: 2 }])
    const id = makeId(dir)
    expect(await id.enroll('Jane Doe', [windowFor(2), windowFor(2)])).toBe(false)
    expect(id.listProfiles()).toEqual([{ name: 'Jane Doe', samples: 1 }])
  })

  it('deleteProfile removes the voiceprint (privacy contract)', async () => {
    seedStore(dir, [{ label: 'Jane Doe', axis: 2 }])
    const id = makeId(dir)
    expect(id.deleteProfile('Jane Doe')).toBe(true)
    expect(id.listProfiles()).toEqual([])
    expect(await id.labelWindow(windowFor(2))).toMatchObject({ source: 'cluster' })
    expect(id.deleteProfile('nobody')).toBe(false)
  })

  it('a >30min silence gap resets session labels (new meeting), kept names survive', async () => {
    let t = 1_000_000
    seedStore(dir, [{ label: 'Jane Doe', axis: 2 }])
    const id = makeId(dir, { now: () => t })
    expect((await id.labelWindow(windowFor(0)))!.name).toBe('Speaker 1')
    t += 31 * 60_000
    expect((await id.labelWindow(windowFor(5)))!.name).toBe('Speaker 1') // numbering restarted
    expect((await id.labelWindow(windowFor(2)))!.name).toBe('Jane Doe') // profiles unaffected
  })

  it('degrades to null when no extractor is available — transcription must never notice', async () => {
    const id = makeId(dir, { extractor: null })
    expect(await id.available()).toBe(false)
    expect(await id.labelWindow(windowFor(0))).toBeNull()
    expect(await id.enroll('X', [windowFor(0)])).toBe(false)
  })

  it('degenerate windows (empty audio) yield null, never a poisoned cluster', async () => {
    const id = makeId(dir)
    expect(await id.labelWindow(new Float32Array(0))).toBeNull()
    expect((await id.labelWindow(windowFor(0)))!.name).toBe('Speaker 1')
  })
})

describe('voiceprints are learned only with the owner consent', () => {
  /** What a caller that never asked the user builds: no consent and no Voice memory. */
  const withoutOptIn = () =>
    createSpeakerId({
      createExtractor: fakeExtractor,
      storePath: () => join(dir, 'voiceprints.json'),
      seal: testSeal,
      modelSha: async () => TEST_SHA
    })

  it('without consent, a meeting still gets session labels but writes no voiceprint', async () => {
    const id = withoutOptIn()
    for (let i = 0; i < 4; i++) {
      expect(await id.labelWindow(windowFor(2))).toMatchObject({ name: 'Speaker 1', source: 'cluster' })
    }
    for (let i = 0; i < 3; i++) await id.observeOperatorWindow(windowFor(3))
    expect(await id.labelWindow(windowFor(3))).toMatchObject({ echo: true })

    expect(id.autoEnrollFromLabeledWindows([{ clusterLabel: 'Speaker 1', name: 'Jane Doe' }])).toBe(0)
    expect(await id.enroll('Jane Doe', [windowFor(2)])).toBe(false)
    id.resetSession()
    expect(id.createSession('live:1')).toBe(true)
    for (let i = 0; i < 3; i++) {
      await id.observeSessionOperatorWindow('live:1', windowFor(3), 'live')
      await id.labelSessionWindow('live:1', windowFor(5), 'live')
    }
    const snapshot = id.snapshotSession('live:1')
    expect(snapshot).not.toBeNull()
    expect(id.enrollFromSnapshot(snapshot!, [{ clusterLabel: 'Speaker 1', name: 'Bob Smith' }])).toBe(0)
    expect(readdirSync(dir)).toEqual([])
  })

  it('keeps the voices of a store from an earlier version (migrated to the sealed file) but does not name them', async () => {
    const store = join(dir, 'voiceprints.json')
    const earlier = JSON.stringify({
      version: 1,
      profiles: [{ name: 'Jane Doe', centroid: [0, 0, 1, 0, 0, 0, 0, 0.1], samples: 4 }]
    })
    writeFileSync(store, earlier)
    const id = withoutOptIn()

    // Not yet decided, so dormant: the voice is a plain Speaker N, even with the earlier version's settings.
    expect(await id.labelWindow(windowFor(2))).toMatchObject({ name: 'Speaker 1', source: 'cluster' })
    expect(await id.enroll('Jane Doe', [windowFor(2)])).toBe(false)
    for (let i = 0; i < 3; i++) await id.labelWindow(windowFor(5))
    expect(id.autoEnrollFromLabeledWindows([{ clusterLabel: 'Speaker 2', name: 'Bob Smith' }])).toBe(0)
    expect(id.listProfiles()).toEqual([{ name: 'Jane Doe', samples: 4 }])
    // The clear file is gone; its voices live on in the sealed file (details: the migration suite below).
    expect(existsSync(store)).toBe(false)
    expect(readFileSync(join(dir, 'voiceprints.bin'), 'utf8')).not.toContain('Jane Doe')
  })
})

describe('voiceprints are sealed at rest (SEC M5)', () => {
  const clearStore = (): string => join(dir, 'voiceprints.json')
  const sealedStore = (): string => join(dir, 'voiceprints.bin')
  const clear = JSON.stringify({
    version: 1,
    profiles: [{ name: 'Jane Doe', centroid: [0, 0, 1, 0, 0, 0, 0, 0.1], samples: 4 }]
  })

  it('never writes a voiceprint as clear JSON', async () => {
    await learnOwnerPrint(dir)
    expect(existsSync(clearStore())).toBe(false)
    expect(existsSync(sealedStore())).toBe(true)
    const raw = readFileSync(sealedStore(), 'utf8')
    expect(raw).not.toContain('centroid')
    expect(raw).not.toContain('modelSha')
    const fresh = makeId(dir)
    await flush()
    expect(fresh.ownerVoiceStatus()).toBe('learned')
  })

  it('migrates an old clear store once: sealed copy written, clear file removed, voices kept', async () => {
    writeFileSync(clearStore(), clear)
    const id = makeId(dir)
    await flush()
    expect(id.listProfiles()).toEqual([{ name: 'Jane Doe', samples: 4 }])
    expect(existsSync(clearStore())).toBe(false)
    expect(testSeal.decrypt(readFileSync(sealedStore()))).toContain('Jane Doe')
    expect(makeId(dir).listProfiles()).toEqual([{ name: 'Jane Doe', samples: 4 }])
  })

  it('migrates at construction, before any voice is heard', async () => {
    writeFileSync(clearStore(), clear)
    makeId(dir)
    await flush()
    expect(existsSync(clearStore())).toBe(false)
    expect(existsSync(sealedStore())).toBe(true)
  })

  it('keeps the clear file when it cannot be sealed (fails closed to the old behaviour, never loses voices)', async () => {
    writeFileSync(clearStore(), clear)
    const id = createSpeakerId({
      createExtractor: fakeExtractor,
      storePath: () => clearStore(),
      modelSha: async () => TEST_SHA,
      seal: {
        encrypt: () => {
          throw new Error('no key')
        },
        decrypt: testSeal.decrypt
      }
    })
    await flush()
    expect(id.listProfiles()).toEqual([{ name: 'Jane Doe', samples: 4 }])
    expect(existsSync(clearStore())).toBe(true)
    expect(existsSync(sealedStore())).toBe(false)
  })

  it('writes no clear JSON when sealing fails on save', async () => {
    const id = createSpeakerId({
      createExtractor: fakeExtractor,
      storePath: () => clearStore(),
      ownerVoiceConsented: () => true,
      modelSha: async () => TEST_SHA,
      seal: {
        encrypt: () => {
          throw new Error('no key')
        },
        decrypt: testSeal.decrypt
      }
    })
    id.createSession('live:own')
    for (let i = 0; i < 3; i++) await id.observeSessionOperatorWindow('live:own', windowFor(3), 'live')
    expect(id.snapshotSession('live:own')).not.toBeNull()
    expect(readdirSync(dir)).toEqual([])
  })

  it('removes a stale clear file when the sealed store already exists', async () => {
    await learnOwnerPrint(dir)
    writeFileSync(clearStore(), clear)
    const id = makeId(dir)
    await flush()
    expect(existsSync(clearStore())).toBe(false)
    expect(id.ownerVoiceStatus()).toBe('learned')
  })
})

describe('isEchoBleed — pure cosine-threshold check', () => {
  it('is true for an identical voice, false for an orthogonal one', () => {
    const a = Float32Array.from([1, 0, 0])
    const b = Float32Array.from([1, 0, 0])
    const c = Float32Array.from([0, 1, 0])
    expect(isEchoBleed(a, b)).toBe(true)
    expect(isEchoBleed(a, c)).toBe(false)
  })

  it('never fires when no operator centroid exists yet (degrade-to-off, not a throw)', () => {
    expect(isEchoBleed(Float32Array.from([1, 0]), null)).toBe(false)
  })

  it('a near-miss below ECHO_THRESHOLD (~0.7) does not count as echo', () => {
    // Same magnitude on the shared axis, enough off-axis energy to land the cosine below 0.7.
    const a = Float32Array.from([1, 0, 0])
    const b = Float32Array.from([0.6, 0.8, 0])
    expect(isEchoBleed(a, b)).toBe(false)
  })
})

describe('echo defense — operator buffer + THEM-window echo detection', () => {
  it('flags a THEM window that matches the live (this-session) operator buffer', async () => {
    const id = makeId(dir)
    await id.observeOperatorWindow(windowFor(3)) // a 'you' (mic) window seeds the operator's own voiceprint
    expect(await id.labelWindow(windowFor(3))).toMatchObject({ echo: true })
  })

  it('does not over-trigger on a genuinely different voice', async () => {
    const id = makeId(dir)
    await id.observeOperatorWindow(windowFor(3))
    const label = await id.labelWindow(windowFor(5))
    expect(label?.echo).toBeFalsy()
    expect(label).toMatchObject({ source: 'cluster', name: 'Speaker 1' })
  })

  it('an echo-flagged window is never clustered (would poison Speaker N with the operator)', async () => {
    const id = makeId(dir)
    await id.observeOperatorWindow(windowFor(3))
    await id.labelWindow(windowFor(3)) // echo — must be a no-op for clustering
    // The next genuinely-new voice still opens "Speaker 1", proving no cluster was created above.
    expect(await id.labelWindow(windowFor(5))).toMatchObject({ name: 'Speaker 1', source: 'cluster' })
  })

  it('degrades to no echo defense when the operator has no samples yet', async () => {
    const id = makeId(dir)
    expect(await id.labelWindow(windowFor(3))).toMatchObject({ source: 'cluster' })
  })

  it('resetSession clears the in-memory operator buffer (meeting boundary)', async () => {
    const id = makeId(dir)
    await id.observeOperatorWindow(windowFor(3))
    expect(await id.labelWindow(windowFor(3))).toMatchObject({ echo: true })
    id.resetSession()
    expect((await id.labelWindow(windowFor(3)))?.echo).toBeFalsy()
  })

  it('resetSession learns the consenting owner from a well-populated mic buffer (meeting boundary)', async () => {
    const id = makeId(dir)
    await id.observeOperatorWindow(windowFor(3))
    await id.observeOperatorWindow(windowFor(3))
    await id.observeOperatorWindow(windowFor(3))
    id.resetSession()
    // Internal-only: the owner's own voiceprint never shows up as a "person" a user could see/delete.
    const fresh = makeId(dir)
    expect(fresh.listProfiles()).toEqual([])
    expect(await fresh.labelWindow(windowFor(3))).toMatchObject({ echo: true, isOwner: true })
    expect(fresh.ownerVoiceStatus()).toBe('learned')
  })

  it('does not persist an operator profile from a too-short session (quality gate)', async () => {
    const id = makeId(dir)
    await id.observeOperatorWindow(windowFor(3))
    id.resetSession()
    const fresh = makeId(dir)
    expect((await fresh.labelWindow(windowFor(3)))?.echo).toBeFalsy()
  })

  it('the reserved operator profile name can never be deleted through the public API', async () => {
    const id = makeId(dir)
    await id.observeOperatorWindow(windowFor(3))
    await id.observeOperatorWindow(windowFor(3))
    await id.observeOperatorWindow(windowFor(3))
    id.resetSession()
    expect(id.deleteProfile('__operator__')).toBe(false)
  })

  it('drops a label result that resolves after resetSession instead of mutating the next session', async () => {
    let resolve!: (embedding: Float32Array) => void
    const compute = vi.fn(
      () =>
        new Promise<Float32Array>((done) => {
          resolve = done
        })
    )
    const id = createSpeakerId({
      createExtractor: () => ({ compute }),
      storePath: () => join(dir, 'voiceprints.json')
    })

    const stale = id.labelWindow(windowFor(2))
    id.resetSession()
    resolve(Float32Array.from([1, 0, 0]))

    await expect(stale).resolves.toBeNull()
    expect(id.finalizeSession()).toEqual(new Map())
  })

  it('drops late operator/profile mutations after resetSession', async () => {
    const pending: Array<(embedding: Float32Array) => void> = []
    const id = createSpeakerId({
      createExtractor: () => ({
        compute: () =>
          new Promise<Float32Array>((resolve) => {
            pending.push(resolve)
          })
      }),
      storePath: () => join(dir, 'voiceprints.json'),
      ownerVoiceConsented: () => true
    })

    const observation = id.observeOperatorWindow(windowFor(2))
    const enrollment = id.enroll('Late profile', [windowFor(2)])
    await Promise.resolve()
    id.resetSession()
    for (const resolve of pending) resolve(Float32Array.from([1, 0, 0]))

    await observation
    await expect(enrollment).resolves.toBe(false)
    expect(id.listProfiles()).toEqual([])
  })

  it('discardSession drops transient operator audio without persisting it', async () => {
    const id = makeId(dir)
    await id.observeOperatorWindow(windowFor(3))
    await id.observeOperatorWindow(windowFor(3))
    await id.observeOperatorWindow(windowFor(3))

    id.discardSession()
    id.resetSession()

    expect(existsSync(join(dir, 'voiceprints.json'))).toBe(false)
  })

  it('discardSession revokes pending label, operator-observation, and enrollment continuations', async () => {
    const pending: Array<(embedding: Float32Array) => void> = []
    const id = createSpeakerId({
      createExtractor: () => ({
        compute: () =>
          new Promise<Float32Array>((resolve) => {
            pending.push(resolve)
          })
      }),
      storePath: () => join(dir, 'voiceprints.json'),
      ownerVoiceConsented: () => true
    })

    const label = id.labelWindow(windowFor(1))
    const observation = id.observeOperatorWindow(windowFor(2))
    const enrollment = id.enroll('Revoked profile', [windowFor(3)])
    await Promise.resolve()
    id.discardSession()
    for (const resolve of pending) resolve(Float32Array.from([1, 0, 0]))

    await expect(label).resolves.toBeNull()
    await expect(observation).resolves.toBeUndefined()
    await expect(enrollment).resolves.toBe(false)
    id.resetSession()
    expect(id.listProfiles()).toEqual([])
    expect(existsSync(join(dir, 'voiceprints.json'))).toBe(false)
  })

  it('re-enabling work cannot resurrect a result from before discardSession', async () => {
    let resolveStale!: (embedding: Float32Array) => void
    let calls = 0
    const id = createSpeakerId({
      createExtractor: () => ({
        compute: () => {
          calls++
          if (calls === 1)
            return new Promise<Float32Array>((resolve) => {
              resolveStale = resolve
            })
          return Promise.resolve(Float32Array.from([0, 1, 0]))
        }
      }),
      storePath: () => join(dir, 'voiceprints.json')
    })

    const stale = id.labelWindow(windowFor(1))
    id.discardSession()
    resolveStale(Float32Array.from([1, 0, 0]))

    await expect(stale).resolves.toBeNull()
    await expect(id.labelWindow(windowFor(2))).resolves.toMatchObject({ name: 'Speaker 1' })
  })

  it('discardSession preserves voices that were already stored', async () => {
    seedStore(dir, [{ label: 'Jane Doe', axis: 2 }])
    const id = makeId(dir)

    id.discardSession()

    expect(id.listProfiles()).toEqual([{ name: 'Jane Doe', samples: 1 }])
  })
})

describe('autoEnrollFromLabeledWindows: a resolved name never becomes a voiceprint (ISSUES 12:03, 12:06)', () => {
  it('refuses a well-populated live cluster: nothing is enrolled and the voice stays Speaker N', async () => {
    const id = makeId(dir)
    for (let i = 0; i < 4; i++) await id.labelWindow(windowFor(2)) // populates the "Speaker 1" embedding buffer
    const enrolled = id.autoEnrollFromLabeledWindows([{ clusterLabel: 'Speaker 1', name: 'Jane Doe' }])
    expect(enrolled).toBe(0)
    expect(id.listProfiles()).toEqual([])
    expect(await id.labelWindow(windowFor(2))).toMatchObject({ name: 'Speaker 1', source: 'cluster' })
  })

  it('skips a cluster below the quality gate (fewer than 3 buffered windows)', async () => {
    const id = makeId(dir)
    await id.labelWindow(windowFor(2))
    await id.labelWindow(windowFor(2))
    expect(id.autoEnrollFromLabeledWindows([{ clusterLabel: 'Speaker 1', name: 'Jane Doe' }])).toBe(0)
    expect(id.listProfiles()).toEqual([])
  })

  it('skips a cluster label with no buffered embeddings at all (stale/unknown label)', () => {
    const id = makeId(dir)
    expect(id.autoEnrollFromLabeledWindows([{ clusterLabel: 'Speaker 9', name: 'Nobody' }])).toBe(0)
  })

  it('ignores a blank resolved name', async () => {
    const id = makeId(dir)
    for (let i = 0; i < 4; i++) await id.labelWindow(windowFor(2))
    expect(id.autoEnrollFromLabeledWindows([{ clusterLabel: 'Speaker 1', name: '   ' }])).toBe(0)
  })

  it('enrols nobody across several pairs', async () => {
    const id = makeId(dir)
    for (let i = 0; i < 4; i++) await id.labelWindow(windowFor(2)) // "Speaker 1"
    for (let i = 0; i < 4; i++) await id.labelWindow(windowFor(5)) // "Speaker 2"
    const enrolled = id.autoEnrollFromLabeledWindows([
      { clusterLabel: 'Speaker 1', name: 'Jane Doe' },
      { clusterLabel: 'Speaker 2', name: 'Bob Smith' }
    ])
    expect(enrolled).toBe(0)
    expect(id.listProfiles()).toEqual([])
  })
})

describe('speaker:embed — the Whisper-engine speaker-embedding tap (contract)', () => {
  // index.ts has no unit harness (see MQA-043's test above), so this pins the wiring against the source.
  const indexSrc = readFileSync(join(__dirname, 'index.ts'), 'utf8')
  const preloadSrc = readFileSync(join(__dirname, '..', 'preload', 'index.ts'), 'utf8')

  it('the IPC channel name exists and follows the parakeetFeed/appleSpeechFeed naming convention', () => {
    const ipcSrc = readFileSync(join(__dirname, '..', 'shared', 'ipc.ts'), 'utf8')
    expect(ipcSrc).toMatch(/speakerEmbed: 'speaker:embed'/)
  })

  it('the handler returns a best-effort { name?, echo? } shape, gated on Float32Array + size, and flags echo', () => {
    const start = sourceIndexOf(indexSrc, 'ipcMain.handle(IPC.speakerEmbed')
    expect(start).toBeGreaterThan(-1)
    const body = indexSrc.slice(start, start + 2500)
    expect(body).toMatch(/if \(!\(p\?\.samples instanceof Float32Array\)\) return \{\}/)
    expect(body).toMatch(/if \(p\.samples\.length > 16_000 \* 30\) return \{\}/)
    expect(body).toMatch(/const speakerKey = captureLiveSpeakerKey\(p\.startedAt\)/)
    expect(body).toMatch(/const label = await labelThemAudio\(p\.samples, speakerKey, 'live'\)/)
    // Echo must surface as echo:true so the renderer can drop the already-committed Whisper THEM line
    // (silent skip used to leave operator loopback bleed labeled as THEM).
    expect(body).toMatch(/if \(label\?\.echo\) return \{ echo: true/)
    expect(body).toMatch(/if \(label\) return toSpeakerFeedLabel\(label\)/)
    expect(body).toMatch(/await observeOperatorAudio\(p\.samples, speakerKey\)/)
    expect(body).toMatch(/return \{\}\s*\n\s*\}\)/)
  })

  it('awaits every live native-dependent speaker call and marks the import owner', () => {
    for (const marker of [
      'ipcMain.handle(IPC.parakeetFeed',
      'ipcMain.handle(IPC.appleSpeechFeed',
      'ipcMain.handle(IPC.speakerEmbed'
    ]) {
      const start = sourceIndexOf(indexSrc, marker)
      expect(start, marker).toBeGreaterThan(-1)
      const body = indexSrc.slice(start, start + 2500)
      expect(body).toMatch(/const speakerKey = captureLiveSpeakerKey\(p\.startedAt\)/)
      expect(body).toMatch(/await labelThemAudio\(p\.samples, speakerKey, 'live'\)/)
      expect(body).toMatch(/await observeOperatorAudio\(p\.samples, speakerKey\)/)
    }
    expect(indexSrc).toMatch(
      /speakerFor:\s*async\s*\(samples,\s*attempt\)\s*=>\s*\(await labelThemAudio\(samples, captureImportSpeakerKey\(attempt\), 'import'\)\)\?\.name \?\? null/
    )
  })

  it('builds the speaker native host as a dedicated electron-vite entry', () => {
    const vite = readFileSync(join(__dirname, '..', '..', 'electron.vite.config.ts'), 'utf8')
    expect(vite).toMatch(/'speaker-embedding-host': resolve\(__dirname, 'src\/main\/speaker-embedding-host\.ts'\)/)
  })

  it('the preload bridges it with the same {samples, speaker} payload shape as parakeetFeed', () => {
    expect(preloadSrc).toMatch(
      /speakerEmbed:\s*\(\s*samples: Float32Array,\s*speaker: string,\s*startedAt\?: number\s*\):\s*Promise<SpeakerFeedLabel>\s*=>[\s\S]*ipcRenderer\.invoke\(IPC\.speakerEmbed, \{ samples, speaker, startedAt \}\)/
    )
  })
})

describe('real sherpa integration (soft-skip when model/addon absent)', () => {
  it('extracts a 512-dim embedding through the real extractor and labels a window', async () => {
    const { existsSync } = await import('node:fs')
    const modelPresent = existsSync(join(process.cwd(), 'resources', 'models', 'speaker', 'embedding.onnx'))
    if (!modelPresent) {
      console.warn('[speaker-id it] skipped — embedding.onnx not provisioned (run scripts/fetch-speaker-model.mjs)')
      return
    }
    // No injected extractor: createSpeakerId builds the real sherpa one (repo-root model resolution).
    const id = createSpeakerId({ storePath: () => join(dir, 'voiceprints.json') })
    if (!(await id.available())) {
      console.warn('[speaker-id it] skipped — sherpa addon unavailable on this machine')
      return
    }
    const n = 16000 * 2
    const samples = new Float32Array(n)
    for (let i = 0; i < n; i++) samples[i] = 0.3 * Math.sin((2 * Math.PI * 140 * i) / 16000)
    const label = await id.labelWindow(samples)
    expect(label).not.toBeNull()
    expect(label!.name).toBe('Speaker 1')
    // Same audio again lands in the same cluster — the stability contract.
    expect((await id.labelWindow(samples))!.name).toBe('Speaker 1')
  }, 60_000)
})

// MQA-043 (docs/qa/BUG-LEDGER.md): resetSession() was unit-tested but had NO production caller, so the
// >30min silence gap was the only thing that ever reset session labels. Two meetings closer together
// than that shared cluster identities — a new participant in meeting two could be labelled "Speaker 3"
// because two different people had spoken in meeting one. The meeting-start boundary (IPC.listeningState
// with on=true, the same place the Dust conversation resets) must clear it. index.ts has no unit
// harness, so this pins the wiring against the source, next to the reset it belongs beside.
describe('the meeting-start boundary resets speaker session labels (MQA-043)', () => {
  const indexSrc = readFileSync(join(__dirname, 'index.ts'), 'utf8')

  it('calls resetSession() at the listeningState meeting-start boundary', () => {
    const start = sourceIndexOf(indexSrc, 'ipcMain.handle(IPC.listeningState')
    expect(start).toBeGreaterThan(-1)
    const body = indexSrc.slice(start, start + 2500)
    expect(body).toMatch(/onMeetingStart:\s*\(\)\s*=>\s*\{[\s\S]{0,1600}?speakerIdInstance\?\.resetSession\(\)/)
  })

  it('resets it alongside the Dust conversation — one boundary, not two competing ones', () => {
    const start = sourceIndexOf(indexSrc, 'ipcMain.handle(IPC.listeningState')
    const body = indexSrc.slice(start, start + 2500)
    expect(body).toMatch(
      /onMeetingStart:\s*\(\)\s*=>[\s\S]{0,2000}(?:resetDustConversation\(\)[\s\S]{0,2000}speakerIdInstance\?\.resetSession\(\)|speakerIdInstance\?\.resetSession\(\)[\s\S]{0,2000}resetDustConversation\(\))/
    )
  })
})

describe('MQA-237 — embeddings must never use N-API external buffers (dead-in-Electron class)', () => {
  it('compute is called with enableExternalBuffer=false', () => {
    // Electron's main process forbids external ArrayBuffers; sherpa's default wraps its output in one,
    // which threw on every window and killed Speaker Intelligence silently since it shipped — these
    // plain-node tests passed the whole time, which is exactly why the pin is structural.
    const { readFileSync } = require('node:fs') as typeof import('node:fs')
    const { join } = require('node:path') as typeof import('node:path')
    const src = readFileSync(join(__dirname, 'speaker-embedding-host.ts'), 'utf8')
    expect(src).toMatch(/nativeExtractor\.compute\(stream, false\)/)
    expect(src).not.toMatch(/nativeExtractor\.compute\(stream\)/)
  })
})

/** One-hot-ish voice vector, same construction as fakeExtractor so cluster math lines up. */
function voice(axis: number): Float32Array {
  const v = new Float32Array(8)
  v[axis] = 1
  v[7] = 0.1
  return v
}

function analysisOf(...speakers: Array<[number, number, Float32Array | null]>): SpeakerWindowAnalysis {
  return {
    turns: [],
    speakers: speakers.map(([local, speechMs, embedding]) => ({ local, speechMs, embedding }))
  }
}

/** Extractor whose window analysis is scripted: each analyze() call takes the next entry (null means none,
 *  an Error is thrown). compute() is the plain fake, so a fallback path is observable. */
function analyzingExtractor(script: Array<SpeakerWindowAnalysis | null | Error>) {
  const analyze = vi.fn(async (): Promise<SpeakerWindowAnalysis | null> => {
    const next = script.shift() ?? null
    if (next instanceof Error) throw next
    return next
  })
  return { ...fakeExtractor(), analyze }
}

function longWindow(axis: number, seconds = 4): Float32Array {
  const w = new Float32Array(16_000 * seconds).fill(0.5)
  w[0] = axis
  return w
}

describe('window analysis labelling (turn-aware embeddings)', () => {
  it('labels the dominant voice, lists the other voice, and never opens a cluster for the minority', async () => {
    // First call: no analysis, so the plain path names the minority voice Speaker 1.
    const extractor = analyzingExtractor([null, analysisOf([0, 7000, voice(0)], [1, 3000, voice(3)])])
    const id = makeId(dir, { extractor })
    expect(await id.labelWindow(windowFor(3))).toMatchObject({ name: 'Speaker 1' })

    const label = await id.labelWindow(longWindow(0))
    expect(label).toMatchObject({ name: 'Speaker 2', source: 'cluster', speechMs: 7000 })
    expect(label!.others).toEqual([{ name: 'Speaker 1', speechMs: 3000 }])
    // The minority voice did not open a cluster: the next brand-new voice is Speaker 3.
    expect(await id.labelWindow(windowFor(5))).toMatchObject({ name: 'Speaker 3' })
  })

  it('marks a 55/45 split as low confidence and a clean window as high', async () => {
    const extractor = analyzingExtractor([
      analysisOf([0, 5500, voice(0)], [1, 4500, voice(3)]),
      analysisOf([0, 6000, voice(0)])
    ])
    const id = makeId(dir, { extractor })
    expect((await id.labelWindow(longWindow(0)))!.confidence).toBe('low')
    expect((await id.labelWindow(longWindow(0)))!.confidence).toBe('high')
  })

  it('keeps the line when the dominant voice is the operator but another voice has speech, as low confidence', async () => {
    const extractor = analyzingExtractor([analysisOf([0, 6000, voice(1)], [1, 4000, voice(4)])])
    const id = makeId(dir, { extractor })
    await id.observeOperatorWindow(windowFor(1))
    const label = await id.labelWindow(longWindow(1))
    expect(label).not.toBeNull()
    expect(label!.echo).toBeUndefined()
    expect(label).toMatchObject({ name: 'Speaker 1', source: 'cluster', confidence: 'low' })
  })

  it('still reports echo when the dominant voice is the operator and nobody else is heard', async () => {
    const extractor = analyzingExtractor([analysisOf([0, 6000, voice(1)])])
    const id = makeId(dir, { extractor })
    await id.observeOperatorWindow(windowFor(1))
    expect(await id.labelWindow(longWindow(1))).toMatchObject({ echo: true })
  })

  it('does not open a new cluster for a brief unfamiliar voice', async () => {
    const extractor = analyzingExtractor([analysisOf([0, 6000, voice(0)]), analysisOf([0, 800, voice(4)]), null])
    const id = makeId(dir, { extractor })
    expect(await id.labelWindow(longWindow(0))).toMatchObject({ name: 'Speaker 1' })
    const brief = await id.labelWindow(longWindow(4))
    expect(brief).toMatchObject({ name: 'Speaker 1', confidence: 'low' })
    // No Speaker 2 was opened by the brief clip: the next brand-new voice is Speaker 2.
    expect(await id.labelWindow(windowFor(5))).toMatchObject({ name: 'Speaker 2' })
  })

  it('still opens the first cluster from a brief voice', async () => {
    const extractor = analyzingExtractor([analysisOf([0, 800, voice(4)])])
    const id = makeId(dir, { extractor })
    expect(await id.labelWindow(longWindow(4))).toMatchObject({ name: 'Speaker 1', confidence: 'low' })
  })

  it('falls back to the whole-window embedding when analysis throws', async () => {
    const extractor = analyzingExtractor([new Error('helper died')])
    const id = makeId(dir, { extractor })
    const label = await id.labelWindow(longWindow(2))
    expect(label).toMatchObject({ name: 'Speaker 1', source: 'cluster', confidence: 'high' })
    expect(extractor.analyze).toHaveBeenCalledTimes(1)
  })

  it('falls back to the whole-window embedding when analysis finds no usable speaker', async () => {
    const extractor = analyzingExtractor([analysisOf([0, 600, null])])
    const id = makeId(dir, { extractor })
    expect(await id.labelWindow(longWindow(2))).toMatchObject({ name: 'Speaker 1' })
  })

  it('without analysis, labels as before and derives confidence from the whole window', async () => {
    const id = makeId(dir)
    expect(await id.labelWindow(longWindow(2))).toMatchObject({ name: 'Speaker 1', confidence: 'high', speechMs: 4000 })
    expect(await id.labelWindow(windowFor(2))).toMatchObject({ name: 'Speaker 1', confidence: 'low' })
  })

  it('never analyses a mic window', async () => {
    const extractor = analyzingExtractor([analysisOf([0, 6000, voice(1)])])
    const id = makeId(dir, { extractor })
    expect(id.createSession('live:1')).toBe(true)
    await id.observeSessionOperatorWindow('live:1', longWindow(1), 'live')
    expect(extractor.analyze).not.toHaveBeenCalled()
  })
})

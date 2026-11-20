/**
 * Tony's voice-memory rule (METIS-VOICE-MEMORY-OPERATOR-ONLY, backlog row id pending).
 *
 * Only the operator voiceprint is kept across meetings, on this device, sealed, and deletable one
 * person at a time. Everyone else starts fresh each meeting. A voiceprint already on disk is not
 * deleted in bulk and is never matched while voice memory is off.
 *
 * Synthetic voices only: an axis index becomes a fixed embedding. No meeting audio.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cosineSimilarity } from './speaker-cluster'
import { createSpeakerId, type SpeakerId } from './speaker-id'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' } }))
vi.mock('./logger', () => ({
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  auditLog: vi.fn()
}))

const OPERATOR = '__operator__'
const ID_THRESHOLD = 0.55

interface StoredProfile {
  name: string
  centroid: number[]
  samples: number
}

const testSeal = {
  encrypt: (text: string): Buffer => Buffer.from(`SEAL1:${Buffer.from(text, 'utf8').reverse().toString('base64')}`),
  decrypt: (buf: Buffer): string => {
    const s = buf.toString('utf8')
    if (!s.startsWith('SEAL1:')) throw new Error('not sealed')
    return Buffer.from(s.slice(6), 'base64').reverse().toString('utf8')
  }
}

const dirs: string[] = []
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true })
})

function freshDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'voice-memory-'))
  dirs.push(dir)
  return dir
}

function windowFor(axis: number): Float32Array {
  return Float32Array.from([axis, 0.5, 0.5])
}

function voice(axis: number): number[] {
  const centroid = Array.from({ length: 8 }, () => 0)
  centroid[axis] = 1
  centroid[7] = 0.1
  return centroid
}

function embeddingFor(axis: number): Float32Array {
  return Float32Array.from(voice(axis))
}

function makeId(
  dir: string,
  save: boolean | (() => boolean),
  compute?: (samples: Float32Array) => Promise<Float32Array | null>
): SpeakerId {
  return createSpeakerId({
    createExtractor: () => ({
      compute:
        compute ??
        (async (samples: Float32Array) => {
          if (samples.length === 0) return null
          return embeddingFor(Math.round(samples[0]))
        })
    }),
    storePath: () => join(dir, 'voiceprints.json'),
    seal: testSeal,
    canSaveVoiceprints: typeof save === 'function' ? save : () => save
  })
}

function seed(dir: string, profiles: StoredProfile[]): void {
  writeFileSync(join(dir, 'voiceprints.json'), JSON.stringify({ version: 1, profiles }))
}

function profilesOnDisk(dir: string): StoredProfile[] {
  const sealed = join(dir, 'voiceprints.bin')
  const clear = join(dir, 'voiceprints.json')
  const text = existsSync(sealed)
    ? testSeal.decrypt(readFileSync(sealed))
    : existsSync(clear)
      ? readFileSync(clear, 'utf8')
      : '{"profiles":[]}'
  const parsed = JSON.parse(text) as { profiles?: StoredProfile[] }
  return Array.isArray(parsed.profiles) ? parsed.profiles : []
}

function peopleOnDisk(dir: string): StoredProfile[] {
  return profilesOnDisk(dir).filter((profile) => profile.name !== OPERATOR)
}

const jane = (): StoredProfile => ({ name: 'Jane Doe', centroid: voice(2), samples: 4 })
const bob = (): StoredProfile => ({ name: 'Bob Smith', centroid: voice(5), samples: 3 })

async function flushOperator(id: SpeakerId, axis: number, windows: number): Promise<void> {
  for (let i = 0; i < windows; i++) await id.observeOperatorWindow(windowFor(axis))
  id.resetSession()
}

async function enrollSnapshot(id: SpeakerId, key: string, axis: number, name: string): Promise<number> {
  expect(id.createSession(key)).toBe(true)
  for (let i = 0; i < 3; i++) await id.labelSessionWindow(key, windowFor(axis), 'live')
  const snapshot = id.snapshotSession(key)
  expect(snapshot).not.toBeNull()
  return id.enrollFromSnapshot(snapshot as NonNullable<typeof snapshot>, [{ clusterLabel: 'Speaker 1', name }])
}

/** Names that must never become a stored voiceprint. The operator constant is the one exception. */
const OTHER_NAMES = [
  'Jane Doe',
  'Bob Smith',
  '',
  '   ',
  '\n',
  `${OPERATOR} `,
  ` ${OPERATOR}`,
  '__Operator__',
  '__OPERATOR__',
  'operator',
  `${OPERATOR}\u0000`,
  `${OPERATOR}\u200b`,
  'Speaker 1',
  'a'.repeat(200),
  'Jose Nunez',
  'Person 9'
]

describe("voice memory stores and matches only under Tony's rule", () => {
  it('the reserved operator name in source is the only profile the property allows', () => {
    const source = readFileSync(join(__dirname, 'speaker-id.ts'), 'utf8')
    expect(source).toMatch(/const OPERATOR_PROFILE_NAME = '__operator__'/)
  })

  it('property: every non-operator name is refused, and profiles already on disk stay byte-for-value', async () => {
    const violations: string[] = []
    for (const save of [false, true]) {
      for (const name of [...OTHER_NAMES, OPERATOR]) {
        const dir = freshDir()
        seed(dir, [jane()])
        const id = makeId(dir, save)
        const before = peopleOnDisk(dir)
        const allowOperator = save && name === OPERATOR
        const enrolled = await id.enroll(name, [windowFor(4)])
        for (let i = 0; i < 4; i++) await id.labelWindow(windowFor(5))
        const auto = id.autoEnrollFromLabeledWindows([{ clusterLabel: 'Speaker 1', name }])
        const fromSnapshot = await enrollSnapshot(
          id,
          `live:${save ? 'on' : 'off'}:${OTHER_NAMES.indexOf(name)}`,
          6,
          name
        )
        const afterPeople = peopleOnDisk(dir)
        const operator = profilesOnDisk(dir).find((profile) => profile.name === OPERATOR)
        if (enrolled !== allowOperator) {
          violations.push(`enroll save=${save} name=${JSON.stringify(name)} returned ${enrolled}`)
        }
        if (auto !== (allowOperator ? 1 : 0)) {
          violations.push(`autoEnroll save=${save} name=${JSON.stringify(name)} returned ${auto}`)
        }
        if (fromSnapshot !== (allowOperator ? 1 : 0)) {
          violations.push(`snapshot save=${save} name=${JSON.stringify(name)} returned ${fromSnapshot}`)
        }
        if (JSON.stringify(afterPeople) !== JSON.stringify(before)) {
          violations.push(`people changed save=${save} name=${JSON.stringify(name)}`)
        }
        if (allowOperator && !operator) violations.push('operator profile missing while voice memory is on')
        if (!allowOperator && operator) {
          violations.push(`operator profile stored save=${save} name=${JSON.stringify(name)}`)
        }
        if (id.listProfiles().some((profile) => profile.name === OPERATOR)) {
          violations.push('operator profile leaked into listProfiles')
        }
      }
    }
    expect(violations).toEqual([])
  })

  it('boundary: a saved voice at the 0.55 threshold matches only while voice memory is on', async () => {
    const known = Float32Array.from([1, 0, 0])
    const atThreshold = Float32Array.from([ID_THRESHOLD, Math.sqrt(1 - ID_THRESHOLD * ID_THRESHOLD), 0])
    const underThreshold = Float32Array.from([0.549, Math.sqrt(1 - 0.549 * 0.549), 0])
    expect(cosineSimilarity(known, atThreshold)).toBeGreaterThanOrEqual(ID_THRESHOLD)
    expect(cosineSimilarity(known, underThreshold)).toBeLessThan(ID_THRESHOLD)
    expect(cosineSimilarity(known, known)).toBe(1)

    const cases: Array<{ save: boolean; probe: Float32Array; source: 'profile' | 'cluster'; name?: string }> = [
      { save: true, probe: known, source: 'profile', name: 'Jane Doe' },
      { save: true, probe: atThreshold, source: 'profile', name: 'Jane Doe' },
      { save: true, probe: underThreshold, source: 'cluster' },
      { save: false, probe: known, source: 'cluster' },
      { save: false, probe: atThreshold, source: 'cluster' }
    ]
    for (const item of cases) {
      const dir = freshDir()
      seed(dir, [{ name: 'Jane Doe', centroid: [1, 0, 0], samples: 4 }])
      const id = makeId(dir, item.save, async () => item.probe)
      const before = readFileSync(join(dir, 'voiceprints.bin'))
      const label = await id.labelWindow(windowFor(0))
      expect(label, `save=${item.save}`).toMatchObject({
        source: item.source,
        ...(item.name ? { name: item.name } : {})
      })
      expect(label?.echo).toBeFalsy()
      expect(readFileSync(join(dir, 'voiceprints.bin'))).toEqual(before)
      expect(peopleOnDisk(dir)).toEqual([{ name: 'Jane Doe', centroid: [1, 0, 0], samples: 4 }])
    }
  })

  it('boundary: turning voice memory off and on does not delete or rewrite the saved voice', async () => {
    const dir = freshDir()
    seed(dir, [jane(), bob()])
    let save = false
    const id = makeId(dir, () => save)
    const sealed = readFileSync(join(dir, 'voiceprints.bin'))
    expect(await id.labelWindow(windowFor(2))).toMatchObject({ name: 'Speaker 1', source: 'cluster' })
    expect(await id.labelWindow(windowFor(5))).toMatchObject({ name: 'Speaker 2', source: 'cluster' })
    save = true
    expect(await id.labelWindow(windowFor(2))).toMatchObject({ name: 'Jane Doe', source: 'profile' })
    expect(await id.labelWindow(windowFor(5))).toMatchObject({ name: 'Bob Smith', source: 'profile' })
    save = false
    expect(await id.labelWindow(windowFor(2))).toMatchObject({ source: 'cluster' })
    expect(readFileSync(join(dir, 'voiceprints.bin'))).toEqual(sealed)
    expect(
      id
        .listProfiles()
        .map((profile) => profile.name)
        .sort()
    ).toEqual(['Bob Smith', 'Jane Doe'])
  })

  it('boundary: another person is not remembered across a meeting, even with voice memory on', async () => {
    const dir = freshDir()
    const id = makeId(dir, true)
    for (let i = 0; i < 4; i++) {
      expect(await id.labelWindow(windowFor(2))).toMatchObject({ name: 'Speaker 1', source: 'cluster' })
    }
    expect(id.autoEnrollFromLabeledWindows([{ clusterLabel: 'Speaker 1', name: 'Jane Doe' }])).toBe(0)
    expect(await id.enroll('Jane Doe', [windowFor(2), windowFor(2)])).toBe(false)
    expect(await enrollSnapshot(id, 'live:fresh', 2, 'Jane Doe')).toBe(0)
    id.resetSession()
    expect(await id.labelWindow(windowFor(2))).toMatchObject({ name: 'Speaker 1', source: 'cluster' })
    expect(id.listProfiles()).toEqual([])
    expect(existsSync(join(dir, 'voiceprints.bin'))).toBe(false)
    expect(existsSync(join(dir, 'voiceprints.json'))).toBe(false)
  })

  it('boundary: the kept operator voiceprint is dormant until voice memory is on; the live buffer still echoes', async () => {
    const dir = freshDir()
    const saving = makeId(dir, true)
    await flushOperator(saving, 3, 3)
    expect(profilesOnDisk(dir).map((profile) => profile.name)).toEqual([OPERATOR])
    expect(readFileSync(join(dir, 'voiceprints.bin'), 'utf8')).not.toContain(OPERATOR)

    const dormant = makeId(dir, false)
    expect((await dormant.labelWindow(windowFor(3)))?.echo).toBeFalsy()
    expect(await dormant.labelWindow(windowFor(3))).toMatchObject({ source: 'cluster' })
    await dormant.observeOperatorWindow(windowFor(1))
    expect(await dormant.labelWindow(windowFor(1))).toMatchObject({ echo: true })
    expect((await dormant.labelWindow(windowFor(3)))?.echo).toBeFalsy()
    const stored = profilesOnDisk(dir)
    dormant.resetSession()
    expect(profilesOnDisk(dir)).toEqual(stored)
    expect(stored).toEqual([expect.objectContaining({ name: OPERATOR, samples: 3 })])

    const awake = makeId(dir, true)
    expect(await awake.labelWindow(windowFor(3))).toMatchObject({ echo: true })
    expect(awake.listProfiles()).toEqual([])
  })

  it('boundary: two operator windows do not persist; the third meeting-sized flush does, and a later flush reinforces', async () => {
    const dir = freshDir()
    const id = makeId(dir, true)
    await flushOperator(id, 3, 2)
    expect(profilesOnDisk(dir)).toEqual([])
    await flushOperator(id, 3, 3)
    expect(profilesOnDisk(dir)).toEqual([expect.objectContaining({ name: OPERATOR, samples: 3 })])
    await flushOperator(id, 3, 3)
    expect(profilesOnDisk(dir).find((profile) => profile.name === OPERATOR)?.samples).toBe(6)
    const off = makeId(dir, false)
    await flushOperator(off, 4, 4)
    expect(profilesOnDisk(dir).map((profile) => profile.name)).toEqual([OPERATOR])
    expect(profilesOnDisk(dir).find((profile) => profile.name === OPERATOR)?.samples).toBe(6)
  })

  it('boundary: deleteProfile removes one saved person and leaves the others on disk', async () => {
    const dir = freshDir()
    seed(dir, [jane(), bob()])
    const id = makeId(dir, true)
    expect(id.deleteProfile(OPERATOR)).toBe(false)
    expect(id.deleteProfile('Jane Doe')).toBe(true)
    expect(id.listProfiles()).toEqual([{ name: 'Bob Smith', samples: 3 }])
    expect(peopleOnDisk(dir).map((profile) => profile.name)).toEqual(['Bob Smith'])
    expect(await id.labelWindow(windowFor(5))).toMatchObject({ name: 'Bob Smith', source: 'profile' })
    expect(await id.labelWindow(windowFor(2))).toMatchObject({ source: 'cluster' })
    expect(id.deleteProfile('Jane Doe')).toBe(false)
  })
})

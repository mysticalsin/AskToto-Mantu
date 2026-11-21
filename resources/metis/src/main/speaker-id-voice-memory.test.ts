/**
 * Tony's voice-memory rule (METIS-VOICE-MEMORY-OPERATOR-ONLY, backlog row id pending).
 *
 * Only the operator voiceprint is kept across meetings, on this device, sealed, and deletable one
 * person at a time. Everyone else starts fresh each meeting. A voiceprint already on disk is not
 * deleted in bulk. A legacy print stays listed until someone keeps or deletes it; a kept print
 * names that person only while Voice memory is on. A remote display name that folds to the operator key never writes or merges that print.
 * Only the local microphone path may write it.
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
const TEST_SHA = 'c'.repeat(64)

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
    ownerVoiceConsented: typeof save === 'function' ? save : () => save,
    voiceMemoryOn: typeof save === 'function' ? save : () => save,
    modelSha: async () => TEST_SHA
  })
}

function seed(dir: string, profiles: StoredProfile[]): void {
  const legacy = profiles
    .filter((profile) => profile.name !== OPERATOR)
    .map((profile, index) => ({
      id: `legacy-${index + 1}`,
      label: profile.name,
      decision: 'pending' as const,
      centroid: profile.centroid,
      samples: profile.samples,
      modelSha: TEST_SHA,
      dim: profile.centroid.length
    }))
  const owner = profiles.find((profile) => profile.name === OPERATOR)
  const data = {
    version: 2,
    owner: owner
      ? { centroid: owner.centroid, samples: owner.samples, modelSha: TEST_SHA, dim: owner.centroid.length }
      : null,
    legacy
  }
  writeFileSync(join(dir, 'voiceprints.bin'), testSeal.encrypt(JSON.stringify(data)))
}

function profilesOnDisk(dir: string): StoredProfile[] {
  const sealed = join(dir, 'voiceprints.bin')
  if (!existsSync(sealed)) return []
  const parsed = JSON.parse(testSeal.decrypt(readFileSync(sealed))) as {
    owner?: { centroid: number[]; samples: number } | null
    legacy?: Array<{ label: string; centroid: number[]; samples: number }>
  }
  const people = (parsed.legacy ?? []).map((profile) => ({
    name: profile.label,
    centroid: profile.centroid,
    samples: profile.samples
  }))
  if (parsed.owner) {
    people.push({ name: OPERATOR, centroid: parsed.owner.centroid, samples: parsed.owner.samples })
  }
  return people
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

/** Names that must never become a stored voiceprint, including the operator key and its lookalikes. */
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
    const source = readFileSync(join(__dirname, 'speaker-voiceprint-store.ts'), 'utf8')
    expect(source).toMatch(/export const OPERATOR_PROFILE_NAME = '__operator__'/)
  })

  it('property: every display name is refused, including the operator key, and profiles already on disk stay', async () => {
    const violations: string[] = []
    for (const save of [false, true]) {
      for (const name of [...OTHER_NAMES, OPERATOR]) {
        const dir = freshDir()
        seed(dir, [jane()])
        const id = makeId(dir, save)
        const before = peopleOnDisk(dir)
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
        if (enrolled !== false) {
          violations.push(`enroll save=${save} name=${JSON.stringify(name)} returned ${enrolled}`)
        }
        if (auto !== 0) {
          violations.push(`autoEnroll save=${save} name=${JSON.stringify(name)} returned ${auto}`)
        }
        if (fromSnapshot !== 0) {
          violations.push(`snapshot save=${save} name=${JSON.stringify(name)} returned ${fromSnapshot}`)
        }
        if (JSON.stringify(afterPeople) !== JSON.stringify(before)) {
          violations.push(`people changed save=${save} name=${JSON.stringify(name)}`)
        }
        if (operator) {
          violations.push(`operator profile stored save=${save} name=${JSON.stringify(name)}`)
        }
        if (id.listProfiles().some((profile) => profile.name === OPERATOR)) {
          violations.push('operator profile leaked into listProfiles')
        }
      }
    }
    expect(violations).toEqual([])
  })

  it('boundary: a saved non-operator voice does not match at 0.55 or above', async () => {
    const known = Float32Array.from([1, 0, 0])
    const atThreshold = Float32Array.from([ID_THRESHOLD, Math.sqrt(1 - ID_THRESHOLD * ID_THRESHOLD), 0])
    const underThreshold = Float32Array.from([0.549, Math.sqrt(1 - 0.549 * 0.549), 0])
    expect(cosineSimilarity(known, atThreshold)).toBeGreaterThanOrEqual(ID_THRESHOLD)
    expect(cosineSimilarity(known, underThreshold)).toBeLessThan(ID_THRESHOLD)
    expect(cosineSimilarity(known, known)).toBe(1)

    const cases: Array<{ save: boolean; probe: Float32Array }> = [
      { save: true, probe: known },
      { save: true, probe: atThreshold },
      { save: true, probe: underThreshold },
      { save: false, probe: known },
      { save: false, probe: atThreshold }
    ]
    for (const item of cases) {
      const dir = freshDir()
      seed(dir, [{ name: 'Jane Doe', centroid: [1, 0, 0], samples: 4 }])
      const id = makeId(dir, item.save, async () => item.probe)
      const before = readFileSync(join(dir, 'voiceprints.bin'))
      const label = await id.labelWindow(windowFor(0))
      expect(label, `save=${item.save}`).toMatchObject({ source: 'cluster' })
      expect(label?.name, `save=${item.save}`).toMatch(/^Speaker \d+$/)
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
    expect(await id.labelWindow(windowFor(2))).toMatchObject({ source: 'cluster', name: 'Speaker 1' })
    expect(await id.labelWindow(windowFor(5))).toMatchObject({ source: 'cluster', name: 'Speaker 2' })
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
    expect(await id.labelWindow(windowFor(5))).toMatchObject({ source: 'cluster', name: 'Speaker 1' })
    expect(await id.labelWindow(windowFor(2))).toMatchObject({ source: 'cluster', name: 'Speaker 2' })
    expect(id.deleteProfile('Jane Doe')).toBe(false)
  })

  it('a kept legacy print is named while voice memory is on, and stays a cluster label while it is off', async () => {
    const dir = freshDir()
    const data = {
      version: 2,
      owner: null,
      legacy: [
        {
          id: 'legacy-1',
          label: 'Jane Doe',
          decision: 'keep',
          centroid: voice(2),
          samples: 4,
          modelSha: TEST_SHA,
          dim: 8
        }
      ]
    }
    writeFileSync(join(dir, 'voiceprints.bin'), testSeal.encrypt(JSON.stringify(data)))
    const on = makeId(dir, true)
    expect(await on.labelWindow(windowFor(2))).toMatchObject({ source: 'profile', name: 'Jane Doe' })
    const off = makeId(dir, false)
    expect(await off.labelWindow(windowFor(2))).toMatchObject({ source: 'cluster', name: 'Speaker 1' })
  })

  it('legacy non-operator prints stay listed, are never matched until kept, and are not bulk-deleted', async () => {
    const dir = freshDir()
    seed(dir, [jane(), bob()])
    const id = makeId(dir, true)
    const sealed = readFileSync(join(dir, 'voiceprints.bin'))
    expect(await id.labelWindow(windowFor(2))).toMatchObject({ source: 'cluster', name: 'Speaker 1' })
    expect(await id.labelWindow(windowFor(5))).toMatchObject({ source: 'cluster', name: 'Speaker 2' })
    expect(
      id
        .listProfiles()
        .map((profile) => profile.name)
        .sort()
    ).toEqual(['Bob Smith', 'Jane Doe'])
    expect(readFileSync(join(dir, 'voiceprints.bin'))).toEqual(sealed)
    expect(peopleOnDisk(dir).map((profile) => profile.name)).toEqual(['Jane Doe', 'Bob Smith'])
    expect(id.deleteProfile('Jane Doe')).toBe(true)
    expect(id.listProfiles()).toEqual([{ name: 'Bob Smith', samples: 3 }])
    expect(peopleOnDisk(dir)).toEqual([bob()])
    expect(await id.labelWindow(windowFor(5))).toMatchObject({ source: 'cluster' })
    expect(readFileSync(join(dir, 'voiceprints.bin'))).not.toEqual(sealed)
  })

  function mathSmall(word: string, start: number): string {
    return [...word].map((ch) => String.fromCodePoint(start + ch.charCodeAt(0) - 97)).join('')
  }

  const remoteOperatorNames = [
    OPERATOR,
    '__OPERATOR__',
    '__Operator__',
    ' __operator__ ',
    '__ operator __',
    '__\toperator\t__',
    '__operator__\n',
    `${OPERATOR}\u0000`,
    `${OPERATOR}\u200b`,
    `\u200b${OPERATOR}`,
    `${OPERATOR}\ufeff`,
    `${OPERATOR}\u00ad`,
    `__${'o'}\u200dperator__`,
    '__\u043eperator__',
    '__oper\u0430tor__',
    '__op\u0435rator__',
    '__o\u0440erator__',
    '__\u03bfperator__',
    '--operator--',
    '__0perator__',
    `\uff3f\uff3f${mathSmall('operator', 0xff41)}\uff3f\uff3f`,
    `\uff3f\uff3foperator\uff3f\uff3f`,
    `__${mathSmall('operator', 0x1d41a)}__`,
    `__${mathSmall('operator', 0x1d68a)}__`,
    'operator',
    '__operators__',
    'Jane __operator__'
  ]

  it('a remote speaker named __operator__ or a folded variant never matches or merges', async () => {
    for (const [index, name] of remoteOperatorNames.entries()) {
      const dir = freshDir()
      const id = makeId(dir, true)
      await flushOperator(id, 3, 3)
      const before = profilesOnDisk(dir)
      expect(before, name).toEqual([expect.objectContaining({ name: OPERATOR, samples: 3 })])
      expect(await id.enroll(name, [windowFor(6), windowFor(6), windowFor(6)]), name).toBe(false)
      for (let i = 0; i < 4; i++) await id.labelWindow(windowFor(6))
      expect(id.autoEnrollFromLabeledWindows([{ clusterLabel: 'Speaker 1', name }]), name).toBe(0)
      expect(await enrollSnapshot(id, `remote:${index}`, 6, name), name).toBe(0)
      expect(profilesOnDisk(dir), name).toEqual(before)
      expect(await id.labelWindow(windowFor(6)), name).toMatchObject({ source: 'cluster' })
      expect((await id.labelWindow(windowFor(6)))?.echo, name).toBeFalsy()
      expect(await id.labelWindow(windowFor(3)), name).toMatchObject({ echo: true })
      expect(id.listProfiles(), name).toEqual([])
      expect(peopleOnDisk(dir), name).toEqual([])
    }
  })

  it('property: only the local operator path reaches the operator print', async () => {
    const rng = mulberry32(0xc0ffee)
    const names = [
      OPERATOR,
      '__OPERATOR__',
      ' __operator__ ',
      `${OPERATOR}\u200b`,
      '__\u043eperator__',
      ...Array.from({ length: 24 }, () => randomDisplayName(rng))
    ]
    const violations: string[] = []
    for (const [index, name] of names.entries()) {
      const dir = freshDir()
      const id = makeId(dir, true)
      const attack = async (round: string): Promise<void> => {
        const before = profilesOnDisk(dir).find((profile) => profile.name === OPERATOR) ?? null
        const people = peopleOnDisk(dir)
        if ((await id.enroll(name, [windowFor(6)])) !== false) {
          violations.push(`enroll ${round} ${JSON.stringify(name)}`)
        }
        for (let n = 0; n < 4; n++) await id.labelWindow(windowFor(6))
        if (id.autoEnrollFromLabeledWindows([{ clusterLabel: 'Speaker 1', name }]) !== 0) {
          violations.push(`auto ${round} ${JSON.stringify(name)}`)
        }
        if ((await enrollSnapshot(id, `prop:${index}:${round}`, 6, name)) !== 0) {
          violations.push(`snapshot ${round} ${JSON.stringify(name)}`)
        }
        const after = profilesOnDisk(dir).find((profile) => profile.name === OPERATOR) ?? null
        if (JSON.stringify(after) !== JSON.stringify(before)) {
          violations.push(`operator changed ${round} ${JSON.stringify(name)}`)
        }
        if (JSON.stringify(peopleOnDisk(dir)) !== JSON.stringify(people)) {
          violations.push(`people changed ${round} ${JSON.stringify(name)}`)
        }
      }
      await attack('before-local')
      if (profilesOnDisk(dir).some((profile) => profile.name === OPERATOR)) {
        violations.push(`operator exists before local path ${JSON.stringify(name)}`)
      }
      await flushOperator(id, 4, 3)
      const written = profilesOnDisk(dir).find((profile) => profile.name === OPERATOR)
      if (!written || written.samples !== 3) {
        violations.push(`local path missed ${JSON.stringify(name)} samples=${written?.samples}`)
      }
      await attack('after-local')
      const reinforced = profilesOnDisk(dir).find((profile) => profile.name === OPERATOR)
      if (JSON.stringify(reinforced) !== JSON.stringify(written)) {
        violations.push(`named path merged after local ${JSON.stringify(name)}`)
      }
      await flushOperator(id, 4, 3)
      const again = profilesOnDisk(dir).find((profile) => profile.name === OPERATOR)
      if (again?.samples !== 6) violations.push(`second local flush samples=${again?.samples} ${JSON.stringify(name)}`)
    }
    expect(violations).toEqual([])
  })
})

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function randomDisplayName(rng: () => number): string {
  const alphabet = [
    ...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 _-.',
    '\u200b',
    '\u200c',
    '\u200d',
    '\ufeff',
    '\u00ad',
    '\u043e',
    '\u0430',
    '\u0435',
    '\u0440',
    '\uff3f',
    '\uff4f'
  ]
  const roll = rng()
  if (roll < 0.2) return '__operator__'
  if (roll < 0.35) return ` ${'__OPERATOR__'.slice(0, 4 + Math.floor(rng() * 8))} `
  const len = 1 + Math.floor(rng() * 24)
  let name = ''
  for (let i = 0; i < len; i++) name += alphabet[Math.floor(rng() * alphabet.length)]
  return name
}

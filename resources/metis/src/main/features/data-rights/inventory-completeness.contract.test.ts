import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DATA_STORES, dataStoresFor } from '@shared/data-store-inventory'
import { readModuleSource } from '../../../test-helpers/module-source'
import {
  hitKey,
  mainSources,
  PERSISTED_NAME_REVIEW,
  reviewOf,
  scanPersistedNames
} from '../../../test-helpers/persisted-store-names'
import { createProductionErasers, pathsOf, type ErasureHost } from './erasers'

const MAIN = join(__dirname, '..', '..')
/** Repository-relative path with forward slashes, so the reviewed lists match on Windows too. */
const rel = (file: string): string => relative(MAIN, file).replace(/\\/g, '/')

/** Folders and files under userData that are not owner data, reviewed one by one (model packs, installs, licence, keys, run state). */
const NOT_OWNER_DATA: ReadonlyMap<string, string> = new Map([
  ['local-llm', 'model packs and the local model runtime'],
  ['asr-models', 'speech model packs'],
  ['speech-packs', 'speech model packs'],
  ['models', 'downloaded VAD model packs (Silero VAD ONNX), no owner content'],
  ['voxtral-audio', 'downloaded Voxtral speech model packs, no owner content'],
  ['whisper-sherpa', 'downloaded Whisper speech model packs, no owner content'],
  ['cohere-sherpa', 'downloaded Cohere Transcribe 2 speech model packs, no owner content'],
  ['managed-node', 'managed Node install'],
  ['managed-cli', 'managed CLI installs'],
  ['skills-overrides', 'mode skill overlay shipped with the app'],
  ['run', 'sidecar run state, no content'],
  ['vcredist', 'installer redistributable'],
  ['key-mcp-', 'tool credentials, owned by the credential inventory (G20)'],
  ['auth-session.bin', 'credential inventory (G20)'],
  ['msal-cache.bin', 'credential inventory (G20)'],
  ['license-cache.bin', 'licence cache, credential inventory (G20)'],
  ['identity.json', 'install identity, not owner content'],
  ['machine-id.txt', 'machine id, not owner content'],
  ['managed-config.json', 'organisation configuration, not owner content'],
  ['auth-configured.flag', 'sign-in configuration flag'],
  ['auth-lkg-config.json', 'sign-in configuration'],
  ['smoke-park-state.json', 'smoke test state'],
  ['boot-incomplete.json', 'boot sentinel, no content'],
  ['.cloudflare-key-seeded', 'install marker'],
  ['component-offload-receipts.json', 'component install receipts, no owner content'],
  ['speech-backup-state.json', 'on-device speech backup schedule (identity, resume nonce, counters), no owner content'],
  ['model-policy-cache.json', 'cached organisation model policy, not owner content'],
  ['brain-policy-cache.json', 'cached organisation brain policy, not owner content'],
  [
    '.startup-probe',
    'empty throwaway file created and deleted at once by the startup probe (WIN-LONGPATH), no content'
  ],
  ['update-receipt.json', 'versions and a timestamp of a staged update, content-free'],
  ['cli-autoselect.json', 'which CLI logins were already offered at start (provider ids only), no owner content'],
  ['cli-limits.json', "a CLI login's usage-cap reset time and plain limit text, no owner content"]
])

const topSegment = (path: string): string => path.split('/')[0] ?? path

function inventoriedNames(): Set<string> {
  const names = new Set<string>()
  for (const entry of DATA_STORES) {
    for (const value of [...(entry.names ?? []), ...(entry.paths ?? []), ...(entry.partitionPaths ?? [])]) {
      names.add(value)
      names.add(topSegment(value))
      names.add(value.split('/').at(-1) ?? value)
    }
  }
  return names
}

function sourcesUnder(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      if (name !== '__fixtures__' && name !== 'node_modules') out.push(...sourcesUnder(path))
    } else if (/\.tsx?$/.test(name) && !/\.(test|spec|contract\.test)\.tsx?$/.test(name)) out.push(path)
  }
  return out
}

describe('data store inventory completeness (G82)', () => {
  it('every userData folder named in lifecycle/*-wiring is inventoried', () => {
    const inventoried = inventoriedNames()
    const wiringDir = join(MAIN, 'lifecycle')
    const found: Array<{ file: string; folder: string }> = []
    for (const file of sourcesUnder(wiringDir).filter((f) => /-wiring\.ts$/.test(f))) {
      const text = readFileSync(file, 'utf8')
      for (const match of text.matchAll(/(?:userDataPath\(\)|getPath\('userData'\)),\s*'([^']+)'/g)) {
        found.push({ file: rel(file), folder: match[1] as string })
      }
    }
    expect(found.length).toBeGreaterThan(3)
    const missing = found.filter(
      ({ folder }) => !inventoried.has(folder) && ![...NOT_OWNER_DATA.keys()].some((k) => folder.startsWith(k))
    )
    expect(missing).toEqual([])
  })

  it('every persisted name in all of src/main is reviewed for its own module, and the store it names is inventoried', () => {
    const inventoried = inventoriedNames()
    const hits = scanPersistedNames(MAIN)
    expect(hits.length).toBeGreaterThan(60)
    const unreviewed = hits.filter((hit) => reviewOf(hit) === undefined).map(hitKey)
    expect(unreviewed, 'persisted names with no review for their module').toEqual([])
    const uninventoried = hits.flatMap((hit) => {
      const review = reviewOf(hit)
      if (!review || !('store' in review)) return []
      const covered =
        inventoried.has(review.store) || [...NOT_OWNER_DATA.keys()].some((k) => review.store.startsWith(k))
      return covered ? [] : [`${hitKey(hit)} -> ${review.store}`]
    })
    expect(uninventoried).toEqual([])
  })

  it('the reviewed registry holds no entry whose module no longer has that name', () => {
    const present = new Set(scanPersistedNames(MAIN).map(hitKey))
    expect([...PERSISTED_NAME_REVIEW.keys()].filter((key) => !present.has(key))).toEqual([])
  })

  it('every userData entry named anywhere in src/main is inventoried or on the reviewed non-owner list', () => {
    const inventoried = inventoriedNames()
    const direct = [/getPath\(\s*'userData'\s*\)\s*,\s*'([^']+)'/g, /\buserData(?:Dir|Path)?(?:\(\))?\s*,\s*'([^']+)'/g]
    const missing: string[] = []
    for (const file of mainSources(MAIN)) {
      const text = readFileSync(file, 'utf8')
      for (const pattern of direct) {
        for (const match of text.matchAll(pattern)) {
          const name = match[1] as string
          if (!inventoried.has(name) && ![...NOT_OWNER_DATA.keys()].some((k) => name.startsWith(k))) {
            missing.push(`${rel(file)}: ${name}`)
          }
        }
      }
    }
    expect(missing).toEqual([])
  })

  it('every inventoried name is still defined by its owning module', () => {
    for (const entry of DATA_STORES.filter((e) => e.owner && e.names)) {
      const { text } = readModuleSource(MAIN, `./${(entry.owner as string).replace(/\.ts$/, '')}`)
      for (const name of entry.names ?? []) expect(text, `${entry.id}: ${name}`).toContain(name)
    }
  })

  it('every delete row has a production eraser, and only delete rows do', () => {
    const noop = (): never => {
      throw new Error('not called')
    }
    const host = new Proxy({}, { get: () => noop }) as unknown as ErasureHost
    const erasers = createProductionErasers(host)
    const deletable = dataStoresFor('delete').map((e) => e.id)
    expect(Object.keys(erasers).sort()).toEqual([...deletable].sort())
  })

  it('every delete row names where it is erased from: a path, a partition path, or its own module hook', () => {
    const hooked = new Set([
      'meetings',
      'meeting-drafts',
      'brain',
      'brain-backup',
      'brain-preserved',
      'wiki',
      'artifacts-registry',
      'operator-outbox',
      'history-cache',
      'crash-logs',
      'crashpad-minidumps',
      'main-log',
      'credentials'
    ])
    for (const entry of dataStoresFor('delete')) {
      const paths = (entry.paths?.length ?? 0) + (entry.partitionPaths?.length ?? 0)
      expect(paths > 0 || hooked.has(entry.id), entry.id).toBe(true)
    }
  })
  // SEC-03 item 4: deleting one meeting removes its temporary audio, and the inventory says so.
  it('the temporary meeting audio row names its meeting-delete policy and is erased from both roots', () => {
    const row = DATA_STORES.find((e) => e.id === 'meeting-audio')
    expect(row?.onMeetingDelete).toBe('scrub-or-delete')
    const host = { userData: () => '/u/Metis', partitionId: () => 'legacy' } as unknown as ErasureHost
    expect(pathsOf(row as NonNullable<typeof row>, host)).toContain(join('/u/Metis', 'meeting-audio'))
    const source = readFileSync(join(MAIN, 'lifecycle', 'meeting-audio-wiring.ts'), 'utf8')
    expect(source).toMatch(/deleted:[\s\S]*purgeForFile\(file, 'meeting-deleted'\)/)
  })
})

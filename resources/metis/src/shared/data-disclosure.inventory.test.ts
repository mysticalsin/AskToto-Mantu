import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ROUTER_CAPABILITIES } from './capability-router'
import { SpeechEngineIdSchema } from './contracts/capability'
import { DATA_DISCLOSURES } from '../test-helpers/data-disclosure'
import { hitKey, reviewOf, scanPersistedNames } from '../test-helpers/persisted-store-names'

const mainRoot = join(__dirname, '..', 'main')

// Exclusions: tests and fixtures name throwaway entries; qa-hooks.ts writes only to the QA profile.
function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== '__fixtures__') out.push(...sourceFiles(full))
    } else if (
      /\.tsx?$/.test(entry.name) &&
      !/\.test\.tsx?$/.test(entry.name) &&
      !/^qa-hooks\.tsx?$/.test(entry.name)
    ) {
      out.push(full)
    }
  }
  return out
}

const USER_DATA_ENTRY = [
  /getPath\(\s*'userData'\s*\)\s*,\s*'([^']+)'/g,
  /\buserData(?:Dir|Path)?(?:\(\))?\s*,\s*'([^']+)'/g
]

/** The entries main names directly, plus the top-level entry of every reviewed persisted name (constants and templates included). */
function userDataEntriesInMain(): Set<string> {
  const names = new Set<string>()
  for (const file of sourceFiles(mainRoot)) {
    const text = readFileSync(file, 'utf8')
    for (const pattern of USER_DATA_ENTRY) for (const m of text.matchAll(pattern)) names.add(m[1] as string)
  }
  for (const hit of scanPersistedNames(mainRoot)) {
    const review = reviewOf(hit)
    if (review && 'store' in review) names.add(review.store)
  }
  return names
}

function rowsClaiming(name: string): string[] {
  return DATA_DISCLOSURES.filter((row) =>
    row.userDataEntries.some((e) => (e.endsWith('*') ? name.startsWith(e.slice(0, -1)) : e === name))
  ).map((row) => row.id)
}

describe('disclosure inventory (G83)', () => {
  const found = userDataEntriesInMain()

  it('every userData entry named in src/main has exactly one row', () => {
    expect(found.size).toBeGreaterThan(10)
    const missing = [...found].filter((name) => rowsClaiming(name).length === 0)
    const doubled = [...found].filter((name) => rowsClaiming(name).length > 1)
    expect(missing, 'userData entries with no disclosure row').toEqual([])
    expect(doubled, 'userData entries claimed by more than one row').toEqual([])
  })

  it('every reviewed persisted name that names a store has a disclosure row (G95 P-04)', () => {
    const undisclosed = scanPersistedNames(mainRoot).flatMap((hit) => {
      const review = reviewOf(hit)
      if (!review || !('store' in review)) return []
      return rowsClaiming(review.store).length === 1 ? [] : [`${hitKey(hit)} -> ${review.store}`]
    })
    expect(undisclosed).toEqual([])
  })

  it('names the Operator speech relay in the meeting audio row and the receipts as one plain-text file (G95)', () => {
    const audio = DATA_DISCLOSURES.find((row) => row.id === 'speech-audio')
    expect(`${audio?.leavesDeviceDetail} ${audio?.retention}`).toMatch(/Operator speech relay/)
    const receipts = DATA_DISCLOSURES.find((row) => row.id === 'data-rights-receipts')
    expect(receipts?.storedAt).toMatch(/plain-text file shared by every owner/)
    expect(receipts?.storedAt).not.toMatch(/sealed/)
  })

  it('no row claims a userData entry that main never writes', () => {
    const stale = DATA_DISCLOSURES.flatMap((row) =>
      row.userDataEntries
        .filter((e) => ![...found].some((name) => (e.endsWith('*') ? name.startsWith(e.slice(0, -1)) : e === name)))
        .map((e) => `${row.id}:${e}`)
    )
    expect(stale).toEqual([])
  })

  it('every router capability has exactly one row', () => {
    for (const cap of ROUTER_CAPABILITIES) {
      expect(DATA_DISCLOSURES.filter((r) => r.routerCapabilities.includes(cap)).length, cap).toBe(1)
    }
  })

  it('every speech engine has exactly one row', () => {
    for (const engine of SpeechEngineIdSchema.options) {
      expect(DATA_DISCLOSURES.filter((r) => r.speechEngines.includes(engine)).length, engine).toBe(1)
    }
  })

  it('the meetings folder has a row', () => {
    expect(DATA_DISCLOSURES.filter((r) => r.meetingsFolder).length).toBe(1)
  })

  it('discloses the CLI offer file and the usage-limit file on one on-device row', () => {
    const names = ['cli-autoselect.json', 'cli-limits.json']
    const rows = names.map((name) => DATA_DISCLOSURES.filter((row) => row.userDataEntries.includes(name)))
    for (const [name, claimed] of names.map((name, i) => [name, rows[i]] as const)) {
      expect(claimed, name).toHaveLength(1)
    }
    const row = rows[0]?.[0]
    expect(row?.id).toBe(rows[1]?.[0]?.id)
    expect(row?.kind).toBe('app-component')
    expect(row?.leavesDevice).toBe('never')
    expect(row?.privacyClass).toBe('P1')
    expect(row?.leavesDeviceDetail).toBe('')
    const retention =
      'Kept while that CLI stays signed in, including after Disconnect. ' +
      'Removed when that CLI is signed out or missing. A usage limit drops after its reset time.'
    const howToDelete =
      'Sign out or remove that CLI to drop its offer. Delete Métis app data to remove both files.'
    expect(row?.retention).toBe(retention)
    expect(row?.howToDelete).toBe(howToDelete)
    const copy = `${row?.reads} ${row?.storedAt} ${row?.retention} ${row?.howToDelete}`
    expect(copy).not.toMatch(/transcript|meeting content|password|token|sealed|email/i)
    expect(copy).toMatch(/provider/i)
    expect(row?.userDataEntries).toEqual(names)
  })
})

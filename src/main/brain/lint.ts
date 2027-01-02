import { basename, join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { isDismissedSuggestion } from '@shared/provenance-dismiss'
import {
  DealEntitySchema,
  PersonEntitySchema,
  type BrainIndex,
  type DealEntity,
  type PersonEntity
} from '@shared/brain'
import { storageAt } from '../infra/storage/meetings-storage'
import { resolveMeetingsFolder } from '../transcripts'
import { brainRelDir } from './brain-root'
import { migrateDeal, migratePerson } from './entity-migrate'
import { holdStore } from './hold-store'
import { loadJsonBatch, slugify } from './store'

// ── Lint (Karpathy's "health check" pass — flag, never auto-fix) ─────────────

/** One lintBrainDetailed finding, entity-linked so a consumer (brain:attention, Task MI-3) can offer a
 *  jump action straight to the record page — `lintBrain`'s plain string[] (idx.warnings, unchanged since
 *  before MI-3) throws that linkage away, keeping only `detail`. */
export interface LintFinding {
  entityKind: 'person' | 'deal'
  id: string
  label: string
  detail: string
}

/** Multi-account check for one person, from already-loaded data (shared by the sync and gateway callers). */
export function lintPerson(slug: string, p: PersonEntity): LintFinding[] {
  // A2 fix (D8): the old check derived "orgs" from the single p.account field mapped once per
  // stance_trail entry, so it could never produce more than one distinct value — it never fired.
  // org_provenance's current value + its full superseded history (see mergeExtraction's org merge)
  // is the actual per-meeting account association record; dedupe by SLUG (not raw text) since two
  // spellings of the same account name must not falsely count as "multiple accounts".
  const bySlug = new Map<string, string>() // account slug -> a display value seen for it
  const consider = (v: string | null | undefined): void => {
    if (v && !bySlug.has(slugify(v))) bySlug.set(slugify(v), v)
  }
  // A dismissed organization is not an association the reviewer accepts (FRI-02).
  if (!isDismissedSuggestion(p.org_provenance)) consider(p.org_provenance?.value)
  for (const prior of p.org_provenance?.superseded ?? []) if (!prior.dismissed) consider(prior.value)
  if (bySlug.size <= 1) return []
  const detail = `Person "${p.name}" is linked to multiple accounts: ${[...bySlug.values()].join(', ')}`
  return [{ entityKind: 'person', id: slug, label: p.name, detail }]
}

/** Closed-deal-with-a-live-band check for one deal, from already-loaded data. */
export function lintDeal(slug: string, d: DealEntity): LintFinding[] {
  if (d.outcome === 'open' || !d.win_likelihood_band) return []
  const detail = `Deal "${d.name}" is ${d.outcome} but still carries a live win-likelihood band`
  return [{ entityKind: 'deal', id: slug, label: d.name, detail }]
}

/**
 * Every record of one kind, in slug order. Null when the disk did not answer for the folder or for a file: a list made
 * then could be short, and it is saved. A file that answered but cannot be decrypted or parsed is left out.
 */
async function loadEvery<T>(
  s: Settings,
  kind: 'person' | 'deal',
  parse: (v: unknown, slug: string) => T
): Promise<Array<[string, T]> | null> {
  const listing = await storageAt(resolveMeetingsFolder(s)).list(join(brainRelDir(), 'entities', kind))
  if (listing.status === 'missing') return []
  if (listing.status !== 'ok') return null
  const slugs = listing.names
    .filter((f) => f.endsWith('.json'))
    .map((f) => basename(f, '.json'))
    .sort()
  const rels = slugs.map((slug) => join('entities', kind, `${slug}.json`))
  let answered = true
  const values = await loadJsonBatch(s, rels, (v, rel) => parse(v, basename(rel, '.json')), {
    download: true,
    unanswered: () => (answered = false)
  })
  if (!answered) return null
  return slugs.flatMap((slug, i): Array<[string, T]> => {
    const value = values[i]
    return value ? [[slug, value]] : []
  })
}

/** Null: the disk did not answer for every record. */
export async function lintBrainDetailed(s: Settings): Promise<LintFinding[] | null> {
  const people = await loadEvery(s, 'person', (v, slug) => migratePerson(PersonEntitySchema.parse(v), slug))
  if (!people) return null
  const deals = await loadEvery(s, 'deal', (v, slug) => migrateDeal(DealEntitySchema.parse(v), slug))
  if (!deals) return null
  return [...people.flatMap(([slug, p]) => lintPerson(slug, p)), ...deals.flatMap(([slug, d]) => lintDeal(slug, d))]
}

/** Plain-string lint warnings (idx.warnings — the shape the dashboard and index.json have always used).
 *  A thin projection over lintBrainDetailed so there is exactly one implementation of the checks
 *  themselves; behavior/wording is unchanged from before Task MI-3. */
export async function lintBrain(s: Settings): Promise<string[] | null> {
  return (await lintBrainDetailed(s))?.map((f) => f.detail) ?? null
}

/**
 * The index change that saves the warnings: they are read first, because the change itself cannot wait. The index
 * keeps the warnings it had when records did not answer, or when its store was purged or changed owner meanwhile.
 */
export async function lintWarningsChange(s: Settings): Promise<(idx: BrainIndex) => void> {
  const stillOpen = holdStore()
  const warnings = await lintBrain(s)
  return (idx) => {
    if (warnings && stillOpen()) idx.warnings = warnings
  }
}

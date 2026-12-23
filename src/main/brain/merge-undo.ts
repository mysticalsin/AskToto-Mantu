/**
 * Undo of a merge: what it renamed on other records, and whether the target changed since, so that Undo never
 * discards something that happened after it.
 */
import { z } from 'zod'
import type { Settings } from '@shared/ipc'
import type { AccountEntity, DealEntity, EntityKind, PersonEntity } from '@shared/brain'
import { slugify } from './entity-values'
import { listEntities, readAccount, readDeal, readPerson, writeAccount, writeDeal, writePerson } from './store'

type Entity = PersonEntity | AccountEntity | DealEntity

const RenamedSchema = z.object({
  /** Deals that named the merged-away company. */
  deals: z.array(z.object({ id: z.string(), account: z.string() })),
  /** People whose company, now or earlier, was the merged-away one. */
  people: z.array(
    z.object({
      id: z.string(),
      account: z.string().optional(),
      history: z.array(z.object({ file: z.string(), value: z.string() }))
    })
  ),
  /** Companies that listed the merged-away person or deal. */
  accounts: z.array(z.object({ id: z.string(), names: z.array(z.string()), had: z.boolean() }))
})
type Renamed = z.infer<typeof RenamedSchema>

/** Read BEFORE the merge: the same names its repaint will match. */
export function renamedByMerge(s: Settings, kind: EntityKind, from: Entity, intoName: string): Renamed {
  const forms = new Set([from.name, from.id, ...from.aliases].map(slugify).filter(Boolean))
  const hit = (name: string): boolean => forms.has(slugify(name))
  const out: Renamed = { deals: [], people: [], accounts: [] }
  if (kind === 'account') {
    for (const id of listEntities(s, 'deal')) {
      const deal = readDeal(s, id)
      if (deal && hit(deal.account)) out.deals.push({ id, account: deal.account })
    }
    for (const id of listEntities(s, 'person')) {
      const org = readPerson(s, id)?.org_provenance
      if (!org) continue
      const history = org.superseded.filter((e) => hit(e.value)).map((e) => ({ file: e.source_file, value: e.value }))
      const account = hit(org.value) ? org.value : undefined
      if (account !== undefined || history.length) out.people.push({ id, account, history })
    }
    return out
  }
  const field = kind === 'person' ? 'people' : 'deals'
  for (const id of listEntities(s, 'account')) {
    const list = readAccount(s, id)?.[field] ?? []
    const names = list.filter(hit)
    if (names.length) out.accounts.push({ id, names, had: list.includes(intoName) })
  }
  return out
}

/** Puts the earlier names back wherever the record still carries the survivor's. */
export async function restoreRenamed(s: Settings, kind: EntityKind, intoName: string, undo: unknown): Promise<void> {
  const parsed = RenamedSchema.safeParse(undo)
  if (!parsed.success) return // a merge made before this was recorded
  for (const { id, account } of parsed.data.deals) {
    const deal = readDeal(s, id)
    if (deal?.account === intoName) await writeDeal(s, id, { ...deal, account })
  }
  for (const { id, account, history } of parsed.data.people) {
    const person = structuredClone(readPerson(s, id))
    const org = person?.org_provenance
    if (!person || !org) continue
    if (account !== undefined && org.value === intoName) {
      org.value = account
      person.account = account
    }
    for (const earlier of org.superseded) {
      const was = history.find((h) => h.file === earlier.source_file)
      if (was && earlier.value === intoName) earlier.value = was.value
    }
    await writePerson(s, id, person)
  }
  const field = kind === 'person' ? 'people' : 'deals'
  for (const { id, names, had } of parsed.data.accounts) {
    const account = readAccount(s, id)
    if (!account) continue
    const list = account[field].filter((n) => had || n !== intoName)
    await writeAccount(s, id, { ...account, [field]: [...new Set([...list, ...names])] })
  }
}

const stable = (v: unknown): string =>
  JSON.stringify(v, (_key, x) =>
    x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : x
  ) ?? ''

/** A provenance field compares by what it says, not by the history a merge folds into it. */
const said = (v: unknown): string =>
  v && typeof v === 'object' && 'superseded' in v && 'value' in v
    ? stable([v.value, 'state' in v && v.state, 'dismissed' in v && v.dismissed])
    : stable(v)

const files = (e: Entity): string[] => e.meetings.map((m) => m.file)

/** True when the merged record holds anything that neither side held: a meeting read, a mark or an edit since. */
export function changedSinceMerge(current: Entity | null, from: Entity, into: Entity): boolean {
  if (!current) return true
  if (stable([...new Set(files(current))].sort()) !== stable([...new Set([...files(from), ...files(into)])].sort()))
    return true
  const a = from as unknown as Record<string, unknown>
  const b = into as unknown as Record<string, unknown>
  return Object.entries(current).some(([key, value]) => {
    if (key === 'aliases' || key === 'meetings') return false
    if (!Array.isArray(value)) return said(value) !== said(a[key]) && said(value) !== said(b[key])
    const known = new Set([a[key], b[key]].flatMap((side) => (Array.isArray(side) ? side.map(stable) : [])))
    return value.some((item) => !known.has(stable(item)))
  })
}

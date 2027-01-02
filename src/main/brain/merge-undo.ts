/**
 * What a rename or merge repaints for a person, and Undo of a merge: what it renamed on other records, and whether
 * the target changed since, so that Undo never discards something that happened after it.
 */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Settings } from '@shared/ipc'
import {
  GraphEdgeSchema,
  GraphNodeSchema,
  type AccountEntity,
  type BrainGraph,
  type DealEntity,
  type EntityKind,
  type PersonEntity
} from '@shared/brain'
import { cloneEntity, pushUnique, slugify } from './entity-values'
import {
  commitmentKey,
  listEntities,
  readAccount,
  readDeal,
  readGraph,
  readPerson,
  writeAccount,
  writeDeal,
  writeGraph,
  writePerson
} from './store'

type Entity = PersonEntity | AccountEntity | DealEntity

const PROMISE_KINDS = ['person', 'deal'] as const
type PromiseKind = (typeof PROMISE_KINDS)[number]
const readPromised = (s: Settings, kind: PromiseKind, id: string): PersonEntity | DealEntity | null =>
  kind === 'person' ? readPerson(s, id) : readDeal(s, id)
const writePromised = (s: Settings, kind: PromiseKind, id: string, record: PersonEntity | DealEntity): Promise<void> =>
  kind === 'person' ? writePerson(s, id, record as PersonEntity) : writeDeal(s, id, record as DealEntity)
/** A promise is named in the journal by a hash, so that Undo keeps none of its words. */
const promiseKey = (text: string): string => createHash('sha256').update(commitmentKey(text)).digest('hex')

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
  accounts: z.array(z.object({ id: z.string(), names: z.array(z.string()), had: z.boolean() })),
  /** The merged-away graph node and its edges; `had`: the survivor already had the same edge. */
  graph: z
    .object({
      from: z.string(),
      into: z.string(),
      node: GraphNodeSchema.optional(),
      edges: z.array(z.object({ edge: GraphEdgeSchema, had: z.boolean() }))
    })
    .optional(),
  /** Promises that named the merged-away person. */
  promises: z
    .array(z.object({ kind: z.enum(PROMISE_KINDS), id: z.string(), key: z.string(), by: z.string() }))
    .default([])
})
type Renamed = z.infer<typeof RenamedSchema>

type Edge = BrainGraph['edges'][number]
const edgeKey = (e: Edge): string => `${e.from}|${e.to}|${e.rel}`

/** The edges the merge is about to move onto the survivor. */
function graphMovedByMerge(s: Settings, from: string, into: string): Renamed['graph'] {
  const graph = readGraph(s)
  const existing = new Set(graph.edges.map(edgeKey))
  const moved = (id: string): string => (id === from ? into : id)
  return {
    from,
    into,
    node: graph.nodes.find((n) => n.id === from),
    edges: graph.edges
      .filter((e) => e.from === from || e.to === from)
      .map((edge) => ({ edge, had: existing.has(edgeKey({ ...edge, from: moved(edge.from), to: moved(edge.to) })) }))
  }
}

/** The saved undo without the graph edges that end on a retracted node, so no trace of it stays in the journal. */
export function withoutGraphEnds(
  undo: unknown,
  gone: (nodeId: string) => boolean
): { undo: unknown; changed: boolean } {
  const parsed = RenamedSchema.safeParse(undo)
  const graph = parsed.data?.graph
  const edges = graph?.edges.filter(({ edge }) => !gone(edge.from) && !gone(edge.to))
  if (!parsed.success || !graph || !edges || edges.length === graph.edges.length) return { undo, changed: false }
  return { undo: { ...parsed.data, graph: { ...graph, edges } }, changed: true }
}

/** Takes the moved edges off the survivor and puts the merged-away node and its edges back. */
async function restoreGraph(s: Settings, saved: NonNullable<Renamed['graph']>): Promise<void> {
  const { from, into, node, edges } = saved
  const graph = readGraph(s)
  const moved = (id: string): string => (id === from ? into : id)
  const added = new Set(
    edges.filter((x) => !x.had).map(({ edge }) => edgeKey({ ...edge, from: moved(edge.from), to: moved(edge.to) }))
  )
  const nodes = node && !graph.nodes.some((n) => n.id === node.id) ? [...graph.nodes, node] : graph.nodes
  const known = new Set(nodes.map((n) => n.id))
  const next = new Map(graph.edges.filter((e) => !added.has(edgeKey(e))).map((e) => [edgeKey(e), e]))
  // An end that a later removal took away stays away.
  for (const { edge } of edges) if (known.has(edge.from) && known.has(edge.to)) next.set(edgeKey(edge), edge)
  await writeGraph(s, { nodes, edges: [...next.values()] })
}

/** Read BEFORE the merge: the same names its repaint will match, and the graph edges it will move. */
export function renamedByMerge(
  s: Settings,
  merge: { kind: EntityKind; fromId: string; intoId: string },
  from: Entity,
  intoName: string
): Renamed {
  const { kind } = merge
  const forms = new Set([from.name, from.id, ...from.aliases].map(slugify).filter(Boolean))
  const hit = (name: string): boolean => forms.has(slugify(name))
  const out: Renamed = {
    deals: [],
    people: [],
    accounts: [],
    promises: [],
    graph: graphMovedByMerge(s, `${kind}:${merge.fromId}`, `${kind}:${merge.intoId}`)
  }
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
  if (kind === 'person') {
    for (const promiseKind of PROMISE_KINDS) {
      for (const id of listEntities(s, promiseKind)) {
        for (const c of readPromised(s, promiseKind, id)?.commitments ?? []) {
          if (hit(c.by)) out.promises.push({ kind: promiseKind, id, key: promiseKey(c.text), by: c.by })
        }
      }
    }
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
  if (parsed.data.graph) await restoreGraph(s, parsed.data.graph)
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
  for (const { kind: promiseKind, id, key, by } of parsed.data.promises) {
    const record = readPromised(s, promiseKind, id)
    if (!record) continue
    const commitments = record.commitments.map((c) =>
      c.by === intoName && promiseKey(c.text) === key ? { ...c, by } : c
    )
    await writePromised(s, promiseKind, id, { ...record, commitments })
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
    // Who made a promise is not compared: the merge itself repaints it with the kept name.
    const bare = (item: unknown): string =>
      key === 'commitments' ? stable({ ...(item as object), by: undefined }) : stable(item)
    const known = new Set([a[key], b[key]].flatMap((side) => (Array.isArray(side) ? side.map(bare) : [])))
    return value.some((item) => !known.has(bare(item)))
  })
}

/** A person's identity changed (renamed, OR merged into another person, both callers below): retroactively
 *  repaint the bare display-name strings every account's `.people[]` holds (a plain array of names, not
 *  slugs: mergeExtraction pushes `p.name` verbatim, so a stale entry never self-corrects). Rewritten
 *  entries are re-deduped with the same exact-string `pushUnique` key mergeExtraction itself uses for
 *  this array, so a name change that makes two entries collide collapses them exactly like a fresh
 *  ingest would. `newName` is the entity's own new name for a rename, or the SURVIVING entity's
 *  (unchanged) current name for a merge. The `by` of promises is repainted the same way, except where it may mean
 *  another person who goes by that name: only on `ownId`'s record is it then certainly this one. */
export async function sweepPersonNameDependents(
  s: Settings,
  newName: string,
  surfaceForms: Set<string>,
  ownId: string
): Promise<void> {
  for (const slug of listEntities(s, 'account')) {
    const account = readAccount(s, slug)
    if (!account || !account.people.some((n) => surfaceForms.has(slugify(n)))) continue
    const working = cloneEntity(account)
    const deduped: string[] = []
    for (const n of working.people) pushUnique(deduped, surfaceForms.has(slugify(n)) ? newName : n, (x) => x)
    working.people = deduped
    await writeAccount(s, slug, working)
  }
  // A promise says who made it: on a person or a deal it names the same record, so it takes the new name too.
  const shared = new Set<string>()
  for (const other of listEntities(s, 'person')) {
    const person = other === ownId ? null : readPerson(s, other)
    for (const known of person ? [person.name, ...person.aliases] : []) shared.add(slugify(known))
  }
  for (const kind of PROMISE_KINDS) {
    for (const id of listEntities(s, kind)) {
      const record = readPromised(s, kind, id)
      const own = kind === 'person' && id === ownId
      const hit = (name: string): boolean => surfaceForms.has(slugify(name)) && (own || !shared.has(slugify(name)))
      if (!record?.commitments.some((c) => hit(c.by))) continue
      const commitments = record.commitments.map((c) => (hit(c.by) ? { ...c, by: newName } : c))
      await writePromised(s, kind, id, { ...record, commitments })
    }
  }
}

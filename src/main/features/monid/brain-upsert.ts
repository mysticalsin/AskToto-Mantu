import { AccountEntitySchema, PersonEntitySchema, type AccountEntity, type PersonEntity } from '@shared/brain'
import type { Settings } from '@shared/ipc'
import type { MonidMeetingPrepResult } from '@shared/monid-prep'
import { loadAliasMap } from '../../brain/alias-map-load'
import { resolveEntitySlug } from '../../brain/corrections'
import { isSuppressed } from '../../brain/forget-suppress'
import { markBrainChanged } from '../../brain/ingest'
import {
  cloneEntity,
  indexUnavailableAsync,
  readAccount,
  readGraph,
  readPerson,
  slugify,
  withEntityLock,
  writeAccount,
  writeGraph,
  writePerson
} from '../../brain/store'
import { resolveMemoryAccess } from '../../memory-partition/memory-access'

const HUMAN_LOCKED_STATES = new Set(['pinned', 'edited', 'verified'])

function isHumanLocked(state: string | undefined): boolean {
  return Boolean(state && HUMAN_LOCKED_STATES.has(state))
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10)
}

export interface MonidBrainUpsertResult {
  accountsUpserted: number
  peopleUpserted: number
}

/**
 * Upserts Monid 360 enriched company and attendee snapshots into the local Mantu Intelligence
 * `.brain` store (account entities, person entities, and the knowledge graph) so enrichment immediately
 * populates Mantu Intelligence views and future pre-briefs. Respects G19 memory partitions,
 * GDPR erasure suppression, alias merges, and human-pinned provenance.
 */
export async function upsertMonidPrepIntoBrain(
  s: Settings,
  prep: MonidMeetingPrepResult
): Promise<MonidBrainUpsertResult> {
  const access = await resolveMemoryAccess().catch(() => ({ status: 'locked' as const }))
  if (access.status !== 'ok' || (await indexUnavailableAsync(s))) {
    return { accountsUpserted: 0, peopleUpserted: 0 }
  }

  const enrichedPeople = prep.people.filter((p) => p.sources.length > 0 && p.name.trim().length > 0)
  const company = prep.company && prep.company.name.trim().length > 0 ? prep.company : null
  if (!company && enrichedPeople.length === 0) {
    return { accountsUpserted: 0, peopleUpserted: 0 }
  }

  let accountsUpserted = 0
  let peopleUpserted = 0
  const date = todayIso()

  await withEntityLock(async () => {
    const aliasMap = await loadAliasMap(s)
    const graph = cloneEntity(readGraph(s))
    const nodeIds = new Set(graph.nodes.map((n) => n.id))
    const edgeKeys = new Set(graph.edges.map((e) => `${e.from}|${e.rel}|${e.to}`))
    let graphDirty = false

    const ensureNode = (id: string, type: 'person' | 'account', label: string): void => {
      if (nodeIds.has(id)) return
      nodeIds.add(id)
      graph.nodes.push({ id, type, label })
      graphDirty = true
    }

    const ensureEdge = (from: string, to: string, rel: string): void => {
      const k = `${from}|${rel}|${to}`
      if (edgeKeys.has(k)) return
      edgeKeys.add(k)
      graph.edges.push({ from, to, rel, confidence: 'EXTRACTED' })
      graphDirty = true
    }

    const pendingAccounts = new Map<string, { entity: AccountEntity; dirty: boolean }>()

    const getOrCreateAccount = (
      slug: string,
      fallbackName: string,
      forceDirty = false
    ): { entity: AccountEntity; dirty: boolean } => {
      const cached = pendingAccounts.get(slug)
      if (cached) {
        if (forceDirty) cached.dirty = true
        return cached
      }
      const existing = readAccount(s, slug)
      const entity = existing
        ? cloneEntity(existing)
        : AccountEntitySchema.parse({
            schema_version: 2,
            id: slug,
            aliases: [],
            name: fallbackName.trim() || slug,
            sector: 'other',
            strategic: false,
            people: [],
            deals: [],
            meetings: [],
            win_reasons: [],
            loss_reasons: []
          })
      const entry = { entity, dirty: !existing || forceDirty }
      pendingAccounts.set(slug, entry)
      return entry
    }

    let accountSlug: string | null = null
    let accountName: string | null = null

    if (company) {
      const baseSlug = slugify(company.name)
      if (baseSlug) {
        accountSlug = resolveEntitySlug(aliasMap, 'account', baseSlug)
        const accEntry = getOrCreateAccount(accountSlug, company.name.trim(), true)
        accountName = accEntry.entity.name
        ensureNode(`account:${accountSlug}`, 'account', accEntry.entity.name)
      }
    }

    for (const p of enrichedPeople) {
      if (isSuppressed(s, p.name)) continue
      const baseSlug = slugify(p.name)
      if (!baseSlug) continue
      const personSlug = resolveEntitySlug(aliasMap, 'person', baseSlug)
      const existing = readPerson(s, personSlug)
      const roleVal = p.title || p.headline || null
      const orgVal = p.company || accountName || null

      const next: PersonEntity = existing
        ? cloneEntity(existing)
        : PersonEntitySchema.parse({
            schema_version: 2,
            id: personSlug,
            aliases: [],
            name: p.name.trim(),
            role: null,
            account: null,
            meetings: [],
            stance_trail: [],
            commitments: []
          })

      let dirty = !existing
      if (roleVal && !next.role && !isHumanLocked(next.role_provenance?.state)) {
        next.role = roleVal.slice(0, 140)
        next.role_provenance = {
          value: next.role,
          confidence: 'EXTRACTED',
          state: 'extracted',
          source_file: 'monid-linkedin',
          date,
          quote: roleVal.slice(0, 140),
          superseded: next.role_provenance?.superseded ?? []
        }
        dirty = true
      }
      if (orgVal && !next.account && !isHumanLocked(next.org_provenance?.state)) {
        next.account = orgVal.slice(0, 120)
        next.org_provenance = {
          value: next.account,
          confidence: 'EXTRACTED',
          state: 'extracted',
          source_file: 'monid-linkedin',
          date,
          quote: orgVal.slice(0, 120),
          superseded: next.org_provenance?.superseded ?? []
        }
        dirty = true
      }

      if (dirty) {
        await writePerson(s, personSlug, next)
        peopleUpserted += 1
      }
      ensureNode(`person:${personSlug}`, 'person', next.name)

      const linkedAccountSlug =
        accountSlug ?? (next.account ? resolveEntitySlug(aliasMap, 'account', slugify(next.account)) : null)
      if (linkedAccountSlug) {
        const linkedEntry = getOrCreateAccount(linkedAccountSlug, next.account ?? linkedAccountSlug)
        const personDisplayName = next.name
        if (!linkedEntry.entity.people.some((entry) => entry === personDisplayName || slugify(entry) === personSlug)) {
          linkedEntry.entity.people = [...linkedEntry.entity.people, personDisplayName]
          linkedEntry.dirty = true
        }
        ensureNode(`account:${linkedAccountSlug}`, 'account', linkedEntry.entity.name)
        ensureEdge(`person:${personSlug}`, `account:${linkedAccountSlug}`, 'works-at')
      }
    }

    for (const [slug, entry] of pendingAccounts) {
      if (!entry.dirty) continue
      await writeAccount(s, slug, entry.entity)
      accountsUpserted += 1
    }
    if (graphDirty) {
      await writeGraph(s, graph)
    }
  })

  if (accountsUpserted > 0 || peopleUpserted > 0) {
    await markBrainChanged(s).catch(() => undefined)
  }
  return { accountsUpserted, peopleUpserted }
}

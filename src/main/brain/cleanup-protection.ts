/**
 * What the cleanup of old guesses must not touch: everything a person entered. Only fingerprints leave this module,
 * so the pending-retraction record can carry them across a quit without holding a name.
 */
import type { Settings } from '@shared/ipc'
import type { AccountEntity, DealEntity, EntityKind, PersonEntity, ProvenantField } from '@shared/brain'
import { isDismissedSuggestion } from '@shared/provenance-dismiss'
import { mainLog } from '../logger'
import { loadAliasMap } from './alias-map-load'
import { readCorrectionsJournalSafe, resolveEntitySlug } from './corrections'
import { readDealDecisionsFile } from './deal-decisions'
import { slugify } from './entity-values'
import { readHumanMarks } from './human-marks'
import { deadFp } from './retract-journal'

/** `hold`: left exactly as they are. `keep`: a typed name, so the record stays with its human fields only. */
export interface CleanupProtection {
  hold: string[]
  keep: string[]
}

/** null when a store of human input cannot be read: nothing may be removed then. */
export async function cleanupProtection(s: Settings): Promise<CleanupProtection | null> {
  try {
    const journal = await readCorrectionsJournalSafe(s)
    if (!journal.ok) return null
    const marks = await readHumanMarks(s)
    const { decisions } = await readDealDecisionsFile(s)
    const aliases = await loadAliasMap(s)
    const hold = new Set<string>()
    const keep = new Set<string>()
    const add = (set: Set<string>, kind: EntityKind, key: string | undefined): void => {
      if (!key) return
      set.add(deadFp(kind, slugify(key)))
      set.add(deadFp(kind, resolveEntitySlug(aliases, kind, key)))
    }
    for (const e of journal.entries) {
      if (e.kind === 'entity_rename') add(keep, e.payload.kind, e.payload.id)
      else if (e.kind === 'field_update' || e.kind === 'field_dismiss') add(hold, e.payload.kind, e.payload.id)
      else if (e.kind === 'entity_merge') {
        add(hold, e.payload.kind, e.payload.fromId)
        add(hold, e.payload.kind, e.payload.intoId)
      } else if (e.kind === 'commitment_reject') {
        add(hold, 'person', e.payload.personSlug)
        add(hold, 'deal', e.payload.dealSlug)
      }
    }
    for (const key of [...Object.keys(marks.dealOutcomes), ...Object.keys(decisions)]) add(hold, 'deal', key)
    for (const [key, mark] of Object.entries(marks.commitmentStatus)) {
      add(hold, 'deal', mark.dealSlug ?? key.split('::')[0])
      add(hold, 'person', mark.personSlug)
    }
    return { hold: [...hold], keep: [...keep] }
  } catch (error) {
    mainLog.warn(`[brain] what a person entered cannot be read, so nothing is cleaned up: ${String(error)}`)
    return null
  }
}

type Entity = PersonEntity | AccountEntity | DealEntity

/** A done state, a pin, an edit or a dismissal written on the record itself. */
function personEntered(e: Entity): boolean {
  if ('outcome' in e && e.outcome !== 'open') return true
  if ('commitments' in e && e.commitments.some((c) => c.status !== 'open')) return true
  return Object.values(e as Record<string, unknown>).some((v) => {
    if (!v || typeof v !== 'object' || !('superseded' in v)) return false
    const field = v as ProvenantField<unknown>
    return field.state === 'pinned' || field.state === 'edited' || isDismissedSuggestion(field)
  })
}

/** How the cleanup must treat one record. */
export function protector(
  store: Record<EntityKind, Map<string, Entity>>,
  protection: CleanupProtection
): (kind: EntityKind, slug: string, entity: Entity) => 'hold' | 'keep' | null {
  const hold = new Set(protection.hold)
  const keep = new Set(protection.keep)
  const has = (set: Set<string>, kind: EntityKind, slug: string, e: Entity): boolean =>
    [slug, slugify(e.name), ...e.aliases.map(slugify)].some((id) => set.has(deadFp(kind, id)))
  const held = (kind: EntityKind, slug: string, e: Entity): boolean => personEntered(e) || has(hold, kind, slug, e)
  // The company of a held deal keeps its name, so the deal still points at something.
  for (const [slug, deal] of store.deal)
    if (held('deal', slug, deal)) keep.add(deadFp('account', slugify((deal as DealEntity).account)))
  return (kind, slug, e) => (held(kind, slug, e) ? 'hold' : has(keep, kind, slug, e) ? 'keep' : null)
}

import type { Settings } from '@shared/ipc'
import type { DealEntity } from '@shared/brain'
import { legacyOutcomeFor, type DealDecision } from '@shared/brain-decision'
import { readDealDecisionsFile, recordDealDecision, type DealKeyResolver } from './deal-decisions'
import { readHumanMarks, recordDealOutcomeMark } from './human-marks'
import { cloneEntity, readDeal, withEntityLock, writeDeal } from './store'

/**
 * Record (or, for null, clear) a deal's decision: result, dates and reason. The sidecar is written FIRST
 * (the human record is durable before the entity changes), then the legacy human mark, then deal.outcome
 * follows the result (killed and no_bid read as 'lost' there; see legacyOutcomeFor). Same lock and null
 * contract as setDealOutcome, which stays as the plain open/won/lost path. Its only caller is the
 * brain:setDealDecision IPC handler. Lives beside store.ts, not in it: deal-decisions.ts must not import
 * store.ts, and store.ts stays under its size ceiling.
 */
export async function setDealDecision(
  s: Settings,
  dealSlug: string,
  decision: DealDecision | null,
  resolveDeal?: DealKeyResolver
): Promise<DealEntity | null> {
  return withEntityLock(async () => {
    const read = readDeal(s, dealSlug)
    if (!read) return null
    const outcome = decision ? legacyOutcomeFor(decision.result) : 'open'
    // Read both human stores before writing either, so an unavailable one cannot leave a half-finished save.
    await readHumanMarks(s)
    await readDealDecisionsFile(s)
    await recordDealDecision(s, dealSlug, decision, resolveDeal)
    await recordDealOutcomeMark(s, dealSlug, outcome)
    const deal = cloneEntity(read)
    deal.outcome = outcome
    await writeDeal(s, dealSlug, deal)
    return deal
  })
}

import { z } from 'zod'
import { BRAIN_FILTER_COUNT_KEYS, BRAIN_SKIP_REASONS } from '@shared/brain-filter-event'

/** Test-only strict shape of a retention-filter event: a closed set of integer counts, or a closed reason. */
export const BrainFilterEventSchemaForTests = z.union([
  z
    .object({
      kind: z.literal('filtered'),
      counts: z
        .object(Object.fromEntries(BRAIN_FILTER_COUNT_KEYS.map((k) => [k, z.number().int().nonnegative()])))
        .strict()
    })
    .strict(),
  z.object({ kind: z.literal('skipped'), reason: z.enum(BRAIN_SKIP_REASONS) }).strict()
])

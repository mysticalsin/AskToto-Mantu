import { z } from 'zod'

/** `said`: a transcript line with this person's name holds it. Rows without it were given to everyone present. */
export const stanceTrailSchema = z
  .array(z.object({ meeting: z.string(), kind: z.string(), statement: z.string(), said: z.boolean().optional() }))
  .default([])

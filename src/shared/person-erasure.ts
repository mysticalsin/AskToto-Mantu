/**
 * The receipt of forgetting ONE person (enterprise plan S4, a data-subject request). Like the full-erasure receipt
 * (data-rights.ts) it carries closed codes and counts only: a short hash of the entity id so the person can match a
 * line to their request, never a name, an email, a path or the text of an error.
 */
import { z } from 'zod'
import { DATA_STORE_IDS, type DataStoreId } from './data-store-inventory'

const COUNT = z.number().int().nonnegative().max(10_000_000)
const STORE_ID = z.enum(DATA_STORE_IDS as [DataStoreId, ...DataStoreId[]])

export const PersonErasureReceiptSchema = z
  .object({
    receiptId: z.string().regex(/^[0-9a-f]{32}$/),
    at: z.number().int().nonnegative(),
    idHash: z.string().regex(/^[0-9a-f]{12}$/),
    complete: z.boolean(),
    counts: z
      .object({
        extractions: COUNT,
        items: COUNT,
        entities: COUNT,
        journal: COUNT,
        marks: COUNT,
        copies: COUNT,
        graph: COUNT,
        wiki_pages: COUNT
      })
      .strict(),
    /** Stores this erasure cannot reach, with the closed code why (the memory server, the Operator's records). */
    exceptions: z.array(z.object({ store: STORE_ID, code: z.string().regex(/^[a-z0-9-]{1,64}$/) }).strict()).max(32)
  })
  .strict()
export type PersonErasureReceipt = z.infer<typeof PersonErasureReceiptSchema>

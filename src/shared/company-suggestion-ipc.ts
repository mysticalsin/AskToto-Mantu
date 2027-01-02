import { z } from 'zod'

/** "Same company?" channels for the Mantu Intelligence window, kept out of ipc.ts (over its size cap). */
export const COMPANY_IPC = {
  merge: 'brain:companyMerge',
  keepApart: 'brain:companyKeepApart',
  undo: 'brain:companyUndo'
} as const

const id = z.string().min(1).max(120)
export const CompanyPairPayloadSchema = z.object({ fromId: id, intoId: id }).strict()
export const CompanyUndoPayloadSchema = z.object({ seq: z.number().int().nonnegative() }).strict()

export type CompanyActionResult = { ok: boolean; error?: string; seq?: number }

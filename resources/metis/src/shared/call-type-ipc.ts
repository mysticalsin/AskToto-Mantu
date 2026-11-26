import { z } from 'zod'
import { canonicalCallTypeLabel, type CallTypeListItem, type CallTypeListResult } from './call-type-catalog'

/** Call-type channels, kept out of ipc.ts (over its size cap). Main-window gated; the Intelligence window reads the
 *  list and sets a type through its own reader-gated channels (src/preload/intelligence.ts). */
export const CALL_TYPE_IPC = {
  list: 'callType:list',
  set: 'callType:set',
  /** Mantu Intelligence window (reader-gated). */
  intelligenceList: 'brain:callTypes',
  intelligenceSet: 'brain:setCallType',
  intelligenceRecruiting: 'brain:recruiting'
} as const

/** `file` is a meeting basename (re-checked in main); `callType` is `sales` or `sales/negotiation`, nothing else. */
export const SetCallTypePayloadSchema = z
  .object({
    file: z.string().min(1).max(255),
    callType: z
      .string()
      .min(1)
      .max(64)
      .refine((v) => canonicalCallTypeLabel(v) !== null, 'Unknown call type.')
  })
  .strict()
export type SetCallTypePayload = z.infer<typeof SetCallTypePayloadSchema>

/** `deferred`: the label is saved and the old data is gone, but re-extraction waits for an AI provider. */
export type SetCallTypeResult = { ok: true; changed: boolean; deferred?: boolean } | { ok: false; error: string }

export type { CallTypeListItem, CallTypeListResult }

import { z } from 'zod'

/**
 * Brain governance channels (enterprise plan S4), kept out of ipc.ts (over its size cap).
 *  - `forgetPerson`: erase one person (data-subject request). Main window only, destructive.
 *  - `secondPassStatus` / `secondPassStart`: the "Analyse past calls" action in Coaching (Intelligence window).
 *  - `status`: what the organisation's policy currently allows, so the views can say why something is off.
 * Every payload is validated in main; the renderer never sends a path, and receives counts and closed codes only.
 */
export const BRAIN_GOVERNANCE_IPC = {
  forgetPerson: 'brain:forgetPerson',
  secondPassStatus: 'brain:secondPassStatus',
  secondPassStart: 'brain:secondPassStart',
  status: 'brain:governanceStatus'
} as const

/** `id` is the person's entity id (slug) as the record page shows it; main resolves aliases. */
export const ForgetPersonPayloadSchema = z.object({ id: z.string().trim().min(1).max(200) }).strict()
export type ForgetPersonPayload = z.infer<typeof ForgetPersonPayloadSchema>

export type ForgetPersonViewResult =
  | { ok: true; found: false }
  | {
      ok: true
      found: true
      complete: boolean
      idHash: string
      counts: {
        extractions: number
        items: number
        entities: number
        journal: number
        marks: number
        copies: number
        graph: number
        wiki_pages: number
        /** Saved copies that could not be read and may still name the person. */
        unverifiable?: number
      }
    }
  | { ok: false; error: string }

export interface SecondPassStatusView {
  running: boolean
  total: number
  done: number
  failed: number
  stoppedBecause: 'policy-off' | 'no-provider' | 'cancelled' | null
  /** Calls still waiting for the opportunity analysis. */
  pending: number
  /** Calls that already have it. */
  analysed: number
  /** The organisation (and the person) allow the opportunity analysis right now. */
  allowed: boolean
}

export type SecondPassStartView =
  | { started: true; total: number }
  | { started: false; reason: 'running' | 'policy-off' | 'no-provider' | 'nothing-to-do' | 'signed-out' }

export interface GovernanceStatusView {
  /** This seat is managed by an organisation (it holds an Operator credential). */
  managed: boolean
  /** A signed policy is in force. False while a managed seat has none yet: the safest rules apply. */
  verified: boolean
  enabled: boolean
  opportunityPass: boolean
  coaching: boolean
  employment: 'recruiting' | 'exclude'
}

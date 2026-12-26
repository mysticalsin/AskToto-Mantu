/** One line fed to the QA harness. Epoch milliseconds in `t`, like every real transcript line. */
export interface QaLine {
  speaker: 'you' | 'them'
  text: string
  t: number
}

export type ShareSignal = 'sharing' | 'none' | 'unknown'

/**
 * The brain fixtures the harness can write. Acme is one account, two people and one meeting.
 * Northwind Example is the end-to-end account: two meetings, one open deal, two people, one win.
 */
export const QA_BRAIN_FIXTURES = ['acme-account', 'acme-account-confidential', 'northwind-example'] as const
export type QaBrainFixture = (typeof QA_BRAIN_FIXTURES)[number]

/** Channels the QA harness owns. Main registers them only in an unpackaged run started with the harness flag. */
export const QA_CHANNELS = {
  enabled: 'live-coach-qa:enabled',
  feed: 'live-coach-qa:feed',
  share: 'live-coach-qa:share',
  state: 'live-coach-qa:state',
  seedBrain: 'live-coach-qa:seed-brain'
} as const

/** The launch argument main gives the main window only in an unpackaged run with the harness flag. */
export const COACH_QA_ARG = '--metis-coach-qa'

/** Tags the renderer message that carries a harness meeting event from the preload bridge to the coach hook. */
export const QA_EVENT_SOURCE = 'metis-live-coach-qa'

export type QaEvent =
  | { source: typeof QA_EVENT_SOURCE; type: 'start' }
  | { source: typeof QA_EVENT_SOURCE; type: 'stop' }
  | { source: typeof QA_EVENT_SOURCE; type: 'lines'; lines: readonly QaLine[] }

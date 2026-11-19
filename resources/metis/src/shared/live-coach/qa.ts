/** One line fed to the QA harness. Epoch milliseconds in `t`, like every real transcript line. */
export interface QaLine {
  speaker: 'you' | 'them'
  text: string
  t: number
}

export type ShareSignal = 'sharing' | 'none' | 'unknown'

/** Channels the QA harness owns. Main registers them only in an unpackaged run started with the harness flag. */
export const QA_CHANNELS = {
  enabled: 'live-coach-qa:enabled',
  feed: 'live-coach-qa:feed',
  seed: 'live-coach-qa:seed',
  share: 'live-coach-qa:share',
  state: 'live-coach-qa:state'
} as const

/** Tags the renderer message that carries a harness meeting event from the preload bridge to the coach hook. */
export const QA_EVENT_SOURCE = 'metis-live-coach-qa'

export type QaEvent =
  | { source: typeof QA_EVENT_SOURCE; type: 'start' }
  | { source: typeof QA_EVENT_SOURCE; type: 'stop' }
  | { source: typeof QA_EVENT_SOURCE; type: 'lines'; lines: readonly QaLine[] }

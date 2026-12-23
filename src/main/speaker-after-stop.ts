/**
 * On the lowest tier (2 cores or 4 GB) a voice model beside speech recognition is too much: the others' audio is
 * only kept while the meeting listens, and the pass after Stop puts the names on the saved transcript.
 */
import { cpus, totalmem } from 'node:os'
import { isUltraLowSpec, marketedRamGB } from '@shared/device-budget'

/**
 * Remote speech kept for that pass: no live label covers what falls outside it. 38 MB of Int16 in memory, and short
 * enough that the pass with its gaps stays under the diarizer's 30 minute limit.
 */
export const AFTER_STOP_SPOOL_MINUTES = 20

let detected: boolean | undefined
let forced: boolean | undefined

export function voiceNamesAfterStop(): boolean {
  if (forced !== undefined) return forced
  detected ??= isUltraLowSpec(cpus().length, marketedRamGB(totalmem()))
  return detected
}

export function setVoiceNamesAfterStopForTests(value: boolean | undefined): void {
  forced = value
}

import {
  SPEAKER_SEPARATION_UNAVAILABLE,
  SPEAKER_SEPARATION_WARMING,
  systemSpeakerFeed
} from '@shared/speaker-names'
import { rememberVoice } from './speaker-voice-memory'

export interface SettledSpeakerLabel {
  name?: string
  displayName?: string
  echo?: boolean
}

export interface WarmingFollowUp {
  name: string | undefined
  committedAt: number | null
  partial?: boolean
  speaker?: string
  echo?: boolean
  epoch: number
  currentEpoch: () => number
  /** The label promise already started for this window. Applying it must not embed again. */
  pending: Promise<SettledSpeakerLabel | null | undefined>
  attach: (name: string) => void
  drop: () => void
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** Apply the in-flight label for a warming line. A new embed is not started here. */
export function followWarmingSpeaker(input: WarmingFollowUp): void {
  if (input.echo || input.committedAt === null || input.partial || input.speaker !== 'them') return
  if (input.name !== SPEAKER_SEPARATION_WARMING) return
  if (input.currentEpoch() !== input.epoch) return
  const epoch = input.epoch
  void input.pending
    .then((res) => {
      if (input.currentEpoch() !== epoch) return
      if (res == null) {
        input.attach(SPEAKER_SEPARATION_UNAVAILABLE)
        return
      }
      if (res.echo) {
        input.drop()
        return
      }
      const cluster = textOf(res.name)
      const roster = textOf(res.displayName)
      if (!cluster && !roster) {
        // A whitespace-only field is the blank-name case and stays. Absent or empty is the auth miss.
        const spacesOnly = (value: unknown): boolean =>
          typeof value === 'string' && value.length > 0 && value.trim() === ''
        if (!spacesOnly(res.name) && !spacesOnly(res.displayName)) input.attach(SPEAKER_SEPARATION_UNAVAILABLE)
        return
      }
      if (cluster === SPEAKER_SEPARATION_WARMING && roster === '') return
      const visible = systemSpeakerFeed(res, false).name
      if (cluster) rememberVoice(cluster, visible)
      input.attach(visible)
    })
    .catch(() => {
      if (input.currentEpoch() !== epoch) return
      input.attach(SPEAKER_SEPARATION_UNAVAILABLE)
    })
}

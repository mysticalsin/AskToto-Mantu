/**
 * The Speaker Intelligence feed between the speech handlers in `index.ts` and the speaker identifier: the privacy
 * policy applied on every settings read and write, and the keyed label lookups for the loopback and the microphone.
 * `index.ts` hands over the few things only it owns once, at start, so it does not grow with each piece.
 */
import type { PublicSettings } from '@shared/ipc'
import { setSettings } from '../store'
import type { SpeakerId, SpeakerLabel } from '../speaker-id-types'
import { ownerChangeRelabel } from '../speaker-mic-owner'

export interface SpeakerFeedDeps {
  getSettings(): { speakerId: { enabled: boolean } }
  setSettings: typeof setSettings
  publicSettings: () => PublicSettings
  /** The speaker identifier, built on first use. */
  speakerId(): SpeakerId
  /** The speaker identifier only if it already exists. */
  existingSpeakerId(): SpeakerId | null
  /** Forget every live and import session receipt: the feature is off. */
  clearSpeakerOwners(): void
  /** Remove the kept meeting voice data. */
  sweepMeetingPrints(): void
  /** The label the owner's own lines carry: the typed profile name, else "You". */
  ownerLabel(): string
  warn(message: string, error: unknown): void
}

let feed!: SpeakerFeedDeps

export function configureSpeakerFeed(deps: SpeakerFeedDeps): void {
  feed = deps
}

/** Apply the Speaker Intelligence privacy policy without constructing the lazy identifier. Turning the
 *  feature off invalidates every token/continuation and drops transient buffers without persisting them.
 *  The active recording identity remains solely so its later keyed Stop can release capture resources. */
export function applySpeakerIdPolicy(enabled: boolean): boolean {
  if (!enabled) {
    feed.clearSpeakerOwners()
    feed.existingSpeakerId()?.discardSession()
  }
  feed.sweepMeetingPrints() // kept meeting voice data goes the moment identification or saving is off
  return enabled
}

export function speakerIdProcessingEnabled(): boolean {
  return applySpeakerIdPolicy(feed.getSettings().speakerId.enabled)
}

/** Settings wrappers keep both renderer writes and managed-config reads on the same revocation path. */
export function setSettingsWithSpeakerPolicy(patch: Parameters<typeof setSettings>[0]): ReturnType<typeof setSettings> {
  const settings = feed.setSettings(patch)
  applySpeakerIdPolicy(settings.speakerId.enabled)
  return settings
}

export function publicSettingsWithSpeakerPolicy(): PublicSettings {
  const settings = feed.publicSettings()
  applySpeakerIdPolicy(settings.speakerId.enabled)
  return settings
}

/** Keyed Speaker Intelligence label lookup. A null/unadmitted key returns before settings/profile/native
 *  work, and every failure degrades to no name so transcription remains authoritative. */
export async function labelThemAudio(
  samples: Float32Array,
  key: string | null,
  owner: 'live' | 'import'
): Promise<SpeakerLabel | null> {
  if (!key || !speakerIdProcessingEnabled()) return null
  try {
    const label = await feed.speakerId().labelSessionWindow(key, samples, owner)
    return speakerIdProcessingEnabled() ? label : null
  } catch (error) {
    feed.warn('labeling failed', error)
    return null
  }
}

/** Keyed microphone window lookup; capture callers pass only an admitted live key. Null for the owner's own voice
 *  and for bleed from the loopback. */
export async function labelMicAudio(samples: Float32Array, key: string | null): Promise<SpeakerLabel | null> {
  if (!key || !speakerIdProcessingEnabled()) return null
  try {
    const label = await feed.speakerId().labelSessionMicWindow(key, samples, 'live')
    if (!label || !speakerIdProcessingEnabled()) return null
    if (!label.ownerChange) return label
    return {
      ...label,
      relabel: { ...label.relabel, ...ownerChangeRelabel(label.ownerChange, feed.ownerLabel()) }
    }
  } catch (error) {
    feed.warn('operator observation failed', error)
    return null
  }
}

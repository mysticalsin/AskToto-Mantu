/** What Settings, Speech & dictation shows for each speech model, and what a person can ask for. */
import type { SpeechModelProblem } from './speech-model-choice'
import type { SpeechModelId, SpeechModelRow } from './speech-model-table'

export const SPEECH_MODELS_CHANNEL = 'speech-models'

export type SpeechModelAction = 'download' | 'cancel' | 'remove' | 'use'

export type SpeechModelCardState =
  | 'not-downloaded'
  | 'downloading'
  | 'failed'
  | 'ready'
  | 'in-use'
  /** The chosen model, on this computer, that meetings do not run now: cloud speech, or a pinned language. */
  | 'selected'
  /** Ships inside the installer: nothing to download or remove. */
  | 'included'
  /** The organization chose another engine. */
  | 'blocked'

export interface SpeechModelCard {
  readonly id: SpeechModelId
  readonly label: string
  readonly downloadBytes: number
  readonly languages: SpeechModelRow['languages']
  readonly state: SpeechModelCardState
  readonly progress: number
  /** The one Métis would choose for this computer. */
  readonly picked: boolean
  readonly problem?: SpeechModelProblem
  /** This model is the chosen one and cannot run here: Whisper does its meetings. */
  readonly whisperStandsIn?: boolean
  readonly error?: string
  /** A newer build of an installed model can be downloaded. */
  readonly update?: boolean
}

export interface SpeechModelsReply {
  readonly cards: readonly SpeechModelCard[]
  /** `meeting` changes with each meeting, so the notice shows once in each. */
  readonly pace: { readonly meeting: number; readonly behind: boolean }
}

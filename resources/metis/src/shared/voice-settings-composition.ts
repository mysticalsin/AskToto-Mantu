/**
 * (Also composes the brain retention setting, S4, so ipc.ts does not grow.)
 * The voice, quiet-mode (G68), screen-observation, proactive-controls (G77) and Home window (G51) feature settings share one schema/default spread in ipc.ts. Their individual feature modules remain
 * registered separately so ownership and migrations stay specific to each feature.
 */
import { DEFAULT_VOICE_ACTIONS_SETTINGS, VOICE_ACTIONS_FEATURE } from './voice-actions-settings'
import { DEFAULT_SPOKEN_REPLIES_SETTINGS, SPOKEN_REPLIES_FEATURE } from './spoken-replies-settings'
import { QUIET_MODE_FEATURE, QUIET_SETTINGS_DEFAULTS } from './quiet-mode-settings'
import { SCREEN_OBSERVATION_FEATURE, SCREEN_OBSERVATION_SETTINGS_DEFAULTS } from './screen-observation-settings'
import { DEFAULT_SUGGESTIONS_SETTINGS, SUGGESTIONS_FEATURE } from './suggestions-settings'
import { LIVE_TRANSLATION_FEATURE, LIVE_TRANSLATION_SETTINGS_DEFAULTS } from './live-translation-settings'
import { PROACTIVE_CONTROLS_FEATURE, PROACTIVE_SETTINGS_DEFAULTS } from './proactive-settings'
import { HOME_WINDOW_FEATURE, HOME_WINDOW_SETTINGS_DEFAULTS } from './home-window-settings'
import { MEETING_PARTICIPANT_FEATURE, MEETING_PARTICIPANT_SETTINGS_DEFAULTS } from './meeting-participant-settings'
import { BRAIN_RETENTION_FEATURE, BRAIN_RETENTION_SETTINGS_DEFAULTS } from './brain-retention-settings'
import { LIVE_COACH_FEATURE, LIVE_COACH_SETTINGS_DEFAULTS } from './live-coach-settings'
import { MEETING_AUDIO_FEATURE, MEETING_AUDIO_SETTINGS_DEFAULTS } from './meeting-audio-settings'

export const VOICE_SETTINGS_SHAPE = {
  ...SUGGESTIONS_FEATURE.shape,
  ...LIVE_TRANSLATION_FEATURE.shape,
  ...VOICE_ACTIONS_FEATURE.shape,
  ...SPOKEN_REPLIES_FEATURE.shape,
  ...QUIET_MODE_FEATURE.shape,
  ...SCREEN_OBSERVATION_FEATURE.shape,
  ...PROACTIVE_CONTROLS_FEATURE.shape,
  ...HOME_WINDOW_FEATURE.shape,
  ...MEETING_PARTICIPANT_FEATURE.shape,
  ...BRAIN_RETENTION_FEATURE.shape,
  ...LIVE_COACH_FEATURE.shape,
  ...MEETING_AUDIO_FEATURE.shape
}

export const DEFAULT_VOICE_SETTINGS = {
  ...DEFAULT_SUGGESTIONS_SETTINGS,
  ...LIVE_TRANSLATION_SETTINGS_DEFAULTS,
  voiceActions: DEFAULT_VOICE_ACTIONS_SETTINGS,
  spokenReplies: DEFAULT_SPOKEN_REPLIES_SETTINGS,
  ...QUIET_SETTINGS_DEFAULTS,
  ...SCREEN_OBSERVATION_SETTINGS_DEFAULTS,
  ...PROACTIVE_SETTINGS_DEFAULTS,
  ...HOME_WINDOW_SETTINGS_DEFAULTS,
  ...MEETING_PARTICIPANT_SETTINGS_DEFAULTS,
  ...BRAIN_RETENTION_SETTINGS_DEFAULTS,
  ...LIVE_COACH_SETTINGS_DEFAULTS,
  ...MEETING_AUDIO_SETTINGS_DEFAULTS
}

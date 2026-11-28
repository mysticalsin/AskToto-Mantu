/**
 * Settings search keywords for the Speech tab. Each Section title under the tab must appear here verbatim (the
 * INVARIANT above TABS in SettingsRoot.tsx), so a search for it is a real proof. Kept in its own module so the
 * Voice actions section adds its words without growing SettingsRoot.
 */
export const AUDIO_TAB_KEYWORDS: string[] = [
  'audio',
  'speech',
  'microphone',
  'listen to',
  'in meetings',
  'quiet mode',
  'spell known names correctly',
  'start-of-recording chime',
  'sound cues',
  'interface sounds',
  'show live transcript',
  'show full transcript in review',
  'instant suggestions',
  'preload screen context',
  'vocabulary corrections',
  'transcription',
  'asr',
  'parakeet',
  'whisper',
  'apple speech',
  'speaker identification',
  'transcript source',
  'nova',
  'on-device speech model',
  'transcription engine',
  'my words',
  'cf ai gateway',
  'cloudflare account id',
  // Voice actions (V06)
  'voice actions',
  'hold to talk',
  'talk shortcut',
  'push to talk',
  'double press',
  'dictation',
  'dictate',
  'voice typing',
  // Proactive controls (G77)
  'when to answer',
  'automatic cards',
  'only when i ask',
  'interruption',
  'auto-answer',
  'questions'
]

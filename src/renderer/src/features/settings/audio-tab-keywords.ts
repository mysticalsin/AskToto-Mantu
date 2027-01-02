/**
 * Settings search keywords for the cards AudioTab renders. Each Section title must appear verbatim in the keywords
 * of the tab that shows it (the INVARIANT above TABS in settings-tabs.ts), so a search for it is a real proof.
 * AudioTab renders in three places since the settings focus (specs/006-settings-focus): what is recorded under
 * Meetings, the speech engine and dictation under Speech & dictation, and sounds under Appearance.
 */

/** Meetings: "When Métis speaks up", "Listen to" and "In meetings". */
export const AUDIO_CAPTURE_KEYWORDS: string[] = [
  'listen to',
  'audio source',
  'microphone',
  'mic',
  'in meetings',
  'quiet mode',
  'auto-answer',
  'auto-answer cooldown',
  'show live transcript',
  'show full transcript in review',
  'start-of-recording chime',
  'instant suggestions',
  'preload screen context',
  'preload screen context (on-device)',
  'screen reading',
  // Proactive controls (G77)
  'when métis speaks up',
  'when metis speaks up',
  'automatic cards',
  'only when i ask',
  'interruption',
  'questions'
]

/** Speech & dictation: the speech engine, dictation, voice actions and vocabulary. */
export const AUDIO_ENGINE_KEYWORDS: string[] = [
  'audio',
  'speech',
  'speech engine',
  'vocabulary corrections',
  'transcription',
  'asr',
  'parakeet',
  'whisper',
  'cohere',
  'cohere transcribe',
  'cohere transcribe 2 nano',
  'transcribe 2',
  'tinyasr',
  'tiny asr',
  'telegram',
  'apple speech',
  'voxtral',
  'speech & audio models',
  'speaker identification',
  'transcript source',
  'nova',
  'cf ai gateway',
  'cloudflare account id',
  // Voice actions (V06)
  'voice actions',
  'speech to text',
  'speak to text',
  'hold to talk',
  'talk shortcut',
  'push to talk',
  'double press',
  'dictation',
  'speak to text (dictation)',
  'dictate',
  'voice typing',
  'test dictation'
]

/** Appearance: "Sounds & effects". */
export const AUDIO_EFFECTS_KEYWORDS: string[] = [
  'sounds & effects',
  'sounds',
  'sound cues',
  'interface sounds',
  'rainbow ring',
  'rainbow ring on quick actions'
]

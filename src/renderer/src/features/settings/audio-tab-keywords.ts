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
  'vocabulary corrections',
  'transcription',
  'asr',
  'parakeet',
  'whisper',
  'cohere',
  'cohere transcribe',
  'cohere transcribe 2 nano',
  'transcribe 2',
  'apple speech',
  'voxtral',
  'superwhisper',
  's1-mini',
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
  'dictate',
  'voice typing',
  'test dictation',
  // Proactive controls (G77)
  'when métis speaks up',
  'when metis speaks up',
  'automatic cards',
  'only when i ask',
  'interruption',
  'auto-answer',
  'questions'
]

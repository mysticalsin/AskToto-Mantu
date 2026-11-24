/**
 * Métis MVP scope (owner decision, 2026-11-24): Métis ships as recording, live transcription, live suggestions
 * (screen context included) and the meeting summary. Settings for features outside that scope stay in the code and
 * keep their saved values; Settings only stops showing them while this is false. Flip it to bring them all back.
 *
 * Hidden today: the Brain tab content (intelligence dashboard, time saved, routines, knowledge graph, consolidation,
 * published wiki, Polo Pre-Sales, Plane, ClickUp, Microsoft 365, custom and Operator MCP servers), voice actions,
 * spoken replies, Desk Tap Control, sound cues, interface sounds, the rainbow ring, the task browser, conversation
 * memory, the member pass and About you.
 */
export const SHOW_BEYOND_MVP: boolean = false

/** Search words that only point at hidden settings, so a search never lands on a section that shows nothing. */
const BEYOND_MVP_KEYWORDS = new Set([
  // Voice actions
  'voice actions',
  'hold to talk',
  'talk shortcut',
  'push to talk',
  'hey métis',
  'hey metis',
  'wake word',
  'double press',
  'dictation',
  // Spoken replies
  'spoken replies',
  'read answers aloud',
  'text to speech',
  'tts',
  'speak',
  'voice',
  'speed',
  'preview voice',
  // Privacy: conversation memory
  'conversation memory',
  'follow-up',
  'memory',
  // Identity
  'identity',
  'member pass',
  'member number',
  'serial',
  'install date',
  'about you',
  'tap control'
])

/** A tab's search words with the hidden settings' words left out (all of them while SHOW_BEYOND_MVP is on). */
export function mvpKeywords(keywords: readonly string[]): string[] {
  return SHOW_BEYOND_MVP ? [...keywords] : keywords.filter((k) => !BEYOND_MVP_KEYWORDS.has(k))
}

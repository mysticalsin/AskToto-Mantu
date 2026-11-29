/**
 * dictation-library-model.ts: the words and small decisions of "My words", the dictation History and the per-app paste
 * list in Settings > Speech > Dictation, kept out of the components so one pure test can read them together. Every
 * sentence says what is wrong and what to do about it, and none uses a dash. Nothing here reads speech or a field.
 */
import { DICTATION_WORD_MAX_CHARS, type DictationHistoryList } from '@shared/dictation-library'
import { normalizePasteApps } from '@shared/dictation-app-rules'

/** The word list is still editable. Without a microphone it must not say Métis is listening. */
export function myWordsDesc(noMic: boolean): string {
  if (noMic) return 'Names and terms you want spelled your way. They wait until a microphone is connected.'
  return 'Names and terms you want spelled your way. Métis uses them when it listens and when it types.'
}

/** The empty list. Without a microphone it does not claim Métis has been misspelling words. */
export function myWordsEmpty(noMic: boolean): string {
  if (noMic) return 'No words yet. Add names or terms for when a microphone is connected.'
  return 'No words yet. Add names, products or terms that Métis often gets wrong.'
}

export const LIBRARY_COPY = {
  wordsTitle: 'My words',
  wordsDesc: myWordsDesc(false),
  wordPlaceholder: 'Add a word or name',
  wordAdd: 'Add',
  wordRemove: 'Remove',
  wordsClear: 'Remove all',
  wordsEmpty: myWordsEmpty(false),
  wordsUnavailable: 'My words is not available right now. Sign in and try again.',
  wordEmpty: 'Type a word or name first.',
  wordTooLong: `Keep it under ${DICTATION_WORD_MAX_CHARS} characters.`,
  wordInvalid: 'Use one line of plain text.',
  wordFailed: 'Could not add that word. Try again.',
  historyTitle: 'History',
  historyDesc: 'The last 50 things Métis typed for you, kept on this computer and encrypted.',
  historyOff: 'Turn on "Remember what I dictate on this computer" to keep a history. Nothing is kept now.',
  historyOffKept: 'Remembering is off, so nothing new is added. What was kept earlier is below until you delete it.',
  historyEmpty: 'Nothing here yet. What you dictate will appear after Métis types it.',
  historyUnavailable: 'History is not available right now. Sign in and try again.',
  historyDelete: 'Delete',
  historyClear: 'Delete all',
  historyCopy: 'Copy',
  pasteTitle: 'Paste instead of typing in these apps',
  pasteDesc:
    'For apps where typing is slow, such as terminals. Métis pastes the words and puts your clipboard back. Separate apps with commas. Leave empty to type everywhere.',
  pastePlaceholder: 'For example: Terminal, com.microsoft.Word',
  pasteNeverNote: 'Not used while "Keep my words, do not paste" is chosen above.'
} as const

export type WordInput = { ok: true; preferred: string } | { ok: false; message: string }

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/

/** What the person typed into the add box, checked the way main will check it. */
export function validateWordInput(raw: string): WordInput {
  if (CONTROL.test(raw)) return { ok: false, message: LIBRARY_COPY.wordInvalid }
  const value = raw.trim().replace(/ +/g, ' ')
  if (value.length === 0) return { ok: false, message: LIBRARY_COPY.wordEmpty }
  if (value.length > DICTATION_WORD_MAX_CHARS) return { ok: false, message: LIBRARY_COPY.wordTooLong }
  return { ok: true, preferred: value }
}

/**
 * The sentence under History. With no microphone and an empty list, it does not say Métis typed
 * anything or that those lines are kept.
 */
export function historyLead(input: {
  noMic?: boolean
  status: DictationHistoryList['status']
  count: number
}): string {
  if (input.status !== 'unavailable' && input.noMic && input.count === 0) return 'Nothing is kept now.'
  return LIBRARY_COPY.historyDesc
}

/** The one line shown above the history, or null when there are entries to show. */
export function historyNotice(input: {
  remember: boolean
  status: DictationHistoryList['status']
  count: number
  noMic?: boolean
}): string | null {
  if (input.status === 'unavailable') return LIBRARY_COPY.historyUnavailable
  if (input.count > 0) return input.remember ? null : LIBRARY_COPY.historyOffKept
  if (input.noMic) return 'Nothing is kept now.'
  return input.remember ? LIBRARY_COPY.historyEmpty : LIBRARY_COPY.historyOff
}

/** A short, human time for a history row. */
export function historyWhen(atMs: number, nowMs: number, locale = 'en-US', timeZone?: string): string {
  const diff = Math.max(0, nowMs - atMs)
  if (diff < 60_000) return 'Just now'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min ago`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} h ago`
  return new Date(atMs).toLocaleDateString(locale, {
    month: 'short',
    day: 'numeric',
    ...(timeZone ? { timeZone } : {})
  })
}

/** The paste list from the text box: commas or lines, cleaned the way main cleans it. */
export function pasteAppsFromText(text: string): string[] {
  return normalizePasteApps(text.split(/[,\n]/))
}

export function pasteAppsToText(apps: readonly string[]): string {
  return apps.join(', ')
}

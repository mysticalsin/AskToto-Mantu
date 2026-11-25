/**
 * The dictation library contract shared by main, the preload bridge and the renderer: "My words" (the personal
 * dictionary, now with a way to add a word) and the dictation History (what was typed, last 50, opt-in).
 *
 * Both stay encrypted at rest in main, next to the dictation memory. Channels live here, in a module of their own, so this
 * feature adds no lines to the ratcheted ipc.ts and does not widen the memory channels in dictation-memory.ts. Every
 * channel is renderer to main and sits behind the main-window top-frame sender gate and a signed-in check.
 *
 * What a renderer can do: add a word the person typed, list the history, delete one entry or all of them. What it cannot
 * do: write a history entry (only main records one, after a verified insertion, and only while the person has asked for
 * dictated text to be remembered), or read anything it was not offered here.
 */
import { z } from 'zod'
import { DictationMemoryIdSchema } from './dictation-memory'

export const DICTATION_LIBRARY_IPC = {
  /** Add a word (and optionally how it is misheard) to My words. */
  dictionaryAdd: 'dictationLibrary:dictionaryAdd',
  historyList: 'dictationLibrary:historyList',
  historyRemove: 'dictationLibrary:historyRemove',
  historyClear: 'dictationLibrary:historyClear'
} as const

/** The history keeps this many entries; the oldest goes first. */
export const DICTATION_HISTORY_MAX = 50
/** The longest single entry (the dictation guard itself caps a draft at 32 KiB). */
export const DICTATION_HISTORY_TEXT_MAX_CHARS = 32_768
/** A word or phrase in My words, and the form it is misheard as. */
export const DICTATION_WORD_MAX_CHARS = 64

export const DictionaryAddSchema = z
  .object({
    preferred: z.string().min(1).max(DICTATION_WORD_MAX_CHARS),
    heard: z.string().min(1).max(DICTATION_WORD_MAX_CHARS).optional()
  })
  .strict()
export type DictionaryAdd = z.infer<typeof DictionaryAddSchema>

export const DictationHistoryEntrySchema = z
  .object({
    id: DictationMemoryIdSchema,
    text: z.string().min(1).max(DICTATION_HISTORY_TEXT_MAX_CHARS),
    atMs: z.number().int().nonnegative()
  })
  .strict()
export type DictationHistoryEntry = z.infer<typeof DictationHistoryEntrySchema>

export const DictationHistoryListSchema = z
  .object({
    status: z.enum(['ok', 'unavailable']),
    entries: z.array(DictationHistoryEntrySchema).max(DICTATION_HISTORY_MAX)
  })
  .strict()
export type DictationHistoryList = z.infer<typeof DictationHistoryListSchema>

export const HistoryRemoveSchema = z.object({ id: DictationMemoryIdSchema }).strict()
export type HistoryRemove = z.infer<typeof HistoryRemoveSchema>

import { useCallback, useEffect, useState } from 'react'
import type { DictationHistoryList } from '@shared/dictation-library'
import type { DictationMemoryAck, DictionaryList } from '@shared/dictation-memory'
import { totoMembers } from '../../components/voice/use-bridge-state'
import { ctl } from '../../ui/ctl'
import {
  LIBRARY_COPY,
  myWordsDesc,
  myWordsEmpty,
  historyLead,
  historyNotice,
  historyWhen,
  pasteAppsFromText,
  pasteAppsToText,
  validateWordInput
} from './dictation-library-model'

const HINT = 'text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]'
const SMALL_BUTTON =
  'no-drag cl-focus rounded-md border border-[var(--cl-border)] px-2 py-1 text-xs font-medium text-[color:var(--cl-foreground)] disabled:cursor-not-allowed disabled:opacity-50'

interface LibraryBridge {
  addWord(preferred: string, heard?: string): Promise<DictationMemoryAck>
  listHistory(): Promise<DictationHistoryList>
  removeHistoryEntry(id: string): Promise<DictationMemoryAck>
  clearHistory(): Promise<DictationMemoryAck>
}
interface MemoryBridge {
  listDictionary(): Promise<DictionaryList>
  removeDictionaryEntry(id: string): Promise<DictationMemoryAck>
  clearDictionary(): Promise<DictationMemoryAck>
}

const libraryBridge = (): LibraryBridge | null => {
  const bridge = totoMembers().dictationLibrary as LibraryBridge | undefined
  return bridge && typeof bridge.listHistory === 'function' ? bridge : null
}
const memoryBridge = (): MemoryBridge | null => {
  const bridge = totoMembers().dictationMemory as MemoryBridge | undefined
  return bridge && typeof bridge.listDictionary === 'function' ? bridge : null
}

const EMPTY_WORDS: DictionaryList = { status: 'unavailable', entries: [] }
const EMPTY_HISTORY: DictationHistoryList = { status: 'unavailable', entries: [] }

/** "My words": add, list and remove the terms Métis should spell your way. */
export function MyWords({ disabled, noMic = false }: { disabled: boolean; noMic?: boolean }): JSX.Element {
  const [words, setWords] = useState<DictionaryList>(EMPTY_WORDS)
  const [text, setText] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const reload = useCallback(() => {
    const bridge = memoryBridge()
    if (!bridge) return
    void bridge
      .listDictionary()
      .then(setWords)
      .catch(() => setWords(EMPTY_WORDS))
  }, [])
  useEffect(reload, [reload])

  const add = (): void => {
    const checked = validateWordInput(text)
    if (!checked.ok) return setProblem(checked.message)
    setProblem(null)
    void libraryBridge()
      ?.addWord(checked.preferred)
      .then((ack) => {
        if (ack.ok) setText('')
        else setProblem(LIBRARY_COPY.wordFailed)
        reload()
      })
      .catch(() => setProblem(LIBRARY_COPY.wordFailed))
  }
  const remove = (id: string): void => void memoryBridge()?.removeDictionaryEntry(id).then(reload).catch(reload)
  const clear = (): void => void memoryBridge()?.clearDictionary().then(reload).catch(reload)

  return (
    <div className="flex flex-col gap-1.5 px-1 py-1" data-dictation-words>
      <label htmlFor="dictation-word" className="text-[13px] text-[color:var(--cl-foreground)]">
        {LIBRARY_COPY.wordsTitle}
      </label>
      <span className={HINT}>{myWordsDesc(noMic)}</span>
      <div className="flex items-center gap-2">
        <input
          id="dictation-word"
          type="text"
          value={text}
          disabled={disabled}
          maxLength={80}
          placeholder={LIBRARY_COPY.wordPlaceholder}
          onChange={(e) => {
            setText(e.target.value)
            setProblem(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') add()
          }}
          aria-describedby="dictation-word-problem"
          className={'min-w-0 flex-1 ' + ctl}
        />
        <button type="button" disabled={disabled} onClick={add} className={SMALL_BUTTON}>
          {LIBRARY_COPY.wordAdd}
        </button>
      </div>
      <span id="dictation-word-problem" role="status" className={`min-h-[14px] ${HINT}`}>
        {problem}
      </span>
      {words.status === 'unavailable' && <span className={HINT}>{LIBRARY_COPY.wordsUnavailable}</span>}
      {words.status === 'ok' && words.entries.length === 0 && <span className={HINT}>{myWordsEmpty(noMic)}</span>}
      {words.entries.length > 0 && (
        <ul className="flex flex-col gap-1" aria-label={LIBRARY_COPY.wordsTitle}>
          {words.entries.map((entry) => (
            <li key={entry.id} className="flex items-center justify-between gap-2 text-[13px]">
              <span className="min-w-0 truncate">
                {entry.preferred}
                {entry.heard !== entry.preferred.toLowerCase() && (
                  <span className={HINT}>{` (heard as ${entry.heard})`}</span>
                )}
              </span>
              <button type="button" disabled={disabled} onClick={() => remove(entry.id)} className={SMALL_BUTTON}>
                {LIBRARY_COPY.wordRemove}
              </button>
            </li>
          ))}
        </ul>
      )}
      {words.entries.length > 1 && (
        <div>
          <button type="button" disabled={disabled} onClick={clear} className={SMALL_BUTTON}>
            {LIBRARY_COPY.wordsClear}
          </button>
        </div>
      )}
    </div>
  )
}

/** The dictation History: what Métis typed, last 50, only while remembering is on. Delete one or all. */
export function DictationHistory({
  remember,
  refreshKey,
  disabled,
  noMic = false
}: {
  remember: boolean
  /** Changes when a dictation finishes, so a new entry appears without reopening Settings. */
  refreshKey: string
  disabled: boolean
  noMic?: boolean
}): JSX.Element {
  const [history, setHistory] = useState<DictationHistoryList>(EMPTY_HISTORY)
  const reload = useCallback(() => {
    const bridge = libraryBridge()
    if (!bridge) return
    void bridge
      .listHistory()
      .then(setHistory)
      .catch(() => setHistory(EMPTY_HISTORY))
  }, [])
  useEffect(reload, [reload, remember, refreshKey])

  const lead = historyLead({ noMic, status: history.status, count: history.entries.length })
  const notice = historyNotice({ remember, status: history.status, count: history.entries.length, noMic })
  const now = Date.now()
  const copy = (text: string): void => void navigator.clipboard?.writeText(text).catch(() => undefined)

  return (
    <div className="flex flex-col gap-1.5 px-1 py-1" data-dictation-history>
      <div className="text-[13px] text-[color:var(--cl-foreground)]">{LIBRARY_COPY.historyTitle}</div>
      <span className={HINT}>{lead}</span>
      {notice && notice !== lead ? <span className={HINT}>{notice}</span> : null}
      {history.entries.length > 0 && (
        <ul className="flex max-h-64 flex-col gap-1.5 overflow-y-auto" aria-label={LIBRARY_COPY.historyTitle}>
          {history.entries.map((entry) => (
            <li
              key={entry.id}
              className="flex items-start justify-between gap-2 rounded-md border border-[var(--cl-border)] px-2 py-1.5"
            >
              <div className="min-w-0 flex-1">
                <div className="line-clamp-3 whitespace-pre-wrap break-words text-[13px]">{entry.text}</div>
                <div className={HINT}>{historyWhen(entry.atMs, now)}</div>
              </div>
              <div className="flex shrink-0 gap-1">
                <button type="button" onClick={() => copy(entry.text)} className={SMALL_BUTTON}>
                  {LIBRARY_COPY.historyCopy}
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => void libraryBridge()?.removeHistoryEntry(entry.id).then(reload).catch(reload)}
                  className={SMALL_BUTTON}
                >
                  {LIBRARY_COPY.historyDelete}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {history.entries.length > 0 && (
        <div>
          <button
            type="button"
            disabled={disabled}
            onClick={() => void libraryBridge()?.clearHistory().then(reload).catch(reload)}
            className={SMALL_BUTTON}
          >
            {LIBRARY_COPY.historyClear}
          </button>
        </div>
      )}
    </div>
  )
}

/** "Paste instead of typing in these apps": a plain comma separated list. Empty by default. */
export function PasteInApps({
  apps,
  disabled,
  neverPaste,
  onCommit
}: {
  apps: readonly string[]
  disabled: boolean
  neverPaste: boolean
  onCommit(apps: string[]): void
}): JSX.Element {
  const [text, setText] = useState(pasteAppsToText(apps))
  useEffect(() => setText(pasteAppsToText(apps)), [apps])
  return (
    <div className="flex flex-col gap-1.5 px-1 py-1" data-dictation-paste-apps>
      <label htmlFor="dictation-paste-apps" className="text-[13px] text-[color:var(--cl-foreground)]">
        {LIBRARY_COPY.pasteTitle}
      </label>
      <input
        id="dictation-paste-apps"
        type="text"
        value={text}
        disabled={disabled}
        placeholder={LIBRARY_COPY.pastePlaceholder}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          const next = pasteAppsFromText(text)
          setText(pasteAppsToText(next))
          if (pasteAppsToText(next) !== pasteAppsToText(apps)) onCommit(next)
        }}
        aria-describedby="dictation-paste-apps-desc"
        className={'w-full ' + ctl}
      />
      <span id="dictation-paste-apps-desc" className={HINT}>
        {LIBRARY_COPY.pasteDesc}
        {neverPaste ? ` ${LIBRARY_COPY.pasteNeverNote}` : ''}
      </span>
    </div>
  )
}

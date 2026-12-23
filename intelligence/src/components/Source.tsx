import { createContext, useContext, useState, type ReactNode } from 'react'
import { shortDate } from '../lib/dates'
import { slug } from '../lib/slug'
import type { SourceIndex } from '../lib/sources'

export const SourcesContext = createContext<SourceIndex>(new Map())

const canOpen = (): boolean => typeof window !== 'undefined' && !!window.intelligence?.openSource

/** Ask the app to open a meeting at the words; '' when it did, else the plain line to show. */
export async function askToOpen(file: string, passage?: string): Promise<string> {
  try {
    const r = await window.intelligence?.openSource?.(file, passage)
    return r?.ok ? '' : r?.error || 'Could not open this meeting.'
  } catch {
    return 'Could not open this meeting.'
  }
}

/**
 * Anything naming a meeting, as the way into it: one click or Enter. Plain text when the app cannot open meetings
 * (a static data file) or the data no longer knows this one. Never put it inside a link or another button.
 */
export function OpensMeeting({ file = '', passage, className = '', children }: { file?: string; passage?: string; className?: string; children: ReactNode }) {
  const known = useContext(SourcesContext).get(slug(file))
  const [failed, setFailed] = useState('')
  if (!known?.file || !canOpen()) return <span className={className}>{children}</span>
  return (
    <>
      <button
        type="button"
        title="Open the meeting"
        onClick={() => void askToOpen(known.file ?? '', passage).then(setFailed)}
        className={`cursor-pointer text-left underline decoration-white/30 underline-offset-2 hover:decoration-mantu-light ${className}`}
      >
        {children}
      </button>
      {failed && (
        <span role="status" className="block text-xs text-amber-200">
          {failed}
        </span>
      )}
    </>
  )
}

interface Props {
  /** The meeting's file: the lookup key, never shown. */
  file?: string
  title?: string
  date?: string
  quote?: string
  /** The sentence shown above: words that only repeat it are not shown again. */
  said?: string
  /** Also show the words, or say that none were kept. */
  showQuote?: boolean
  className?: string
}

const words = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
export const repeats = (quote: string | undefined, said: string | undefined): boolean => !!quote && !!said && words(quote) === words(said)

/** Where a line comes from: meeting title and date, opening that meeting at the words. */
export function Source({ file = '', title, date, quote, said, showQuote, className = '' }: Props) {
  const found = useContext(SourcesContext).get(slug(file))
  const named = found?.title || title || ''
  const name = named && !/\.md$/i.test(named) ? named : file || named ? 'Meeting' : ''
  const day = shortDate(date || found?.date)
  return (
    <span className={`block text-xs text-white/60 ${className}`}>
      {showQuote && !repeats(quote, said) && (
        <span className="block text-white/80 [overflow-wrap:anywhere]">
          {quote ? <q className="italic">{quote}</q> : 'No exact words kept'}
        </span>
      )}
      {name ? (
        <OpensMeeting file={file} passage={quote || said}>
          {[name, day].filter(Boolean).join(', ')}
        </OpensMeeting>
      ) : (
        'Source not kept'
      )}
    </span>
  )
}

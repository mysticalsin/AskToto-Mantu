import { createContext, useContext } from 'react'
import { shortDate } from '../lib/dates'
import { slug } from '../lib/slug'
import type { SourceIndex } from '../lib/sources'

export const SourcesContext = createContext<SourceIndex>(new Map())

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

/** Where a line comes from: meeting title and date. Plain text until the app can open the meeting. */
const words = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
export const repeats = (quote: string | undefined, said: string | undefined): boolean => !!quote && !!said && words(quote) === words(said)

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
      {name ? [name, day].filter(Boolean).join(', ') : 'Source not kept'}
    </span>
  )
}

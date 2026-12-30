import { useEffect, useState } from 'react'

/** The person's own sections of a saved meeting that its summary does not hold, as they stand in the file. */
export function SavedOwnNotes({ file }: { file: string }): JSX.Element | null {
  const [text, setText] = useState('')
  useEffect(() => {
    let live = true
    setText('')
    void Promise.resolve(window.toto?.recallRead(file))
      .then((saved) => {
        if (live) setText(saved?.ownNotes ?? '')
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [file])
  if (!text) return null
  return (
    <section aria-label="Your notes" data-review-own-notes className="flex flex-col gap-0.5">
      {text.split('\n').map((row, i) =>
        row.startsWith('## ') ? (
          <div
            key={i}
            className="mt-1 text-[11px] font-semibold uppercase tracking-wide text-[color:var(--color-ink-3)]"
          >
            {row.slice(3)}
          </div>
        ) : row.startsWith('- ') ? (
          <div key={i} className="break-words px-2 text-[13px] text-[color:var(--color-ink)]">
            {row.slice(2)}
          </div>
        ) : null
      )}
    </section>
  )
}

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { markdownToPlainText } from '../../lib/copy-text'
import { RecapPdfExportButton } from '../../features/export/RecapPdfExportButton'

const MENU_BUTTON = [
  'no-drag focus-ring flex min-w-0 items-center gap-1 rounded-md px-2 py-1 text-[11px]',
  'text-[color:var(--color-ink-2)] hover:bg-white/10 hover:text-[color:var(--color-ink)] disabled:opacity-40'
].join(' ')

/** Remembers that a recap was streaming, then returns its finished text once. Later renders keep that same
 *  string, so a screen reader speaks the finished recap once instead of every token. */
export function useRecapAnnouncement(streaming: boolean, text: string, hasError: boolean): string | null {
  const memory = useRef<{ sawStream: boolean; announced: string | null }>({ sawStream: false, announced: null })
  if (hasError) {
    memory.current = { sawStream: false, announced: null }
    return null
  }
  if (streaming) {
    memory.current = { sawStream: true, announced: null }
    return null
  }
  if (memory.current.sawStream && text.trim().length > 0) {
    memory.current = { sawStream: false, announced: text }
    return markdownToPlainText(text)
  }
  if (memory.current.sawStream) {
    memory.current = { sawStream: false, announced: null }
    return null
  }
  // A later edit is not a new completion. Drop the old announcement instead of leaving stale text.
  if (memory.current.announced !== null && memory.current.announced !== text) {
    memory.current = { sawStream: false, announced: null }
    return null
  }
  // Spoken aloud, so without the Markdown marks. The memory keeps the raw text it compares against.
  return memory.current.announced && markdownToPlainText(memory.current.announced)
}

/** The four CRM sentences. The visible name is the connector's label, never a hardcoded product. */
export function crmCopy(label: string): { connect: string; pushed: string; tool: string; noTools: string } {
  const noTools =
    `${label} has no tools in this key's scope, so there's nothing to push to. ` + "Check the key's scopes in Settings."
  return {
    connect: `Connect ${label} in Settings → Mantu Intelligence to push this recap to your CRM.`,
    pushed: `Pushed to ${label}.`,
    tool: `${label} tool`,
    noTools
  }
}

/** The single action row under the summary. Export lives in `menu`, not in a second band. */
export function ReviewActionRow({ menu, children }: { menu?: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <div data-review-actions="" className="flex flex-wrap items-center gap-1">
      {children}
      {menu}
    </div>
  )
}

/** Export JSON, Export PDF and Email recap. Closed until the Export button opens it. */
export function ReviewExportMenu({
  canExport,
  jsonCopied,
  onExportJson,
  pdfMarkdown,
  pdfTitle,
  onEmail
}: {
  canExport: boolean
  jsonCopied: boolean
  onExportJson: () => void
  pdfMarkdown: string
  pdfTitle?: string
  onEmail?: () => void
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onPointer = (event: MouseEvent): void => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      // App listens for Escape on window. Closing the menu must not also leave Review.
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])
  return (
    <div ref={wrap} data-review-export-menu="" className="relative">
      <button
        type="button"
        className={MENU_BUTTON}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="review-export-menu"
        onClick={() => setOpen((value) => !value)}
      >
        Export
      </button>
      {/* Floats above the row (the summary is always there), so opening it moves no button. */}
      <div
        id="review-export-menu"
        role="menu"
        hidden={!open}
        className="glass-strong absolute bottom-full right-0 z-20 mb-1 flex w-max flex-col gap-0.5 rounded-lg p-1"
      >
        <button type="button" role="menuitem" className={MENU_BUTTON} disabled={!canExport} onClick={onExportJson}>
          {jsonCopied ? 'Copied' : 'Export JSON'}
        </button>
        {canExport ? (
          <RecapPdfExportButton markdown={pdfMarkdown} title={pdfTitle} />
        ) : (
          <button type="button" role="menuitem" className={MENU_BUTTON} disabled>
            Export PDF
          </button>
        )}
        {onEmail ? (
          <button
            type="button"
            role="menuitem"
            className={MENU_BUTTON}
            onClick={() => {
              setOpen(false)
              onEmail()
            }}
          >
            Email recap
          </button>
        ) : null}
        <span data-review-export-menu-end="" />
      </div>
    </div>
  )
}

import { useRef, useState } from 'react'
import type { BrainStructureView } from '@shared/brain-structure'

const PAGE = /^[a-z0-9][a-z0-9._/-]*\.md$/i
const shareButton =
  'no-drag cl-focus w-fit rounded-[10px] bg-[var(--cl-primary)] px-3 py-2 text-[12px] font-medium text-white'

/** Foundation-relative page paths already shown on the Brain health list. Anything else stays off the control. */
export function foundationSharePaths(items: readonly string[]): string[] {
  const paths: string[] = []
  for (const item of items) {
    const path = item.split(':')[0]?.trim() ?? ''
    if (!PAGE.test(path) || !path.includes('/') || path.split('/').includes('..')) continue
    if (!paths.includes(path)) paths.push(path)
  }
  return paths
}

/** Two presses: preview the exact payload, then send it. A refused preview never sends. */
export function CompanyPageShare({ path }: { path: string }): JSX.Element | null {
  const [line, setLine] = useState('')
  const [ready, setReady] = useState(false)
  const busy = useRef(false)
  if (!path) return null

  const press = (): void => {
    if (busy.current) return
    const act = window.toto.brainStructure
    if (typeof act !== 'function') return
    const op = ready ? 'share' : 'share-preview'
    busy.current = true
    void Promise.resolve(act({ op, path }))
      .then((view: BrainStructureView) => {
        setLine(typeof view?.line === 'string' ? view.line : '')
        setReady(op === 'share-preview' && view?.ok === true)
      })
      .catch(() => {
        setLine('Company knowledge is unavailable.')
        setReady(false)
      })
      .finally(() => {
        busy.current = false
      })
  }

  return (
    <div className="flex flex-col gap-1">
      <button type="button" className={shareButton} onClick={press}>
        {ready ? 'Send this page' : 'Share this page'}
      </button>
      {line ? (
        <p className="m-0 text-[12px] text-[color:var(--cl-muted-foreground)]" role="status" aria-live="polite">
          {line}
        </p>
      ) : null}
    </div>
  )
}

/** One foundation page from the field. A path that leaves the brain, or is not the whole field, is not offered. */
function typedPagePath(value: string): string {
  const path = value.trim()
  if (!path || path.includes(':') || path.includes('\\')) return ''
  const accepted = foundationSharePaths([`${path}: page`])[0] ?? ''
  return accepted === path ? accepted : ''
}

/**
 * Health rows share those pages. An organized brain has no rows, so the field names one page.
 * Editing the field drops the previous preview. The next press asks again.
 */
export function CompanyPageShares({ items }: { items: readonly string[] }): JSX.Element {
  const listed = foundationSharePaths(items)
  const [draft, setDraft] = useState('')
  const typed = listed.length ? '' : typedPagePath(draft)
  const paths = listed.length ? listed : typed ? [typed] : []
  return (
    <div className="flex flex-col gap-2">
      {listed.length === 0 ? (
        <input
          aria-label="Page to share"
          className={
            'no-drag cl-focus w-full rounded-[8px] border border-[var(--cl-input)] px-2 py-1 text-[12px]'
          }
          value={draft}
          onInput={(event) => setDraft(event.currentTarget.value)}
        />
      ) : null}
      {paths.map((path) => (
        <CompanyPageShare key={listed.length ? path : `${path}\n${draft}`} path={path} />
      ))}
    </div>
  )
}

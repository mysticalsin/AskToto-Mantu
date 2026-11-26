import { useEffect } from 'react'
import { Pin, PinOff } from 'lucide-react'
import { setPinned, unpinOnEscape, usePinned } from '../lib/overlay-pin'

let prefApplied = false

/** Answer footer control: pins the overlay open so resting modes do not park it while the pointer is away. */
export function KeepOpenButton(): JSX.Element {
  const pinned = usePinned()
  useEffect(() => {
    const off = unpinOnEscape()
    // "Always keep answers open" (Settings > Modes & Display): an answer on screen pins the overlay.
    if (!prefApplied) {
      prefApplied = true
      void window.toto
        .getSettings()
        .then((s) => {
          if (s.keepAnswersOpen) setPinned(true)
        })
        .catch(() => undefined)
    }
    return off
  }, [])
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={pinned}
      aria-pressed={pinned}
      title={
        pinned
          ? 'Pinned open. Click to let Métis rest again.'
          : 'Keep open: stay visible when the pointer moves away'
      }
      onClick={() => setPinned(!pinned)}
      className={[
        'no-drag focus-ring flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11px]',
        'hover:bg-white/10',
        pinned
          ? 'bg-white/10 text-[color:var(--color-accent-2)]'
          : 'text-[color:var(--color-ink-2)] hover:text-[color:var(--color-ink)]'
      ].join(' ')}
    >
      {pinned ? <PinOff size={11} /> : <Pin size={11} />}
      {pinned ? 'Pinned' : 'Keep open'}
    </button>
  )
}

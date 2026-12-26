import { useEffect, useRef, useState } from 'react'

const OFFER = 'Métis closed unexpectedly. Send a report?'

/** One crash offer. Both buttons acknowledge it. Neither button sends. */
export function CrashCard({
  captureActive,
  onOpen,
  onVisible
}: {
  captureActive: boolean
  onOpen: (kind: 'crash') => void
  onVisible?: (visible: boolean) => void
}): JSX.Element | null {
  const [offered, setOffered] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const acked = useRef(false)
  const asked = useRef(false)
  const visible = offered && !dismissed && !captureActive

  useEffect(() => {
    onVisible?.(visible)
  }, [onVisible, visible])

  useEffect(() => {
    if (captureActive || dismissed || asked.current) return
    let live = true
    const host = globalThis.window
    const ask = host?.toto?.feedbackCrashOffer
    if (typeof ask !== 'function') return
    void Promise.resolve()
      .then(() => ask())
      .then((result) => {
        if (!live) return
        asked.current = true
        setOffered(result?.offer === true)
      })
      .catch(() => {
        if (!live) return
        asked.current = true
        setOffered(false)
      })
    return () => {
      live = false
    }
  }, [captureActive, dismissed])

  function choose(open: boolean): void {
    if (acked.current) return
    acked.current = true
    setDismissed(true)
    const ack = globalThis.window?.toto?.feedbackCrashAck
    void Promise.resolve(typeof ack === 'function' ? ack() : undefined).finally(() => {
      if (open) onOpen('crash')
    })
  }

  if (!visible) return null
  return (
    <div role="status" className="fade-up glass-strong w-full max-w-[440px] rounded-[14px] px-3.5 py-3 text-left">
      <p className="text-[13px] leading-snug text-[color:var(--color-ink)]">{OFFER}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => choose(true)}
          className={[
            'no-drag focus-ring rounded-[10px] bg-[var(--color-accent)] px-3 py-1.5 text-[13px]',
            'font-semibold text-white'
          ].join(' ')}
        >
          Review report
        </button>
        <button
          type="button"
          onClick={() => choose(false)}
          className="no-drag focus-ring rounded-[10px] px-3 py-1.5 text-[13px] text-[color:var(--color-ink)]"
        >
          Not now
        </button>
      </div>
    </div>
  )
}

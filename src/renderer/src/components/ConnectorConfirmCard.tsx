import { useEffect, useRef, useState } from 'react'
import { COMMAND_RETURN_GUARD_MS } from '@shared/command-return-guard'
import type { ConnectorConfirmCard as ConnectorConfirmCardState } from '@shared/connector-confirm'
import type { ConnectorEffectClass } from '@shared/connector-effects'

/** Plain-language effect line. A send is never described as a draft, and an irreversible write says so. */
export function effectClassNote(effectClass: ConnectorEffectClass): string {
  switch (effectClass) {
    case 'read':
      return 'This only reads.'
    case 'reversible_write':
      return 'This can be undone.'
    case 'irreversible_write':
      return 'This cannot be undone.'
    case 'send':
      return 'This sends a message and cannot be taken back.'
  }
}

/** The enable card's effect line: switching a server on is not the call itself. */
export const ENABLE_NOTE = 'Enabling lets Métis call these tools. Anything that changes something asks you again first.'

const neutralButton =
  'no-drag focus-ring flex items-center gap-1.5 rounded-[10px] border border-white/12 bg-white/[0.03] px-3 py-2 text-[12px] font-semibold text-[color:var(--color-ink-2)] hover:bg-white/[0.08]'
const confirmButton =
  'no-drag focus-ring flex items-center gap-1.5 rounded-[10px] border border-white/20 bg-white/[0.12] px-3 py-2 text-[12px] font-semibold text-[color:var(--color-ink)] hover:bg-white/[0.2] disabled:cursor-not-allowed disabled:opacity-50'

/** Shown under a detail list that is longer than its box (G97, S-05). */
export const REVIEW_ALL_NOTE = 'Scroll through every line above to enable Confirm.'

/**
 * The connector confirm card (G64): every connector write waits for it. It names the connector and account, the
 * effect class, the verified recipients and the main-built detail lines. Focus starts on Cancel and Escape cancels, so
 * a held Return can never confirm; Confirm stays disabled for the 300 ms return guard and main enforces the same guard.
 * G97: it is drawn only in the dedicated confirm window (confirm-window.html), never in the overlay, and when the
 * detail lines overflow their box Confirm stays disabled until they have been scrolled to the end, so nothing the
 * approval binds is approved unseen.
 */
export function ConnectorConfirmCard({
  card,
  onConfirm,
  onCancel,
  guardMs = COMMAND_RETURN_GUARD_MS
}: {
  card: ConnectorConfirmCardState
  onConfirm: () => void
  onCancel: () => void
  guardMs?: number
}): JSX.Element {
  const cancelRef = useRef<HTMLButtonElement | null>(null)
  const detailsRef = useRef<HTMLDListElement | null>(null)
  const [armed, setArmed] = useState(false)
  // Until measured, a card with detail lines counts as unreviewed; a list that fits its box is reviewed at once.
  const [reviewed, setReviewed] = useState(!card.details?.length)
  const checkReviewed = (): void => {
    const list = detailsRef.current
    if (!list) return
    if (list.scrollTop + list.clientHeight >= list.scrollHeight - 2) setReviewed(true)
  }
  useEffect(checkReviewed, [])
  useEffect(() => {
    const invoker = document.activeElement instanceof HTMLElement ? document.activeElement : null
    cancelRef.current?.focus()
    const timer = window.setTimeout(() => setArmed(true), guardMs)
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      event.preventDefault()
      onCancel()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('keydown', onKey, true)
      if (invoker?.isConnected) invoker.focus()
    }
    // One registration per card: the host keys this component by proposal id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const titleId = `connector-confirm-title-${card.proposalId}`
  const detailId = `connector-confirm-detail-${card.proposalId}`
  const where = card.accountLabel ? `${card.connectorLabel}, ${card.accountLabel}` : card.connectorLabel
  return (
    <div className="flex min-h-full items-center justify-center p-4">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={detailId}
        data-connector-confirm="1"
        data-effect-class={card.effectClass}
        className="glass-strong relative w-full max-w-[420px] rounded-2xl border border-white/15 p-4 shadow-2xl"
      >
        <h2 id={titleId} className="m-0 text-[15px] font-semibold text-[color:var(--color-ink)]">
          {card.summary}
        </h2>
        <p id={detailId} className="m-0 mt-1 text-[12px] leading-snug text-[color:var(--color-ink-2)]">
          {where}
          {/* An account with no name of its own is labelled by its hint: name it once. */}
          {card.maskedHint && card.maskedHint !== card.accountLabel ? ` (${card.maskedHint})` : ''}.{' '}
          {card.purpose === 'enable' ? ENABLE_NOTE : effectClassNote(card.effectClass)}
        </p>
        {card.subjectPreview ? (
          <p className="m-0 mt-2 text-[12px] text-[color:var(--color-ink)]">{card.subjectPreview}</p>
        ) : null}
        {card.details?.length ? (
          <dl
            ref={detailsRef}
            onScroll={checkReviewed}
            tabIndex={0}
            aria-label="Details"
            data-connector-confirm-details="1"
            className="focus-ring m-0 mt-2 flex max-h-[240px] flex-col gap-1.5 overflow-y-auto p-0 text-[11px]"
          >
            {card.details.map((detail, index) => (
              <div key={`${index}:${detail.label}`} className="flex flex-col">
                <dt className="text-[color:var(--color-ink-3)]">{detail.label}</dt>
                <dd className="m-0 whitespace-pre-wrap break-words text-[color:var(--color-ink)]">{detail.value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        {card.recipients?.length ? (
          <ul className="m-0 mt-2 flex list-none flex-col gap-1 p-0 text-[11px] text-[color:var(--color-ink-3)]">
            {card.recipients.map((recipient) => (
              <li key={recipient.address}>{recipient.address}</li>
            ))}
          </ul>
        ) : null}
        {reviewed ? null : (
          <p data-connector-confirm-review="1" className="m-0 mt-2 text-[11px] text-[color:var(--color-ink-3)]">
            {REVIEW_ALL_NOTE}
          </p>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <button ref={cancelRef} type="button" className={neutralButton} onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className={confirmButton} disabled={!armed || !reviewed} onClick={onConfirm}>
            Confirm
          </button>
        </div>
      </section>
    </div>
  )
}

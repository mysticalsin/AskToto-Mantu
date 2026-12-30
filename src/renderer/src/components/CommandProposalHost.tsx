import { useCallback, useEffect, useRef, useState } from 'react'
import { commandResultCopy } from '@shared/command-copy'
import type { MetisCommandNotice, MetisCommandPreview, MetisCommandState } from '@shared/metis-command-contract'
import { AccountChoiceHost } from './AccountChoiceHost'
import { CommandProposalCard } from './CommandProposalCard'

type Line = { text: string; code?: MetisCommandNotice['code'] } & Pick<
  MetisCommandNotice,
  'settingsKind' | 'sticky' | 'offers'
>

/** How long an honest sentence stays up when nothing needs the person's attention. */
const LINE_MS = 8_000

/**
 * Under the full bar the sentence has a row of its own. On a surface of fixed size it lies on top. The minimized
 * circle's window hugs what it shows, so there it is a row above the circle and the window widens for it.
 */
export const commandLinePlace = (ownRow: boolean, minimized = false): string =>
  minimized ? 'mx-auto w-[500px] px-1.5' : ownRow ? 'order-last' : 'absolute inset-x-4 bottom-3 z-[89]'

/**
 * Hosts the voice-action confirmation surface: the card for the proposal main published, then the sentence that
 * tells the person what happened (done, couldn't confirm, timed out), plus honest copy for a command that could not
 * start and the once-only boot recovery notices. Every decision goes through main, which owns the nonce, the args
 * hash and the lifetime; this component holds none of that authority. Opus owns the final visual design (V05).
 */
export function CommandProposalHost({
  state,
  ownRow = false,
  minimized = false
}: {
  state: MetisCommandState
  ownRow?: boolean
  minimized?: boolean
}): JSX.Element | null {
  const [line, setLine] = useState<Line | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const show = useCallback((next: Line | null) => {
    if (timer.current) clearTimeout(timer.current)
    setLine(next)
    if (next && !next.sticky) timer.current = setTimeout(() => setLine(null), LINE_MS)
  }, [])

  useEffect(() => {
    const off = window.toto.onMetisCommandNotice((notice) => {
      const { code, copy: text, settingsKind, sticky, offers } = notice
      if (notice.withdrawn) setLine((shown) => (shown?.code === code ? null : shown))
      else show({ code, text, settingsKind, sticky, offers })
    })
    void window.toto
      .takeMetisCommandRecoveryNotices()
      .then((notices) => {
        if (notices.length > 0) show({ text: notices.map((notice) => notice.copy).join(' ') })
      })
      .catch(() => undefined)
    return () => {
      off()
      if (timer.current) clearTimeout(timer.current)
    }
  }, [show])

  const decide = useCallback(
    async (confirm: boolean, proposal: Extract<MetisCommandState, { proposalId: string }>) => {
      const preview: MetisCommandPreview = proposal.preview
      try {
        if (confirm) {
          const result = await window.toto.confirmMetisCommand({
            proposalId: proposal.proposalId,
            nonce: proposal.nonce,
            argsHash: proposal.argsHash
          })
          const copy = commandResultCopy(result.ok ? { ok: true } : { ok: false, reason: result.reason }, preview)
          show(copy ? { text: copy } : null)
        } else {
          await window.toto.cancelMetisCommand({ proposalId: proposal.proposalId, nonce: proposal.nonce })
          show({ text: 'Cancelled. Nothing was done.' })
        }
      } catch {
        show({ text: "Métis can't do this right now." })
      }
    },
    [show]
  )

  const settingsKind = line?.settingsKind
  // A dialog fills what it lies on: beside the minimized circle it gets a sized row of its own.
  const room = (dialog: JSX.Element): JSX.Element =>
    minimized ? (
      <div data-hug-width className="relative mx-auto h-[360px] w-[500px]">
        {dialog}
      </div>
    ) : (
      dialog
    )
  return (
    <>
      <AccountChoiceHost room={room} onNotice={(text) => show({ text })} />
      {state.proposalId
        ? room(
            <CommandProposalCard
              key={state.proposalId}
              proposal={state}
              onConfirm={() => void decide(true, state)}
              onCancel={() => void decide(false, state)}
            />
          )
        : null}
      {line ? (
        <div
          className={`pointer-events-auto ${commandLinePlace(ownRow, minimized)}`}
          data-hug-width={minimized || undefined}
          data-metis-command-line="1"
        >
          <p
            role="status"
            className="glass-strong m-0 rounded-xl border border-white/15 px-3 py-2 text-[12px] text-[color:var(--color-ink)]"
          >
            {line.text}
            {settingsKind ? (
              <button
                type="button"
                className="no-drag focus-ring ml-2 underline"
                onClick={() => void window.toto.openPermissionSettings(settingsKind)}
              >
                Open System Settings
              </button>
            ) : null}
            {line.offers?.map((subject, index) => (
              <button
                key={index}
                type="button"
                className="no-drag focus-ring ml-2 underline"
                onClick={() => {
                  show(null)
                  void window.toto.postOfferedTeamsNotice(index)
                }}
              >
                Post in the chat of “{subject}”
              </button>
            ))}
            {line.sticky ? (
              <button type="button" className="no-drag focus-ring ml-2 underline" onClick={() => show(null)}>
                Dismiss
              </button>
            ) : null}
          </p>
        </div>
      ) : null}
    </>
  )
}

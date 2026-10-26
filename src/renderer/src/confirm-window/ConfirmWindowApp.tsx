import { useCallback, useEffect, useState } from 'react'
import {
  ConnectorConfirmDecisionResponseSchema,
  ConnectorConfirmStateSchema,
  type ConnectorConfirmCard as ConnectorConfirmCardState
} from '@shared/connector-confirm'
import { ConnectorConfirmCard } from '../components/ConnectorConfirmCard'

/** What the confirm window's preload exposes (`window.metisConfirm`). Replies are untrusted until parsed. */
export interface ConfirmWindowApi {
  current(): Promise<unknown>
  decide(input: { proposalId: string; nonce: string; argsHash: string; confirm: boolean }): Promise<unknown>
  cancel(input: { proposalId: string; nonce: string }): Promise<unknown>
  onChanged(listener: (state: unknown) => void): () => void
}

/** Honest sentences for a decision main refused. Nothing ran in any of these cases. */
export const REFUSED_COPY: Readonly<Record<string, string>> = {
  expired: 'That took too long, so nothing was done. Try again.',
  stale: 'Métis changed while you were deciding, so nothing was done. Try again.',
  not_attended: 'Click this window first, then Confirm.'
}
export const DEFAULT_REFUSED_COPY = "Métis can't do this right now. Nothing was done."

/** A malformed push or reply is dropped, never repaired: it reads as "no card". */
export function parseCard(raw: unknown): ConnectorConfirmCardState | null {
  const parsed = ConnectorConfirmStateSchema.safeParse(raw)
  if (!parsed.success || parsed.data.proposalId === null) return null
  return parsed.data as ConnectorConfirmCardState
}

/**
 * The connector confirm window's page (G97, S-04). Main opens this window for one card and closes it when the card is
 * settled. The page shows what main published and echoes the card's ids with a yes or a no; the window is the only
 * sender main accepts a decision from.
 */
export function ConfirmWindowApp({ api }: { api: ConfirmWindowApi }): JSX.Element {
  const [card, setCard] = useState<ConnectorConfirmCardState | null>(null)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let live = true
    const apply = (raw: unknown): void => {
      if (live) setCard(parseCard(raw))
    }
    const off = api.onChanged(apply)
    void api
      .current()
      .then(apply)
      .catch(() => undefined)
    return () => {
      live = false
      off()
    }
  }, [api])

  const decide = useCallback(
    async (current: ConnectorConfirmCardState, confirm: boolean) => {
      try {
        const parsed = ConnectorConfirmDecisionResponseSchema.safeParse(
          await api.decide({
            proposalId: current.proposalId,
            nonce: current.nonce,
            argsHash: current.argsHash,
            confirm
          })
        )
        if (!parsed.success) setNotice(DEFAULT_REFUSED_COPY)
        else if (!parsed.data.ok && parsed.data.reason !== 'too_soon')
          setNotice(REFUSED_COPY[parsed.data.reason] ?? DEFAULT_REFUSED_COPY)
      } catch {
        setNotice(DEFAULT_REFUSED_COPY)
      }
    },
    [api]
  )

  if (!card) {
    return (
      <p role="status" className="confirm-window-empty">
        {notice || 'Nothing to confirm.'}
      </p>
    )
  }
  return (
    <>
      <ConnectorConfirmCard
        key={card.proposalId}
        card={card}
        onConfirm={() => void decide(card, true)}
        onCancel={() => void decide(card, false)}
      />
      {notice ? (
        <p role="status" className="confirm-window-notice">
          {notice}
        </p>
      ) : null}
    </>
  )
}

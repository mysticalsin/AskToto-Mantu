import { useEffect, useState } from 'react'
import {
  declineOpenMeetingSend,
  noteMeetingSendChoices,
  requestMeetingSendCard,
  setMeetingSendCardOpener,
  setOpenMeetingSendId
} from '../lib/meeting-send-consent'

export function MeetingSendConsentCard({
  onAgree,
  onDecline
}: {
  onAgree: () => void
  onDecline: () => void
}): JSX.Element {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onDecline()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onDecline])

  return (
    <section className="meeting-send-card" role="dialog" aria-labelledby="meeting-send-title" data-meeting-send-card="">
      <h2 id="meeting-send-title" className="meeting-send-card__title">
        Send this meeting?
      </h2>
      <p className="meeting-send-card__copy">It stays on this Mac until you agree.</p>
      <div className="meeting-send-card__actions">
        <button type="button" className="meeting-send-card__primary" onClick={onAgree}>
          Agree and send
        </button>
        <button type="button" className="meeting-send-card__quiet" onClick={onDecline}>
          Don't send
        </button>
      </div>
    </section>
  )
}

/** Right-edge consent. Agree is the only grant. Skip, Escape, close and quit write Don't send. */
export function MeetingSendConsentHost({ onAgreed }: { onAgreed: (id: string) => void }): JSX.Element | null {
  const [id, setId] = useState<string | null>(null)

  useEffect(() => {
    setMeetingSendCardOpener(setId)
    const off = window.toto.onMeetingSendNeeded((payload) => {
      if (payload?.id) setId(payload.id)
    })
    void window.toto.meetingSendConsentPending().then((ids) => {
      if (ids[0]) setId(ids[0])
    })
    const onHide = (): void => declineOpenMeetingSend()
    window.addEventListener('pagehide', onHide)
    return () => {
      setMeetingSendCardOpener(null)
      window.removeEventListener('pagehide', onHide)
      off()
    }
  }, [])

  useEffect(() => {
    setOpenMeetingSendId(id)
  }, [id])

  if (!id) return null

  const agree = (): void => {
    const current = id
    void window.toto
      .meetingSendConsentWrite({ id: current, choice: 'agree' })
      .then((result) => {
        noteMeetingSendChoices(result.ids.length ? result.ids : [current], 'agree')
        setId(null)
        onAgreed(current)
      })
      .catch(() => {
        requestMeetingSendCard(current)
      })
  }

  const decline = (): void => {
    const current = id
    noteMeetingSendChoices([current], 'decline')
    setId(null)
    void window.toto.meetingSendConsentWrite({ id: current, choice: 'decline' }).catch(() => {})
  }

  return <MeetingSendConsentCard onAgree={agree} onDecline={decline} />
}

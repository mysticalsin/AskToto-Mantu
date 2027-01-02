import { useEffect, useRef, useState } from 'react'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { OutlookDraftLifecycle, outlookDraftIntent } from '../outlook-draft-lifecycle'
import { savedLinesChanged } from './useReviewLines'

export interface CoachActions {
  canDraftEmail: boolean
  onDraftEmail(payload: { subject: string; body: string }): Promise<{ ok: boolean; error?: string }>
  onSaveAction(item: { text: string; owner: string | null; dueText: string | null }): Promise<boolean>
}

/**
 * What the scorecard's action cards can reach. The email only becomes an Outlook draft, through the same lifecycle as
 * the follow-up email (confirm step in main, never sent). A saved action goes into the meeting record by file name.
 */
export function useCoachActions(i: { savedPath: string | null; startedAt: number; active?: boolean }): CoachActions {
  const [canDraftEmail, setCanDraftEmail] = useState(false)
  const lifecycle = useRef<OutlookDraftLifecycle | null>(null)
  lifecycle.current ??= new OutlookDraftLifecycle()
  const active = i.active ?? true

  useEffect(() => {
    if (!active) return
    let alive = true
    void window.toto
      .outlookWriteStatus()
      .then((s) => {
        if (alive) setCanDraftEmail(s.signedIn && s.canDraft)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [active])

  const meeting = `coach:${i.savedPath ?? `started:${i.startedAt}`}`
  const copy = LIVE_COACH_COPY.actions

  return {
    canDraftEmail,
    async onDraftEmail(payload) {
      if (!canDraftEmail) return { ok: false, error: copy.noOutlook }
      const intent = outlookDraftIntent(meeting, payload)
      const attempt = lifecycle.current?.start(intent, (draft) => window.toto.outlookCreateDraft(draft)) ?? null
      if (!attempt) return lifecycle.current?.isConfirmed(intent) ? { ok: true } : { ok: false, error: copy.busy }
      const done = await attempt
      return done.ok ? { ok: true } : { ok: false, ...(done.error ? { error: done.error } : {}) }
    },
    async onSaveAction(item) {
      if (i.savedPath === null) return false
      const file = i.savedPath.split(/[\\/]/).pop() ?? i.savedPath
      try {
        const ack = await window.toto.meetingRecord.edit({ file, op: 'add', kind: 'action', ...item })
        if (ack.ok) savedLinesChanged.notify() // an open record panel reads the action it just got
        return ack.ok
      } catch {
        return false
      }
    }
  }
}

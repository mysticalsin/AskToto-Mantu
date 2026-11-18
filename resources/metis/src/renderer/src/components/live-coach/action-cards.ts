import type { CaptureItem } from '@shared/live-coach/types'

export function emailDraftFor(_c: CaptureItem, _meetingTitle: string | null): { subject: string; body: string } {
  return { subject: '', body: '' }
}

export function teamsMessageFor(_c: CaptureItem): string {
  return ''
}

export function agendaLineFor(_c: CaptureItem): string {
  return ''
}

export function actionItemFor(
  _c: CaptureItem,
  _youLabel: string
): { text: string; owner: string | null; dueText: string | null } {
  return { text: '', owner: null, dueText: null }
}

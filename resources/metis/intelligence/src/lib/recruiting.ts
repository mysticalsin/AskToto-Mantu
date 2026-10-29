/**
 * Pure helpers for the Recruiting view (plan D4, D5). Everything here is derived from the read model the host app
 * sends; nothing infers a trait of a candidate, and nothing scores or ranks one.
 */
import type { InterviewerCoaching, RecruitingCandidate, RecruitingEvidenceItem } from '../../../src/shared/recruiting-model'

export type EvidenceKind = RecruitingEvidenceItem['kind']

export const EVIDENCE_ORDER: EvidenceKind[] = ['skill', 'experience', 'motivation', 'availability', 'compensation', 'next_step']

export const EVIDENCE_LABEL: Record<EvidenceKind, string> = {
  skill: 'Skills and competencies',
  experience: 'Experience',
  motivation: 'Motivation for the role',
  availability: 'Availability',
  compensation: 'Compensation expectations',
  next_step: 'Next steps'
}

export const QUALITY_LABEL = { strong: 'Strong', adequate: 'Adequate', weak: 'Weak', unclear: 'Unclear' } as const

/** The candidate's evidence in a fixed section order, empty sections left out. Within a section, oldest first. */
export function evidenceSections(c: Pick<RecruitingCandidate, 'evidence'>): Array<{ kind: EvidenceKind; label: string; items: RecruitingEvidenceItem[] }> {
  return EVIDENCE_ORDER.map((kind) => ({
    kind,
    label: EVIDENCE_LABEL[kind],
    items: c.evidence.filter((e) => e.kind === kind).sort((a, b) => a.date.localeCompare(b.date))
  })).filter((s) => s.items.length > 0)
}

/** "70%" for 0.7; empty for a missing value. */
export const percent = (share: number | undefined): string => (share === undefined ? '' : `${Math.round(share * 100)}%`)

/** "2026-10-01" to "1 Oct 2026"; an unparseable date reads "Undated". */
export function shortDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  if (!m) return 'Undated'
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC'
  })
}

export interface CoachingHint {
  tone: 'good' | 'watch'
  text: string
}

/** Plain-language read of the interviewer's own conduct, from counts the extraction already holds. */
export function coachingHints(c: InterviewerCoaching): CoachingHint[] {
  const hints: CoachingHint[] = []
  if (c.interviews === 0) return hints
  if (c.talkShareAvg !== undefined) {
    hints.push(
      c.talkedTooMuch > 0
        ? {
            tone: 'watch',
            text: `You spoke more than half of the time in ${c.talkedTooMuch} of ${c.interviews} interviews (${percent(c.talkShareAvg)} on average). Leave more room for the candidate.`
          }
        : { tone: 'good', text: `Good balance: you spoke ${percent(c.talkShareAvg)} of the time on average.` }
    )
  }
  const rated = c.quality.strong + c.quality.adequate + c.quality.weak
  if (rated > 0) {
    const weak = c.quality.weak
    hints.push(
      weak > 0
        ? { tone: 'watch', text: `${weak} of ${rated} questions were weak. Open with what the candidate did, not what they would do.` }
        : { tone: 'good', text: `All ${rated} questions were rated adequate or strong.` }
    )
  }
  if (c.unstructured > 0) {
    hints.push({
      tone: 'watch',
      text: `${c.unstructured} interview${c.unstructured === 1 ? '' : 's'} stayed on one topic. Cover the role's main competencies in every interview.`
    })
  }
  for (const r of c.consistency) {
    if (r.uneven.length === 0) {
      hints.push({ tone: 'good', text: `${r.role}: all ${r.candidates} candidates were asked about the same topics.` })
    } else {
      const names = r.uneven.slice(0, 3).map((u) => `${u.topic} (${u.askedOf} of ${u.of})`)
      hints.push({
        tone: 'watch',
        text: `${r.role}: not every candidate was asked about ${names.join(', ')}. Ask the same core questions so answers can be compared fairly.`
      })
    }
  }
  return hints
}

/** The retention note on a candidate; empty when no date is known. */
export const retentionNote = (retainUntil: string | undefined): string =>
  retainUntil ? `Deleted automatically after ${shortDate(retainUntil)}.` : ''

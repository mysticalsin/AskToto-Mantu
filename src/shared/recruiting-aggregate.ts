/**
 * Read-side aggregation of recruiting extractions into candidates, roles and interviewer coaching (plan D4, D5, D9).
 * Pure: no I/O, no clock (the caller passes `today`). Candidates are never scored or ranked; the coaching block is
 * about the signed-in user's own conduct as the interviewer, never about a named colleague.
 */
import type { RecruitingExtraction } from './brain-recruiting'
import {
  TALK_SHARE_LIMIT,
  type InterviewerCoaching,
  type RecruitingCandidate,
  type RecruitingModel,
  type RecruitingRole
} from './recruiting-model'

/** The fields of a stored meeting extraction this reads. */
export interface RecruitingSource {
  source_file: string
  date: string
  call_type?: { category: string; subtype?: string }
  retain_until?: string
  recruiting?: RecruitingExtraction
}

const slug = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

const norm = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, ' ')

/** True once the extraction's `retain_until` date is before `today` (both `YYYY-MM-DD`). No date means no expiry. */
export function retentionExpired(retainUntil: string | undefined, today: string): boolean {
  return !!retainUntil && /^\d{4}-\d{2}-\d{2}/.test(retainUntil) && retainUntil.slice(0, 10) < today
}

function coach(sources: RecruitingSource[], candidates: RecruitingCandidate[]): InterviewerCoaching {
  const quality = { strong: 0, adequate: 0, weak: 0 }
  let questionsAsked = 0
  let topicTotal = 0
  let unstructured = 0
  const shares: number[] = []
  for (const src of sources) {
    const qs = src.recruiting?.questions ?? []
    questionsAsked += qs.length
    for (const q of qs) quality[q.quality] += 1
    const topics = new Set(qs.map((q) => norm(q.topic)).filter(Boolean))
    topicTotal += topics.size
    if (qs.length >= 3 && topics.size <= 1) unstructured += 1
    if (src.recruiting?.interviewer_talk_share !== undefined) shares.push(src.recruiting.interviewer_talk_share)
  }
  const roleIds = [...new Set(candidates.map((c) => c.roleId))]
  const consistency: InterviewerCoaching['consistency'] = []
  for (const roleId of roleIds) {
    const group = candidates.filter((c) => c.roleId === roleId)
    if (group.length < 2) continue
    const perCandidate = group.map((c) => new Set(c.questions.map((q) => norm(q.topic)).filter(Boolean)))
    const all = new Set(perCandidate.flatMap((t) => [...t]))
    const shared: string[] = []
    const uneven: InterviewerCoaching['consistency'][number]['uneven'] = []
    for (const topic of [...all].sort()) {
      const askedOf = perCandidate.filter((t) => t.has(topic)).length
      if (askedOf === group.length) shared.push(topic)
      else uneven.push({ topic, askedOf, of: group.length })
    }
    consistency.push({ role: group[0].role || 'Unspecified role', candidates: group.length, shared, uneven })
  }
  return {
    interviews: sources.length,
    questionsAsked,
    quality,
    ...(shares.length
      ? { talkShareAvg: Math.round((shares.reduce((a, b) => a + b, 0) / shares.length) * 100) / 100 }
      : {}),
    talkedTooMuch: shares.filter((x) => x > TALK_SHARE_LIMIT).length,
    topicsPerInterview: sources.length ? Math.round((topicTotal / sources.length) * 10) / 10 : 0,
    unstructured,
    consistency
  }
}

export function aggregateRecruiting(all: RecruitingSource[], today: string): RecruitingModel {
  const recruiting = all.filter((x) => x.call_type?.category === 'recruiting' && x.recruiting)
  const live = recruiting.filter((x) => !retentionExpired(x.retain_until, today))
  const byId = new Map<string, RecruitingCandidate>()
  for (const src of live) {
    const r = src.recruiting as RecruitingExtraction
    const roleId = slug(r.role) || 'unspecified-role'
    const name = r.candidate.trim() || 'Unnamed candidate'
    const id = `${roleId}:${slug(name) || 'unnamed'}`
    const c = byId.get(id) ?? {
      id,
      name,
      roleId,
      role: r.role.trim() || 'Unspecified role',
      interviews: [],
      evidence: [],
      questions: []
    }
    c.interviews.push({
      file: src.source_file,
      date: src.date,
      stage: src.call_type?.subtype ?? '',
      ...(r.interviewer_talk_share !== undefined ? { talkShare: r.interviewer_talk_share } : {})
    })
    for (const e of r.evidence)
      c.evidence.push({
        kind: e.kind,
        statement: e.statement,
        competency: e.competency,
        quote: e.quote,
        date: src.date
      })
    for (const q of r.questions)
      c.questions.push({
        question: q.question,
        topic: q.topic,
        quality: q.quality,
        answerQuality: q.answer_quality,
        quote: q.quote,
        date: src.date
      })
    if (src.retain_until && (!c.retainUntil || src.retain_until < c.retainUntil)) c.retainUntil = src.retain_until
    byId.set(id, c)
  }
  const candidates = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name))
  for (const c of candidates) c.interviews.sort((a, b) => a.date.localeCompare(b.date))
  const roles = new Map<string, RecruitingRole>()
  for (const c of candidates) {
    const role = roles.get(c.roleId) ?? { id: c.roleId, role: c.role, candidateIds: [] }
    role.candidateIds.push(c.id)
    roles.set(c.roleId, role)
  }
  return {
    roles: [...roles.values()].sort((a, b) => a.role.localeCompare(b.role)),
    candidates,
    coaching: coach(live, candidates),
    meetings: live.length,
    expired: recruiting.length - live.length
  }
}

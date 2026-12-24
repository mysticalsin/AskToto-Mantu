import type { BrainRead, LedgerCommitment } from '@shared/brain'

// The two commitment rollups of the Intelligence dashboard, split out of BrainView.

/** Open promises across all deals and deal-less person ledgers, oldest first, deduped by normalized text+by. */
export function openPromisesOf(data: BrainRead | null): (LedgerCommitment & { deal?: string; person?: string })[] {
  const dedupeKey = (c: LedgerCommitment): string => `${c.text.trim().toLowerCase()}|${c.by.trim().toLowerCase()}`
  const seen = new Set<string>()
  const all: (LedgerCommitment & { deal?: string; person?: string })[] = []
  for (const d of data?.deals ?? []) {
    for (const c of d.commitments ?? []) {
      if (c.status !== 'open') continue
      const key = dedupeKey(c)
      if (seen.has(key)) continue
      seen.add(key)
      all.push({ ...c, deal: d.name })
    }
  }
  for (const p of data?.people ?? []) {
    for (const c of p.commitments ?? []) {
      if (c.status !== 'open') continue
      const key = dedupeKey(c)
      if (seen.has(key)) continue
      seen.add(key)
      all.push({ ...c, person: p.name })
    }
  }
  return all.sort((a, b) => (a.date || '').localeCompare(b.date || '')).slice(0, 8)
}

/** Distinct next-steps (commitments) across the brain, for the time-saved card's context line. Deduped by text so
 *  a commitment landing on both a deal and its speaker's ledger counts once. */
export function nextStepsCountOf(data: BrainRead | null): number {
  const seen = new Set<string>()
  for (const d of data?.deals ?? []) for (const c of d.commitments ?? []) seen.add((c.text || '').trim().toLowerCase())
  for (const p of data?.people ?? []) for (const c of p.commitments ?? []) seen.add((c.text || '').trim().toLowerCase())
  seen.delete('')
  return seen.size
}

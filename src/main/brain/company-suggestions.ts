/**
 * "Same company? Acme / Acme Inc." Names that differ only by legal form are suggested, never merged on their own.
 * A person merges (journaled, with Undo) or keeps them apart, and that answer is remembered.
 */
import { createHash } from 'node:crypto'
import type { Settings } from '@shared/ipc'
import { COMPANY_KEEP_APART_FILE as KEPT } from './brain-root'
import { companyBase } from './company-name'
import { mergeEntities, unmergeEntities } from './corrections'
import { publishEntity, publishIndexes } from './publish'
import { listEntities, readAccount, readJson, writeJson } from './store'

export interface CompanySuggestion {
  a: { id: string; name: string }
  b: { id: string; name: string }
}

/** A fingerprint of the pair, so the remembered answer holds no company name. */
const pairKey = (a: string, b: string): string => createHash('sha256').update([a, b].sort().join('|')).digest('hex')
const keptApart = (s: Settings): string[] => readJson<string[]>(s, KEPT, (v) => v as string[]) ?? []

export function listSuggestions(s: Settings, visible?: ReadonlySet<string>): CompanySuggestion[] {
  const kept = new Set(keptApart(s))
  const groups = new Map<string, Array<{ id: string; name: string }>>()
  for (const id of listEntities(s, 'account')) {
    const account = readAccount(s, id)
    if (!account || (visible && !visible.has(id))) continue
    const base = companyBase(account.name)
    groups.set(base, [...(groups.get(base) ?? []), { id, name: account.name }])
  }
  const out: CompanySuggestion[] = []
  for (const group of groups.values()) {
    // The shorter name first: it is the one that would be folded into the fuller one.
    group.sort((x, y) => x.name.length - y.name.length || x.id.localeCompare(y.id))
    for (let i = 0; i < group.length; i += 1)
      for (let j = i + 1; j < group.length; j += 1)
        if (!kept.has(pairKey(group[i]!.id, group[j]!.id))) out.push({ a: group[i]!, b: group[j]! })
  }
  return out
}

const suggested = (s: Settings, a: string, b: string): boolean =>
  listSuggestions(s).some((p) => pairKey(p.a.id, p.b.id) === pairKey(a, b))

export async function keepApart(s: Settings, a: string, b: string): Promise<{ ok: boolean; error?: string }> {
  if (!suggested(s, a, b)) return { ok: false, error: 'This suggestion no longer exists.' }
  await writeJson(s, KEPT, [...keptApart(s), pairKey(a, b)])
  return { ok: true }
}

const republish = async (s: Settings, ids: readonly string[]): Promise<void> => {
  for (const id of ids) await publishEntity(s, 'account', id)
  await publishIndexes(s)
}

/** Merges the pair `from` into `into`, only if it is a current suggestion. */
export async function mergeSuggested(
  s: Settings,
  from: string,
  into: string
): Promise<{ ok: boolean; error?: string; seq?: number }> {
  if (!suggested(s, from, into)) return { ok: false, error: 'This suggestion no longer exists.' }
  const result = await mergeEntities(s, { kind: 'account', fromId: from, intoId: into })
  if (result.ok) {
    merged.set(result.seq!, [from, into])
    await republish(s, [from, into])
  }
  return result
}

/** Merges made from a suggestion in this session: the only ones this surface may undo. */
const merged = new Map<number, [string, string]>()

export async function undoMerge(s: Settings, seq: number): Promise<{ ok: boolean; error?: string }> {
  const pair = merged.get(seq)
  if (!pair) return { ok: false, error: 'This merge can no longer be undone here. Use the record page in Métis.' }
  const result = await unmergeEntities(s, { targetSeq: seq })
  if (result.ok) {
    merged.delete(seq)
    await republish(s, pair)
  }
  return result
}

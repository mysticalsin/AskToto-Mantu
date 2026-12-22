/**
 * "Northwind" and "Northwind Inc." are one company. Only a legal form at the END of a name is ignored, and only
 * while a name remains: every other word keeps two names apart.
 */
import { slugify } from './entity-values'
import type { EntityKind } from '@shared/brain'

// Any casing. Dots are removed before the test, so "S.A.R.L." and "L.L.C." match too.
const SUFFIXES = new Set(['inc', 'ltd', 'llc', 'sarl', 'gmbh', 'pty', 'plc', 'corp', 'co'])
// These are ordinary words in other casings ("Spa", "Sa", "Ag"): only the written legal form counts.
const EXACT_SUFFIXES = new Set(['SA', 'SAS', 'AG', 'BV', 'NV', 'SL', 'SpA', 'SPA'])

function isLegalSuffix(token: string): boolean {
  const bare = token.replace(/\./g, '')
  if (SUFFIXES.has(bare.toLowerCase()) || EXACT_SUFFIXES.has(bare)) return true
  return token.includes('.') && EXACT_SUFFIXES.has(bare.toUpperCase())
}

export function withoutLegalSuffix(name: string): string {
  const tokens = name.split(/[\s,]+/).filter(Boolean)
  // "Ferro & Co" is a name, not "Ferro &" plus a legal form.
  while (tokens.length > 1 && isLegalSuffix(tokens.at(-1)!) && !/^(&|and|et)$/i.test(tokens.at(-2)!)) tokens.pop()
  return tokens.join(' ')
}

export const companyKey = (name: string): string => slugify(withoutLegalSuffix(name))

export const sameCompany = (a: string, b: string): boolean => companyKey(a) === companyKey(b)

/** The account id a name belongs to. An exact alias (where a human correction lives) always wins. */
export function resolveAccountSlug(
  aliasMap: Map<string, { kind: EntityKind; id: string; displayName: string }> | undefined,
  name: string
): string {
  const key = companyKey(name)
  for (const slug of [slugify(name), key]) {
    const hit = aliasMap?.get(slug)
    if (hit?.kind === 'account') return hit.id
  }
  for (const hit of aliasMap?.values() ?? []) {
    if (hit.kind === 'account' && companyKey(hit.displayName) === key) return hit.id
  }
  return slugify(name)
}

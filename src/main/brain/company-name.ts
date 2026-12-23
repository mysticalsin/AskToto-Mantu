/**
 * When two written names are certainly one company: the same letters, digits and `& + #`, in any script, and the same
 * legal form in any spelling. A different or missing form is only ever a suggestion for a person to decide.
 */
import { createHash } from 'node:crypto'
import type { EntityKind, MeetingExtraction } from '@shared/brain'
import { slugify } from './entity-values'

const FORMS: Record<string, string> = {
  inc: 'inc',
  incorporated: 'inc',
  ltd: 'ltd',
  limited: 'ltd',
  corp: 'corp',
  corporation: 'corp',
  co: 'co',
  company: 'co'
}
for (const form of ['llc', 'sa', 'sas', 'sarl', 'gmbh', 'ag', 'bv', 'nv', 'spa', 'sl', 'pty', 'plc']) FORMS[form] = form

function parse(name: string): { base: string; form: string } {
  const tokens = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // Latin accents only: other scripts' marks are part of the letter.
    .normalize('NFC')
    .toLowerCase()
    .split(/[\s,]+/)
    .map((t) => t.replace(/\./g, ''))
    .filter(Boolean)
  const forms: string[] = []
  // "Ferro & Co" is a name, not "Ferro &" plus a legal form.
  while (tokens.length > 1 && Object.hasOwn(FORMS, tokens.at(-1)!) && !/^(&|and|et)$/.test(tokens.at(-2)!))
    forms.unshift(FORMS[tokens.pop()!]!)
  // & + # tell companies apart (AT&T / ATT, C# Labs / C Labs); other punctuation does not.
  const base = tokens.join('').replace(/[^\p{L}\p{N}\p{M}&+#]+/gu, '')
  return { base: base || name, form: forms.join(' ') }
}

export const companyBase = (name: string): string => parse(name).base
export function companyKey(name: string): string {
  const { base, form } = parse(name)
  return `${base}|${form}`
}
export const sameCompany = (a: string, b: string): boolean => companyKey(a) === companyKey(b)

/** True when the file-name slug drops letters of this name, so two companies could land on one slug. */
const losesLetters = (name: string): boolean => /[^a-z0-9]/.test(companyBase(name))

/** The alias rewrite matches on slugs, so a name whose slug loses letters is put back as it was heard. */
export function keepScripts(x: MeetingExtraction, rewrite: () => void): void {
  const said = x.account?.name
  rewrite()
  if (!said || !x.account || sameCompany(said, x.account.name)) return
  if (losesLetters(said) || losesLetters(x.account.name)) x.account.name = said
}

interface Named {
  name: string
  aliases: string[]
}

/** The account id a name belongs to. A person's own rename or merge (an alias) always wins. */
export function resolveAccountSlug(
  aliasMap: Map<string, { kind: EntityKind; id: string; displayName: string }> | undefined,
  name: string,
  store: { ids: () => string[]; read: (id: string) => Named | null }
): string {
  const slug = slugify(name)
  const key = companyKey(name)
  const owns = (id: string): boolean => {
    const a = store.read(id)
    return !!a && [a.name, ...a.aliases].some((n) => companyKey(n) === key)
  }
  if (!losesLetters(name)) {
    const hit = aliasMap?.get(slug)
    if (hit?.kind === 'account') {
      const held = store.read(hit.id)
      if (!held || !losesLetters(held.name) || owns(hit.id)) return hit.id
    }
  }
  const same = store.ids().find(owns)
  if (same) return same
  const held = store.read(slug)
  if (!held || !(losesLetters(name) || losesLetters(held.name))) return slug
  return `${slug}-${createHash('sha256').update(key).digest('hex').slice(0, 8)}`
}

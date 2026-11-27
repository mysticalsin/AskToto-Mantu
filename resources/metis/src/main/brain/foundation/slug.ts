/** Lowercase hyphenated slug. Accents fold so "Adèle" and "Adele" share a page. */
export function slugifyConcept(name: string): string {
  const folded = name.normalize('NFD').replace(/\p{M}/gu, '')
  return folded
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function meetingFileName(date: string, title: string): string {
  return `${date}-${slugifyConcept(title)}.md`
}

export function decisionFileName(date: string, title: string): string {
  return `${date.slice(0, 7)}-${slugifyConcept(title)}.md`
}

export const DATE = /^\d{4}-\d{2}-\d{2}$/
export const SLUG_FILE = /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/
export const MEETING_FILE = /^\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/
export const DECISION_FILE = /^\d{4}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/

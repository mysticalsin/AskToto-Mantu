/** English or French, from the words used. The coach writes in the language being spoken, not the system's. */
export type CoachLang = 'en' | 'fr'

const words = (list: string): ReadonlySet<string> => new Set(list.split(' '))

// Common words that exist in one of the two languages only.
const FR = words(
  'le la les des une est sont vous nous ils elles je tu il elle pas pour avec dans sur mais que qui quoi ce cette ces ' +
    'au aux du de et ou très bien merci oui non donc alors votre notre leur quand comment pourquoi avant après ' +
    'c d j l n qu'
)
const EN = words(
  'the is are you we they i he she not for with in on but that what who this these of and or very thanks yes so then ' +
    'your our their when how why before after it have has will would can do does'
)

function score(text: string): { fr: number; en: number } {
  let fr = 0
  let en = 0
  for (const word of text.toLowerCase().match(/\p{L}+/gu) ?? []) {
    if (FR.has(word)) fr += 1
    if (EN.has(word)) en += 1
  }
  return { fr, en }
}

/** The language of the meeting from its newest lines, oldest first. Ties and no words read as English. */
export function meetingLang(texts: readonly string[]): CoachLang {
  const { fr, en } = score(texts.slice(-6).join(' '))
  return fr > en ? 'fr' : 'en'
}

/** True only when a short line is clearly in the other language: two of its words and none of the expected one. */
export function clearlyNot(lang: CoachLang, text: string): boolean {
  const found = score(text)
  const other = lang === 'fr' ? found.en : found.fr
  const own = lang === 'fr' ? found.fr : found.en
  return own === 0 && other >= 2
}

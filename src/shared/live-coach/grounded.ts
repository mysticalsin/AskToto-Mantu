/**
 * What code can check about a line the model wrote: it is short, and every number, date word and name in it was said,
 * noted or set as the goal. A cheap model invents a plausible weekday; the person would repeat it to a client.
 */
export const SAY_MAX_WORDS = 16

const wordsOf = (text: string): string[] => text.toLowerCase().match(/\p{L}+/gu) ?? []

export const sayWordCount = (say: string): number => say.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length

/** Spoken forms that mean the same value, English and French. "one", "un" and "une" are articles as often as numbers. */
const VALUES: readonly string[] = [
  'two deux',
  'three trois',
  'four quatre',
  'five cinq',
  'six',
  'seven sept',
  'eight huit',
  'nine neuf',
  'ten dix',
  'eleven onze',
  'twelve douze',
  'thirteen treize',
  'fourteen quatorze',
  'fifteen quinze',
  'sixteen seize',
  'seventeen',
  'eighteen',
  'nineteen',
  'billion milliard milliards',
  'dozen douzaine',
  'twenty vingt',
  'thirty trente',
  'forty quarante',
  'fifty cinquante',
  'sixty soixante',
  'seventy',
  'eighty',
  'ninety',
  'hundred cent',
  'thousand mille',
  'million millions',
  'half moitié',
  'monday lundi',
  'tuesday mardi',
  'wednesday mercredi',
  'thursday jeudi',
  'friday vendredi',
  'saturday samedi',
  'sunday dimanche',
  'january janvier',
  'february février',
  'march mars',
  'april avril',
  'june juin',
  'july juillet',
  'august août',
  'september septembre',
  'october octobre',
  'november novembre',
  'december décembre',
  'tomorrow demain',
  'today aujourd',
  'tonight',
  'yesterday hier'
]
const VALUE_OF: ReadonlyMap<string, number> = new Map(
  VALUES.flatMap((forms, value) => forms.split(' ').map((form): [string, number] => [form, value]))
)
const valuesIn = (text: string): Set<number> => new Set(wordsOf(text).flatMap((word) => VALUE_OF.get(word) ?? []))

/** Words that start a spoken sentence with a capital without naming anyone. */
const NOT_A_NAME = new Set(
  (
    'i yes no okay ok sure great thanks fair understood got so and but also absolutely totally right good noted ' +
    'honestly first then now well oui non accord merci bien très parfait alors donc et mais super ' +
    'roi cfo cto ceo kpi sla poc it hr rh dsi crm'
  ).split(' ')
)

/** Capitalised words that are not merely the first word of a sentence, plus a name called out ahead of a comma. */
function namesIn(text: string): string[] {
  const found: string[] = []
  for (const sentence of text.split(/(?<=[.!?:])\s+/)) {
    const tokens = sentence.split(/[\s'’]+/).filter(Boolean)
    tokens.forEach((token, index) => {
      const word = token.replace(/^[^\p{L}]+|[^\p{L}-]+$/gu, '')
      const lower = word.toLowerCase()
      // A capitalised weekday, month or number is a date word, judged by value, not a person.
      if (!/^\p{Lu}/u.test(word) || NOT_A_NAME.has(lower) || VALUE_OF.has(lower)) return
      if (index > 0 || token.endsWith(',')) found.push(word.toLowerCase())
    })
  }
  return found
}

/** Words that say how someone feels, English and French. "Happy to help" is an offer, not a feeling. */
const FEELING =
  /(?<!\p{L})(?:frustrat\p{L}*|angry|anxious|nervous|bored|distracted|inattentive|stressed|upset|fearful|annoyed|confused|sad|happy(?! to)|unhappy|irritated|hesitant|uncomfortable|worried|excited|en col[eè]re|frustr[eé]e?s?|stress[eé]e?s?|distraite?s?|ennuy[eé]e?s?|nerveux|nerveuse|anxieux|anxieuse|inqui[eè]te?s?)(?!\p{L})/giu
/** Reading a mood off someone is a guess whatever word follows. */
const READS_A_MOOD = /(?<!\p{L})(?:you (?:seem|sound|look)|vous (?:semblez|paraissez|avez l['’]air))(?!\p{L})/iu

/** True when `written` says how someone feels and nobody said so. */
function infersFeeling(written: string, known: string): boolean {
  if (READS_A_MOOD.test(written)) return true
  const said = new Set(wordsOf(known))
  return (written.match(FEELING) ?? []).some((found) => !wordsOf(found).every((word) => said.has(word)))
}

/**
 * True when `written` names a value, date word, person or feeling that `known` never does. Digits are checked by the caller.
 * A French number or weekday answers an English one and the reverse, so a mixed call is not punished.
 * `title` is the name of the source the line cites: the line may repeat it and use its names, but a date word or
 * number in a title ("Friday sync") was promised by nobody.
 */
export function addsUnsaidDetail(written: string, known: string, title = ''): boolean {
  const values = valuesIn(known)
  const beyondTitle = title ? written.toLowerCase().split(title.toLowerCase()).join(' ') : written
  for (const value of valuesIn(beyondTitle)) if (!values.has(value)) return true
  if (infersFeeling(written, known)) return true
  const hay = new Set(wordsOf(`${known}\n${title}`))
  return namesIn(written).some((name) => !wordsOf(name).every((part) => hay.has(part)))
}

const DAY = 'monday|tuesday|wednesday|thursday|friday|saturday|sunday'
const JOUR = 'lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche'
const DUE = new RegExp(
  `\\b(?:today|tonight|tomorrow|this (?:morning|afternoon|evening|week)|end of (?:the )?(?:day|week|month)|` +
    `next (?:week|month)|${DAY}|${JOUR}|demain|ce (?:soir|matin)|cet après-midi|cette semaine|` +
    `la semaine prochaine)\\b|\\baujourd['’]hui\\b|\\bby the \\d{1,2}|\\bon the \\d{1,2}|\\bavant le \\d{1,2}`,
  'i'
)

/** Whether a promise already says when: then nobody needs to be asked for a date. */
export const saysWhen = (text: string): boolean => DUE.test(text)

export const duePhrase = (text: string): string | null => DUE.exec(text)?.[0] ?? null

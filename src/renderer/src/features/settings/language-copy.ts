/**
 * The sentence under "Write meeting summaries in". It follows the same chain as the prompt builder
 * (`languageDirective` in src/main/personas.ts): the summary language, else the answers language, else the
 * language spoken in the meeting. "auto" and "same" both mean "not set".
 */
function chosen(value: string | undefined): string | null {
  const v = (value ?? '').trim()
  return v && v.toLowerCase() !== 'auto' && v.toLowerCase() !== 'same' ? v : null
}

export function summaryLanguageLine(summaryLanguage: string | undefined, outputLanguage: string | undefined): string {
  const summary = chosen(summaryLanguage)
  if (summary) return `Summaries are written in ${summary}.`
  const answers = chosen(outputLanguage)
  if (answers) return `Summaries are written in ${answers}, like your answers.`
  return 'Summaries are written in the language spoken in the meeting.'
}

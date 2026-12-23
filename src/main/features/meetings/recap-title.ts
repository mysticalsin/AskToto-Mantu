import { parseRecapMarkdown } from '../../transcripts-recap'
import { setMeetingField, type MeetingDocument } from './meeting-document'
import { cleanTitle, yamlSafeTitle } from './transcript-document-format'

/** True for a title made of the meeting's own first words (or of nothing but its mode): a placeholder. */
export function titleTakenFromSpeech(title: string, mode: string, lines: readonly { text: string }[]): boolean {
  const quote = title.replace(/…$/, '')
  return title === `${mode} meeting` || lines.some((line) => line.text.includes(quote))
}

/**
 * The meeting is saved before its summary exists, so a meeting with no invite is first named by what was said.
 * Such a file is marked, and the generated summary's title replaces the placeholder once.
 */
export function retitledFromSummary(doc: MeetingDocument, recap: string): MeetingDocument
export function retitledFromSummary(doc: MeetingDocument | null, recap: string): MeetingDocument | null
export function retitledFromSummary(doc: MeetingDocument | null, recap: string): MeetingDocument | null {
  if (!doc?.lines.includes('title_from: speech')) return doc
  const title = cleanTitle(parseRecapMarkdown(recap).title24)
  if (!title) return doc
  const titled = setMeetingField(setMeetingField(doc, 'title_from', null), 'title', `"${yamlSafeTitle(title)}"`)
  return { ...titled, body: titled.body.replace(/^#(?!#).*$/m, () => `# ${title}`) }
}

/** A title the person typed: it is theirs, so no later summary replaces it. The codec writes the value verbatim,
 *  so `$&`-style sequences are never read as a replacement pattern. */
export function setPersonTitle(doc: MeetingDocument, title: string): MeetingDocument {
  return setMeetingField(setMeetingField(doc, 'title_from', null), 'title', `"${yamlSafeTitle(title)}"`)
}

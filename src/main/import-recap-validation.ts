import type { StreamCompletion } from './llm/shared'
import { extractNumerals } from '@shared/grounding'

type RecapSection = { heading: string; body: string }
type LocalRecapProblem = 'invalid_completion' | 'invalid_format' | 'template_echo'
type ImportedRecapProblem = Exclude<LocalRecapProblem, 'invalid_completion'> | 'unsupported_number' | 'unsupported_quote'

const normalized = (text: string): string => text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
const QUOTE_HEADINGS = new Set(['notable quotes', 'quotes', 'citations', 'zitate', 'citas', 'citazioni', 'citações'])
const NO_QUOTE_MARKERS = new Set([
  'none', 'no quotes', 'no notable quotes', 'no direct quotes', 'n a',
  'aucune', 'aucun', 'aucune citation', 'pas de citation',
  'keine', 'keine zitate', 'ninguna', 'sin citas',
  'nessuna', 'nessuna citazione', 'nenhuma', 'sem citações',
  'なし', '没有', '無', 'нет'
])

/** Top-level H2 sections only: code examples cannot satisfy the recap contract. */
function sections(markdown: string): RecapSection[] {
  const result: RecapSection[] = []
  let fence: { marker: string; length: number } | undefined
  for (const line of markdown.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (marker && marker[1][0] === fence.marker && marker[1].length >= fence.length && !marker[2].trim()) {
        fence = undefined
        continue
      }
    } else if (marker && (marker[1][0] !== '`' || !marker[2].includes('`'))) {
      // CommonMark 4.5: backtick info strings cannot themselves contain backticks. Fence delimiters
      // are syntax, not content: an empty fenced block must not make a recap section nonempty.
      fence = { marker: marker[1][0], length: marker[1].length }
      continue
    } else {
      const heading = /^ {0,3}##[\t ]+(.+?)(?:[\t ]+#+)?[\t ]*$/.exec(line)
      if (heading) {
        const colon = heading[1].search(/[:：]/)
        result.push({
          heading: normalized(colon < 0 ? heading[1] : heading[1].slice(0, colon)),
          body: colon < 0 ? '' : heading[1].slice(colon + 1).trim()
        })
        continue
      }
    }
    if (result.length) result[result.length - 1].body += `\n${line}`
  }
  return result
}

/**
 * Structural containment, not a factual judge. A normally stopped local response can still be
 * unrelated or omit most sections. Keep such output out of the complete-recap persistence path.
 * Translated headings and additional sections are allowed; facts/owners still need semantic QA.
 */
export function localImportRecapProblem(
  text: string,
  completion: StreamCompletion | undefined,
  systemPrefix: string,
  transcript: string
): LocalRecapProblem | null {
  if (completion?.status !== 'complete' || completion.reason !== 'stop') return 'invalid_completion'
  return structuredRecapProblem(text, systemPrefix, transcript)
}

function structuredRecapProblem(text: string, systemPrefix: string, transcript: string): 'invalid_format' | 'template_echo' | null {
  const declared = sections(systemPrefix)
  const actual = sections(text)
  if (!declared.length || actual.length < declared.length ||
    actual.some((section) => !section.heading || !section.body.trim()) ||
    new Set(actual.map((section) => section.heading)).size !== actual.length) return 'invalid_format'

  const input = normalized(transcript)
  const output = actual.map((section) => normalized(section.body))
  for (const section of declared) {
    // The contract puts each instruction on its heading line. Do not include the prompt's final
    // global directive in the last section's instruction, or legitimate quotes in the transcript.
    const instruction = normalized(section.body.split('\n')[0])
    if (instruction && !input.includes(instruction) && output.some((body) => body.includes(instruction))) {
      return 'template_echo'
    }
  }
  return null
}

/**
 * Completion is a provider transport signal, not proof that a recap is usable or truthful. This
 * deterministic gate catches unsupported stated numbers and direct quotes before the import job writes
 * `recap_status: complete`. It does not claim to validate paraphrases, decisions, or inferred attribution.
 * `spokenTranscript` must contain only ASR speech, never the generated recap or speaker-label metadata.
 */
export function importedRecapProblem(
  text: string,
  systemPrefix: string,
  spokenTranscript: string,
  speakerLabels: ReadonlyArray<string | undefined> = []
): ImportedRecapProblem | null {
  const structure = structuredRecapProblem(text, systemPrefix, spokenTranscript)
  if (structure) return structure
  const actual = sections(text)
  const declared = sections(systemPrefix)
  const quoteIndex = declared.length - 1
  // The model may translate headings, but the prompt's section order is fixed. An inserted/reordered
  // section can otherwise move unquoted quotes away from the only section we verify line by line.
  if (actual.length !== declared.length ||
    actual.slice(0, quoteIndex).some((section) => QUOTE_HEADINGS.has(section.heading)) ||
    actual.some((section, index) => declared.some((expected, expectedIndex) => expected.heading === section.heading && expectedIndex !== index))) {
    return 'invalid_format'
  }
  const claimed = actual.map((section) => section.body.replace(/^\s*(?:[-*+] |\d+[.)] )/gm, '')).join('\n')
  // Reject obvious skeleton/template output, but do not reject legitimate "None" sections: the prompt
  // explicitly asks for them where no decision or next step was recorded.
  if (actual.some((section) => /^(?:todo|tbd|placeholder|a synthetic note|content for\s+.+|body for\s+.+)[.!\s]*$/i.test(section.body.trim()))) {
    return 'invalid_format'
  }

  // ASR commonly spells currency names while the recap uses symbols. Normalize only those words for
  // verification; the original speech sent to the model and saved to disk is unchanged.
  const numericSpeech = spokenTranscript
    .replace(/\bdollars?\b/giu, 'USD')
    .replace(/\beuros?\b/giu, 'EUR')
    .replace(/\bpounds?\b/giu, 'GBP')
  const spokenNumbers = extractNumerals(numericSpeech)
  // Diarization IDs are metadata, not claims made by the meeting. The summary is allowed to say
  // "Speaker 1" even though the spoken transcript contains no number one.
  const claimWithoutLabels = [...new Set(speakerLabels)].reduce<string>((body, label) => {
    const trimmed = label?.trim()
    if (!trimmed || !extractNumerals(trimmed).length) return body
    return body.replace(new RegExp(trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu'), ' ')
  }, claimed)
  for (const claim of extractNumerals(claimWithoutLabels)) {
    const supported = spokenNumbers.some((said) => {
      const scale = Math.max(Math.abs(claim.value), Math.abs(said.value), 1)
      return Math.abs(claim.value - said.value) <= 1e-9 * scale &&
        (claim.unit === null || claim.unit === said.unit)
    })
    if (!supported) return 'unsupported_number'
  }

  // A quote must be contiguous speech, with only punctuation/case/spacing differences. Adjacent ASR
  // chunks from the same identified speaker can form one quote, but different/unknown speakers cannot.
  const speechLines: Array<{ words: string; speaker: string }> = []
  let previousSpeaker = ''
  for (const [index, line] of spokenTranscript.split(/\r?\n/).entries()) {
    const speaker = speakerLabels[index]?.trim() || ''
    const words = wordTokens(line)
    if (speaker && speaker === previousSpeaker && speechLines.length) {
      speechLines[speechLines.length - 1].words += ` ${words}`
    } else {
      speechLines.push({ words, speaker })
    }
    previousSpeaker = speaker
  }
  const said = (quote: string, speaker?: string): boolean => {
    const words = wordTokens(quote)
    return !!words && speechLines.some((line) =>
      (!speaker || line.speaker === speaker) && ` ${line.words} `.includes(` ${words} `))
  }
  const knownSpeakers = new Set(speakerLabels.map((speaker) => speaker?.trim()).filter((speaker): speaker is string => !!speaker))
  for (const line of claimed.split(/\r?\n/u)) {
    for (const match of line.matchAll(/"([^"\n]+)"|“([^”\n]+)”|«([^»\n]+)»/gu)) {
      const before = line.slice(0, match.index).trim()
      const after = line.slice(match.index + match[0].length).trim()
      const prefix = /^([^:：]{1,50})[:：]\s*$/u.exec(before)?.[1]?.trim()
      const byline = /^[—–-]\s*(.{1,50}?)\s*[.!?]?$/u.exec(after)?.[1]?.trim()
      const prefixSpeaker = prefix && knownSpeakers.has(prefix) ? prefix : undefined
      const bylineSpeaker = byline && knownSpeakers.has(byline) ? byline : undefined
      if (prefixSpeaker && bylineSpeaker && prefixSpeaker !== bylineSpeaker) return 'unsupported_quote'
      if (!said(match[1] || match[2] || match[3], prefixSpeaker || bylineSpeaker)) return 'unsupported_quote'
    }
  }
  // The requested last section is verbatim quotes, including when the model omits quotation marks.
  // Only explicit absence markers may bypass speech alignment; length or an unmatched opening quote
  // is never evidence that a line is safe.
  const quoteSection = actual[quoteIndex]
  for (const rawLine of quoteSection.body.split(/\r?\n/)) {
    let line = rawLine.trim().replace(/^(?:[-*+] |\d+[.)] )/, '')
    let attributedSpeaker: string | undefined
    const prefix = /^([^:：]{1,50})[:：]\s*(.+)$/u.exec(line)
    if (prefix && knownSpeakers.has(prefix[1].trim())) {
      attributedSpeaker = prefix[1].trim()
      line = prefix[2]
    }
    if (!line || (!/["“”«»]/u.test(line) && NO_QUOTE_MARKERS.has(wordTokens(line)))) continue
    // The whole line must be a balanced quotation before the global balanced-quote check above can
    // stand in for line alignment. A dangling opening mark or extra unquoted claim still gets checked.
    const quotedLine = /^(?:"([^"\n]+)"|“([^”\n]+)”|«([^»\n]+)»)(?:\s*[—–-]\s*(.+))?$/u.exec(line)
    if (quotedLine) {
      const byline = quotedLine[4]?.trim()
      if (byline && (!knownSpeakers.has(byline) || (attributedSpeaker && attributedSpeaker !== byline))) return 'unsupported_quote'
      if (!said(quotedLine[1] || quotedLine[2] || quotedLine[3], attributedSpeaker || byline)) return 'unsupported_quote'
      continue
    }
    if (!said(line, attributedSpeaker)) return 'unsupported_quote'
  }
  return null
}

function wordTokens(text: string): string {
  return (text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).join(' ')
}

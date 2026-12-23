/**
 * Mantu approved Recording & Consent Notifications for Métis AI Notetaker.
 *
 * Rules:
 * - Always render English first, followed by the user's selected local language (FR, ES, or PT)
 *   when a non-English supported language is chosen in Métis (or detected from the OS locale on "auto").
 * - Detect participant objections in ALL four supported languages regardless of the manager's setting.
 * - Ignore our own consent notice text so posting/reading it never self-triggers an objection stop.
 */

export type ConsentNoticeLocale = 'en' | 'fr' | 'es' | 'pt'

export const SUPPORTED_CONSENT_LOCALES: readonly ConsentNoticeLocale[] = ['en', 'fr', 'es', 'pt'] as const

export interface RecordingConsentCopy {
  readonly locale: ConsentNoticeLocale
  readonly heading: string
  readonly lead: string
  readonly body: string
  readonly consentPrompt: string
  readonly objectionPhrase: string
  readonly stopPromise: string
  readonly stoppedNotice: string
}

export const RECORDING_CONSENT_COPY: Record<ConsentNoticeLocale, RecordingConsentCopy> = {
  en: {
    locale: 'en',
    heading: 'ENGLISH',
    lead: "Métis is Mantu's AI Notetaker.",
    body: 'This meeting is being recorded by Métis to capture key discussions, prepare accurate meeting notes, support service quality, and ensure follow-up actions are properly documented.',
    consentPrompt:
      'Your consent matters. If you do not agree to being recorded, please reply "I do not consent" in the meeting chat.',
    objectionPhrase: 'I do not consent',
    stopPromise: 'If even one participant objects, Métis will immediately stop recording.',
    stoppedNotice: 'Métis has stopped recording because a participant did not consent.'
  },
  fr: {
    locale: 'fr',
    heading: 'FRANÇAIS',
    lead: "Métis est l'assistant de prise de notes IA de Mantu.",
    body: 'Cette réunion est enregistrée par Métis afin de capturer les points clés des discussions, de préparer des comptes rendus précis, de soutenir la qualité du service et de documenter les actions de suivi.',
    consentPrompt:
      "Votre consentement est important. Si vous ne consentez pas à l'enregistrement, veuillez répondre « Je ne consens pas » dans la conversation.",
    objectionPhrase: 'Je ne consens pas',
    stopPromise: "Si un seul participant s'y oppose, Métis interrompra immédiatement l'enregistrement.",
    stoppedNotice: "Métis a arrêté l'enregistrement, car un participant n'a pas donné son consentement."
  },
  es: {
    locale: 'es',
    heading: 'ESPAÑOL',
    lead: 'Métis es el asistente de toma de notas con IA de Mantu.',
    body: 'Esta reunión está siendo grabada por Métis para registrar los puntos clave de las conversaciones, preparar notas precisas, garantizar la calidad del servicio y documentar correctamente las acciones de seguimiento.',
    consentPrompt:
      'Tu consentimiento es importante. Si no estás de acuerdo con la grabación, responde « No doy mi consentimiento » en el chat de la reunión.',
    objectionPhrase: 'No doy mi consentimiento',
    stopPromise: 'Si un solo participante se opone, Métis detendrá inmediatamente la grabación.',
    stoppedNotice: 'Métis ha detenido la grabación porque un participante no dio su consentimiento.'
  },
  pt: {
    locale: 'pt',
    heading: 'PORTUGUÊS',
    lead: 'Métis é o assistente de anotações com IA da Mantu.',
    body: 'Esta reunião está sendo gravada pelo Métis para registrar os principais pontos discutidos, preparar atas precisas, garantir a qualidade do serviço e documentar adequadamente as ações de acompanhamento.',
    consentPrompt:
      'Seu consentimento é importante. Caso não concorde com a gravação, responda "Não dou meu consentimento" no chat da reunião.',
    objectionPhrase: 'Não dou meu consentimento',
    stopPromise: 'Se apenas um participante se opuser, o Métis interromperá imediatamente a gravação.',
    stoppedNotice: 'O Métis interrompeu a gravação porque um participante não consentiu.'
  }
}

const LANGUAGE_TOKEN_TO_LOCALE: Readonly<Record<string, ConsentNoticeLocale>> = {
  en: 'en',
  english: 'en',
  fr: 'fr',
  french: 'fr',
  francais: 'fr',
  es: 'es',
  spanish: 'es',
  espanol: 'es',
  pt: 'pt',
  portuguese: 'pt',
  portugues: 'pt'
}

function lookupConsentLocale(token: string): ConsentNoticeLocale | null {
  return Object.prototype.hasOwnProperty.call(LANGUAGE_TOKEN_TO_LOCALE, token) ? LANGUAGE_TOKEN_TO_LOCALE[token] : null
}

function parseSupportedLocale(raw?: string | null): ConsentNoticeLocale | null {
  if (!raw || typeof raw !== 'string') return null
  const normalized = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
  if (!normalized || normalized === 'auto') return null
  const direct = lookupConsentLocale(normalized)
  if (direct) return direct
  const base = normalized.split(/[-_\s(]/)[0]
  return lookupConsentLocale(base)
}

/**
 * The notice is read by the people in the meeting: the spoken language decides, then a non-English answer
 * language. Null leaves it to the system locale.
 */
export function consentNoticeLanguage(spoken?: string | null, answers?: string | null): string | null {
  return parseSupportedLocale(spoken) ?? (parseSupportedLocale(answers) === 'en' ? null : parseSupportedLocale(answers))
}

/**
 * Always returns English first, plus the local supported language (FR, ES, or PT)
 * based on the user's Métis language selection (falling back to systemLocale when "auto").
 */
export function resolveConsentLocales(
  userLanguage?: string | null,
  systemLocale?: string | null
): ConsentNoticeLocale[] {
  const chosen = parseSupportedLocale(userLanguage) ?? parseSupportedLocale(systemLocale)
  if (!chosen || chosen === 'en') return ['en']
  return ['en', chosen]
}

const HTML_ESCAPE: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => HTML_ESCAPE[ch] ?? ch)
}

export interface FormattedRecordingNotice {
  readonly locales: ConsentNoticeLocale[]
  readonly sections: readonly RecordingConsentCopy[]
  readonly text: string
  readonly html: string
}

/**
 * Build the recording consent notification in English first, plus the user's local language.
 */
export function formatRecordingConsentNotice(
  userLanguage?: string | null,
  systemLocale?: string | null
): FormattedRecordingNotice {
  const locales = resolveConsentLocales(userLanguage, systemLocale)
  const sections = locales.map((loc) => RECORDING_CONSENT_COPY[loc])
  const multi = sections.length > 1

  const text = sections
    .map((sec) => {
      const header = multi ? `${sec.heading}\n` : ''
      return `${header}${sec.lead}\n\n${sec.body}\n\n${sec.consentPrompt}\n\n${sec.stopPromise}`
    })
    .join('\n\n---\n\n')

  const html = sections
    .map((sec) => {
      const header = multi ? `<p><strong>${escapeHtml(sec.heading)}</strong></p>` : ''
      return (
        header +
        `<p><strong>${escapeHtml(sec.lead)}</strong></p>` +
        `<p>${escapeHtml(sec.body)}</p>` +
        `<p>${escapeHtml(sec.consentPrompt)}</p>` +
        `<p><strong>${escapeHtml(sec.stopPromise)}</strong></p>`
      )
    })
    .join('<hr/>')

  return { locales, sections, text, html }
}

export interface FormattedStoppedNotice {
  readonly locales: ConsentNoticeLocale[]
  readonly lines: readonly { locale: ConsentNoticeLocale; heading: string; text: string }[]
  readonly text: string
  readonly html: string
}

/**
 * Build the recording-stopped notification (displayed ONLY after recording has successfully stopped).
 */
export function formatRecordingStoppedNotice(
  userLanguage?: string | null,
  systemLocale?: string | null
): FormattedStoppedNotice {
  const locales = resolveConsentLocales(userLanguage, systemLocale)
  const lines = locales.map((loc) => ({
    locale: loc,
    heading: RECORDING_CONSENT_COPY[loc].heading,
    text: RECORDING_CONSENT_COPY[loc].stoppedNotice
  }))
  const multi = lines.length > 1

  const text = lines.map((line) => (multi ? `${line.heading}: ${line.text}` : line.text)).join('\n')
  const html = lines
    .map((line) =>
      multi
        ? `<p><strong>${escapeHtml(line.heading)}:</strong> <strong>${escapeHtml(line.text)}</strong></p>`
        : `<p><strong>${escapeHtml(line.text)}</strong></p>`
    )
    .join('')

  return { locales, lines, text, html }
}

function normalizeForMatch(raw: string): string {
  return (
    raw
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/['’`´]/g, "'")
      .replace(/[«»""„‟]/g, ' ')
      .replace(/[^a-z0-9'\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\b(ni yo|nem eu)\b/g, (both) => (both === 'ni yo' ? 'yo tampoco' : 'eu tampouco'))
      // An answering "No," before "neither" is not the sentence's own no.
      .replace(/^(no|nao) (?=((yo|eu) )?(tampoco|tampouco)\b)/, '')
      .replace(/^(.*?)\b(tampoco|tampouco)\b ?/, (_, before: string, neither: string) =>
        // "Neither" says the no by itself, unless the sentence already has one.
        /\b(no|nao)\b/.test(before) ? before : `${before}${neither === 'tampoco' ? 'no' : 'nao'} `
      )
      .trim()
  )
}

/** Markers from our own consent/stopped notifications so they never self-trigger an objection stop. */
const SELF_NOTICE_MARKERS = [
  "metis is mantu's ai notetaker",
  'metis est l assistant de prise de notes',
  "metis est l'assistant de prise de notes",
  'metis es el asistente de toma de notas',
  'metis e o assistente de anotacoes',
  'please reply i do not consent',
  'veuillez repondre je ne consens pas',
  'responde no doy mi consentimiento',
  'responda nao dou meu consentimento',
  'metis has stopped recording because a participant did not consent',
  "metis a arrete l'enregistrement",
  'metis ha detenido la grabacion',
  'o metis interrompeu a gravacao'
] as const

const OBJECTION_PATTERNS: ReadonlyArray<{ locale: ConsentNoticeLocale; phrases: readonly string[] }> = [
  {
    locale: 'en',
    phrases: [
      'i do not consent',
      "i don't consent",
      'i dont consent',
      'do not consent',
      "don't consent",
      'i do not agree to being recorded',
      'i do not consent to being recorded',
      'i do not consent to recording'
    ]
  },
  {
    locale: 'fr',
    phrases: [
      'je ne consens pas',
      'je ne donne pas mon consentement',
      'je refuse l enregistrement',
      "je refuse l'enregistrement",
      'pas mon consentement'
    ]
  },
  {
    locale: 'es',
    phrases: [
      'no doy mi consentimiento',
      'no consiento',
      'no estoy de acuerdo con la grabacion',
      'no autorizo la grabacion'
    ]
  },
  {
    locale: 'pt',
    phrases: [
      'nao dou meu consentimento',
      'nao dou o meu consentimento',
      'nao consinto',
      'nao concordo com a gravacao',
      'nao autorizo a gravacao'
    ]
  }
]

export interface ConsentObjectionMatch {
  readonly objected: boolean
  readonly locale?: ConsentNoticeLocale
  readonly matchedPhrase?: string
}

/**
 * Detect a participant recording objection across ALL four supported languages (EN, FR, ES, PT).
 * Ignores Métis's own consent/stopped notice text to prevent self-triggering.
 */
export function detectConsentObjection(raw: string): ConsentObjectionMatch {
  if (!raw || typeof raw !== 'string') return { objected: false }
  const normalized = normalizeForMatch(raw)
  if (!normalized || normalized.length < 10) return { objected: false }
  for (const marker of SELF_NOTICE_MARKERS) {
    if (normalized.includes(marker)) return { objected: false }
  }
  for (const entry of OBJECTION_PATTERNS) {
    for (const phrase of entry.phrases) {
      if (normalized.includes(phrase)) {
        return { objected: true, locale: entry.locale, matchedPhrase: phrase }
      }
    }
  }
  return { objected: false }
}

/** Words that show a sentence is about the recording, in the four notice languages (accents removed). */
const ABOUT_RECORDING =
  /\b(record(s|ed|ing)?|transcri(pt|pts|ption|bed|bing)|notes|enregistr\w*|grab(e|a|ar|ando|acion|ada|ado)|grav(e|a|ar|ando|acao|ada|ado))\b/

/** Small words that may surround an objection that is otherwise the whole sentence. */
const LEADING_FILLER =
  /^(no|yes|sorry|i'm sorry|actually|well|so|but|and|um|uh|ok|okay|hi|hello|everyone|guys|all|personally|really|also|absolutely|just|for the record|i|we|non|desole|desolee|pardon|mais|euh|moi|nous|plus|aussi|lo siento|perdon|pero|yo|nosotros|tampoco|nao|desculpa|desculpe|mas|eu|nos|tambem) /
const TRAILING_FILLER =
  / (thanks|thank you|sorry|either|too|please|stop|stop it|please stop|at all|merci|du tout|gracias|obrigado|obrigada)$/

/** Words of the posted notice's reply instruction: the phrase beside them is the notice being read, not an answer. */
const REPLY_INSTRUCTION = /\b(meeting chat|dans la conversation|en el chat|no chat)\b/

/** True when the sentence says the objection and nothing else. */
function isWholeObjection(sentence: string): boolean {
  let rest = normalizeForMatch(sentence)
  for (;;) {
    const said = rest
    const isPhrase = OBJECTION_PATTERNS.some((entry) =>
      entry.phrases.some((phrase) => said === phrase || said === `i ${phrase}` || said === `we ${phrase}`)
    )
    if (isPhrase) return true
    rest = rest.replace(LEADING_FILLER, '').replace(TRAILING_FILLER, '')
    if (rest === said) return false
  }
}

/**
 * The same phrases heard in the call, where they are often about a clause or a price. A sentence counts when
 * it, or the sentence beside it, is about the recording, or when it is the objection and nothing else. A typed
 * reply to the posted notice keeps detectConsentObjection.
 */
export function detectSpokenConsentObjection(lines: readonly string[]): ConsentObjectionMatch {
  const sentences = lines.flatMap((line) => line.split(/[.!?\u2026\n]+/)).filter((part) => part.trim())
  for (let i = 0; i < sentences.length; i++) {
    const match = detectConsentObjection(sentences[i])
    if (!match.objected) continue
    const nearby = sentences.slice(Math.max(0, i - 1), i + 2)
    if (isWholeObjection(sentences[i])) return match
    // Our own notice read aloud is not an objection.
    if (REPLY_INSTRUCTION.test(normalizeForMatch(sentences[i]))) continue
    if (nearby.some((sentence) => ABOUT_RECORDING.test(normalizeForMatch(sentence)))) return match
  }
  return { objected: false }
}

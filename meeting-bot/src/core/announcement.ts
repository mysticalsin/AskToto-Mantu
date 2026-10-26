import { foldText } from './objection'

// Section 5.4: the chat announcement, localised. Every language embeds the stop phrase that
// objection.ts recognises, so the instruction we give is always one we honour.

export type AnnouncementLang = 'en' | 'fr' | 'pt' | 'es' | 'de'
export const ANNOUNCEMENT_LANGS: readonly AnnouncementLang[] = ['en', 'fr', 'pt', 'es', 'de']

const TEMPLATES: Record<AnnouncementLang, (host: string) => string> = {
  en: (h) =>
    `Métis notes for ${h} is recording this meeting to take notes for ${h}'s team. Notes go only to invited participants who use Métis. Type 'stop recording' and Métis will stop and delete everything.`,
  fr: (h) =>
    `Métis notes pour ${h} enregistre cette réunion pour prendre des notes pour l'équipe de ${h}. Les notes sont envoyées uniquement aux participants invités qui utilisent Métis. Écrivez « arrête l'enregistrement » et Métis s'arrêtera et supprimera tout.`,
  pt: (h) =>
    `Métis notes para ${h} está gravando esta reunião para tomar notas para a equipe de ${h}. As notas vão apenas para os participantes convidados que usam o Métis. Escreva 'pare de gravar' e o Métis vai parar e apagar tudo.`,
  es: (h) =>
    `Métis notes para ${h} está grabando esta reunión para tomar notas para el equipo de ${h}. Las notas van solo a los participantes invitados que usan Métis. Escribe 'deja de grabar' y Métis se detendrá y borrará todo.`,
  de: (h) =>
    `Métis notes für ${h} zeichnet dieses Meeting auf, um Notizen für das Team von ${h} zu erstellen. Die Notizen gehen nur an eingeladene Teilnehmer, die Métis nutzen. Schreiben Sie 'Aufnahme stoppen', dann hält Métis an und löscht alles.`
}

/** Stands in for the host name when a template is turned into a matching pattern. Letters only, so folding keeps it. */
const HOST_SENTINEL = 'zzhostzz'

const MAX_HOST_CHARS = 60

/**
 * A host name comes from a calendar or roster and is untrusted text going into a chat message. Strip control and
 * bidi characters, drop characters that chat clients treat as mentions or links, collapse whitespace, cap length.
 */
export function sanitizeHostName(raw: string): string {
  const cleaned = raw
    .normalize('NFC')
    .replace(/[\p{C}\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu, ' ')
    .replace(/[@<>`*_~|\\[\]{}]/g, '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
  const capped = Array.from(cleaned).slice(0, MAX_HOST_CHARS).join('').trim()
  return capped || 'the organiser'
}

export function normalizeLang(lang: string | undefined | null): AnnouncementLang {
  const base = (lang ?? 'en').toLowerCase().split(/[-_]/)[0]
  return (ANNOUNCEMENT_LANGS as readonly string[]).includes(base) ? (base as AnnouncementLang) : 'en'
}

export function buildAnnouncement(lang: string | undefined | null, hostName: string): string {
  return TEMPLATES[normalizeLang(lang)](sanitizeHostName(hostName))
}

/** The participant name the bot joins under. */
export function botDisplayName(hostName: string): string {
  return `Métis notes for ${sanitizeHostName(hostName)}`
}

// ---- recognising a Métis announcement (ours or another bot's) --------------------------------------------------------

const foldPlain = (input: string): string => foldText(input).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** One pattern per language: the whole template, normalised, with the host name matching any short run of words. */
const ANNOUNCEMENT_SOURCES: string[] = ANNOUNCEMENT_LANGS.map((lang) =>
  foldPlain(TEMPLATES[lang](HOST_SENTINEL)).split(HOST_SENTINEL).map(escapeRe).join('.{1,200}?')
)
const ANNOUNCEMENT_PATTERNS: RegExp[] = ANNOUNCEMENT_SOURCES.map((src) => new RegExp(src, 'u'))
const ANNOUNCEMENT_GLOBAL: RegExp[] = ANNOUNCEMENT_SOURCES.map((src) => new RegExp(src, 'gu'))

/**
 * True when `text` contains a Métis announcement for ANY host name in ANY language, after case, accent, punctuation
 * and whitespace normalisation. Two Métis bots in one meeting (one per organisation, or an old and a new holder of one
 * organisation) each read the other's announcement, which contains the stop phrase; this is how they tell it apart
 * from a person typing it.
 */
export function matchesAnnouncement(text: string): boolean {
  const folded = foldPlain(text)
  return ANNOUNCEMENT_PATTERNS.some((re) => re.test(folded))
}

/** The text with every Métis announcement cut out (normalised, so only for matching), words around it kept. */
export function stripAnnouncements(text: string): string {
  let out = foldPlain(text)
  for (const re of ANNOUNCEMENT_GLOBAL) out = out.replace(re, ' ')
  return out.replace(/\s+/g, ' ').trim()
}

/** True for the display name every Métis bot joins under ("Métis notes for <name>", or its localised form). */
export function isMetisBotName(name: string): boolean {
  return foldPlain(name).startsWith('metis notes ')
}

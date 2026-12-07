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

const DEMODESK_SPOKEN: Record<AnnouncementLang, string> = {
  en: 'This call is being recorded by Métis. Do you consent?',
  fr: 'Cet appel est enregistré par Métis. Consentez-vous ?',
  pt: 'Esta chamada está sendo gravada pelo Métis. Você consente?',
  es: 'Esta llamada está siendo grabada por Métis. ¿Das tu consentimiento?',
  de: 'Dieses Gespräch wird von Métis aufgezeichnet. Stimmen Sie zu?'
}

const DEMODESK_CHAT: Record<AnnouncementLang, (host: string) => string> = {
  en: (h) =>
    `This call is being recorded by Métis (for ${h}). Do you consent? Type 'stop recording' at any time and Métis will stop and delete everything.`,
  fr: (h) =>
    `Cet appel est enregistré par Métis (pour ${h}). Consentez-vous ? Écrivez « arrête l'enregistrement » à tout moment et Métis s'arrêtera et supprimera tout.`,
  pt: (h) =>
    `Esta chamada está sendo gravada pelo Métis (para ${h}). Você consente? Escreva 'pare de gravar' a qualquer momento e o Métis vai parar e apagar tudo.`,
  es: (h) =>
    `Esta llamada está siendo grabada por Métis (para ${h}). ¿Das tu consentimiento? Escribe 'deja de grabar' en cualquier momento y Métis se detendrá y borrará todo.`,
  de: (h) =>
    `Dieses Gespräch wird von Métis (für ${h}) aufgezeichnet. Stimmen Sie zu? Schreiben Sie jederzeit 'Aufnahme stoppen', dann hält Métis an und löscht alles.`
}

export function buildAnnouncement(lang: string | undefined | null, hostName: string): string {
  return TEMPLATES[normalizeLang(lang)](sanitizeHostName(hostName))
}

/** Demodesk-style spoken consent prompt played or read aloud when joining any meeting platform. */
export function buildDemodeskSpokenConsent(lang: string | undefined | null): string {
  return DEMODESK_SPOKEN[normalizeLang(lang)]
}

/** Demodesk-style chat consent notice asking participants explicitly for consent with the stop phrase. */
export function buildDemodeskConsentAnnouncement(lang: string | undefined | null, hostName: string): string {
  return DEMODESK_CHAT[normalizeLang(lang)](sanitizeHostName(hostName))
}

export const METIS_BOT_DISPLAY_NAME = 'Métis NoteTaker'

/** The participant name the bot joins under across Teams, Zoom, Google Meet, and other platforms. */
export function botDisplayName(_hostName?: string): string {
  return METIS_BOT_DISPLAY_NAME
}

// ---- recognising a Métis announcement (ours or another bot's) --------------------------------------------------------

const foldPlain = (input: string): string => foldText(input).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** One pattern per language for both standard and Demodesk-style announcements so bots never self-trigger. */
const ANNOUNCEMENT_SOURCES: string[] = [
  ...ANNOUNCEMENT_LANGS.map((lang) =>
    foldPlain(TEMPLATES[lang](HOST_SENTINEL)).split(HOST_SENTINEL).map(escapeRe).join('.{1,200}?')
  ),
  ...ANNOUNCEMENT_LANGS.map((lang) =>
    foldPlain(DEMODESK_CHAT[lang](HOST_SENTINEL)).split(HOST_SENTINEL).map(escapeRe).join('.{1,200}?')
  )
]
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

/** True for the display name every Métis bot joins under ("Métis NoteTaker" or legacy "Métis notes for <name>"). */
export function isMetisBotName(name: string): boolean {
  const folded = foldPlain(name)
  return folded === 'metis notetaker' || folded.startsWith('metis notetaker ') || folded.startsWith('metis notes ')
}

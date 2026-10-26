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

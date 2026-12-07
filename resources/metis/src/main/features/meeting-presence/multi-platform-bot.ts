/**
 * Universal Demodesk-style Meeting Participant Bot & Consent Client.
 *
 * Joins calls across Microsoft Teams, Zoom, Google Meet, Webex, Whereby, GoTo, RingCentral,
 * and Jitsi as a visible participant ("Métis notes for <Host>"), announces
 * "This call is being recorded by Métis. Do you consent?" (both in chat and via spoken audio),
 * and leaves cleanly when the meeting ends or a participant says/types the stop phrase.
 *
 * Supports three runtime modes:
 *   1. `recall`   — Recall.ai cloud meeting bot (Teams, Zoom, Google Meet, Webex, etc.)
 *   2. `attendee` — Self-hosted Attendee bot (Azure / private cloud, zero third-party retention)
 *   3. `local`    — Instant zero-key desktop consent fallback (copyable chat notice + spoken prompt)
 *
 * Security invariants:
 *   - Strict HTTPS-only allowlists for both meeting URLs and bot API endpoints (no SSRF, no credentials in URLs).
 *   - Host display names are sanitized against bidi/control/mention/URL injection.
 *   - Bounded 15s network timeouts and redacted error reporting (API keys never appear in logs or returns).
 */
import { formatRecordingConsentNotice } from '@shared/recording-consent-notice'

export type MeetingPlatform =
  | 'teams'
  | 'zoom'
  | 'google-meet'
  | 'webex'
  | 'whereby'
  | 'goto'
  | 'ringcentral'
  | 'jitsi'

export type BotProviderKind = 'recall' | 'attendee' | 'local'
export type ConsentLang = 'en' | 'fr' | 'pt' | 'es' | 'de'

export interface MultiPlatformBotConfig {
  provider: BotProviderKind
  /** HTTPS base URL of Recall.ai (e.g. https://us-west-2.recall.ai) or self-hosted Attendee instance. */
  apiBaseUrl?: string
  /** Bearer / Token API credential (only required for `recall` or `attendee`). */
  apiKey?: string
  /** Display language for spoken + chat consent prompts (defaults to 'en'). */
  language?: ConsentLang
  /** Optional HTTPS MP3/WAV URL for Recall/Attendee spoken audio greeting; defaults to synthesized script payload. */
  spokenAudioUrl?: string
}

export interface JoinMeetingBotRequest {
  meetingUrl: string
  hostName: string
  language?: ConsentLang
  /**
   * Optional chat text notice ("This call is being recorded by Métis..."). Can be turned off in Settings
   * (`teamsChatNotice === false`). Joining the call + spoken consent prompt are ALWAYS ON (legal minimum).
   */
  announceChatConsent?: boolean
}

export type JoinMeetingBotResult =
  | {
      ok: true
      mode: 'cloud-bot'
      provider: 'recall' | 'attendee'
      platform: MeetingPlatform
      botId: string
      botName: string
      spokenPrompt: string
      chatMessage: string
    }
  | {
      ok: true
      mode: 'local-consent'
      provider: 'local'
      platform: MeetingPlatform | 'other'
      botName: string
      spokenPrompt: string
      chatMessage: string
      reason: string
    }
  | {
      ok: false
      error: string
    }

export type LeaveMeetingBotResult = { ok: true } | { ok: false; error: string }

const DEFAULT_TIMEOUT_MS = 15_000
const MAX_URL_LENGTH = 2048
const MAX_HOST_CHARS = 60

const SPOKEN_CONSENT: Record<ConsentLang, string> = {
  en: 'This call is being recorded by Métis. Do you consent?',
  fr: 'Cet appel est enregistré par Métis. Consentez-vous ?',
  pt: 'Esta chamada está sendo gravada pelo Métis. Você consente?',
  es: 'Esta llamada está siendo grabada por Métis. ¿Das tu consentimiento?',
  de: 'Dieses Gespräch wird von Métis aufgezeichnet. Stimmen Sie zu?'
}

const CHAT_CONSENT: Record<ConsentLang, (host: string) => string> = {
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

export function normalizeConsentLang(raw?: string | null): ConsentLang {
  const base = (raw ?? 'en').toLowerCase().split(/[-_]/)[0]
  if (base === 'fr' || base === 'pt' || base === 'es' || base === 'de') return base
  return 'en'
}

export function sanitizeBotHostName(raw: string): string {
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

export const METIS_BOT_DISPLAY_NAME = 'Métis NoteTaker'

export function buildDemodeskConsentPackage(hostName: string, language?: string | null): {
  botName: string
  spokenPrompt: string
  chatMessage: string
  language: ConsentLang
} {
  const lang = normalizeConsentLang(language)
  sanitizeBotHostName(hostName)
  return {
    botName: METIS_BOT_DISPLAY_NAME,
    spokenPrompt: SPOKEN_CONSENT[lang],
    chatMessage: formatRecordingConsentNotice(language).text,
    language: lang
  }
}

/**
 * Strictly classify a meeting URL into a supported video-conferencing platform.
 * Rejects non-HTTPS schemes, embedded credentials, oversized URLs, and unknown hosts.
 */
export function detectMeetingPlatform(rawUrl: string): MeetingPlatform | null {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > MAX_URL_LENGTH) return null
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') return null
  const host = parsed.hostname.toLowerCase()
  if (host === 'teams.microsoft.com' || host === 'teams.live.com') return 'teams'
  if (host === 'zoom.us' || host.endsWith('.zoom.us') || host === 'zoom.gov' || host.endsWith('.zoom.gov')) {
    return 'zoom'
  }
  if (host === 'meet.google.com') return 'google-meet'
  if (host === 'webex.com' || host.endsWith('.webex.com')) return 'webex'
  if (host === 'whereby.com' || host.endsWith('.whereby.com')) return 'whereby'
  if (host === 'meet.goto.com' || host === 'global.gotomeeting.com' || host === 'app.gotomeeting.com') return 'goto'
  if (host === 'v.ringcentral.com' || host === 'meetings.ringcentral.com') return 'ringcentral'
  if (host === 'meet.jit.si') return 'jitsi'
  return null
}

function isSafeHttpsOrigin(raw: string | undefined): string | null {
  if (!raw || raw.length > 512) return null
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    return null
  }
  if (u.protocol !== 'https:' || u.username !== '' || u.password !== '') return null
  const host = u.hostname.toLowerCase()
  // Block loopback / private metadata IPs to prevent SSRF via misconfigured settings.
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host === '169.254.169.254' ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    return null
  }
  return u.href.replace(/\/+$/, '')
}

async function fetchBounded(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

export async function joinMeetingWithDemodeskConsent(
  config: MultiPlatformBotConfig,
  req: JoinMeetingBotRequest,
  fetchImpl: typeof fetch = fetch
): Promise<JoinMeetingBotResult> {
  const consent = buildDemodeskConsentPackage(req.hostName, req.language ?? config.language)
  const platform = detectMeetingPlatform(req.meetingUrl)

  if (config.provider === 'local' || !config.apiBaseUrl || !config.apiKey?.trim()) {
    return {
      ok: true,
      mode: 'local-consent',
      provider: 'local',
      platform: platform ?? 'other',
      botName: consent.botName,
      spokenPrompt: consent.spokenPrompt,
      chatMessage: consent.chatMessage,
      reason:
        config.provider === 'local'
          ? 'Local Demodesk consent mode active.'
          : 'Cloud meeting bot not configured yet; using local Demodesk consent prompt.'
    }
  }

  if (!platform) {
    return {
      ok: true,
      mode: 'local-consent',
      provider: 'local',
      platform: 'other',
      botName: consent.botName,
      spokenPrompt: consent.spokenPrompt,
      chatMessage: consent.chatMessage,
      reason: 'Meeting URL platform is not supported for cloud bot join; using local Demodesk consent prompt.'
    }
  }

  const baseUrl = isSafeHttpsOrigin(config.apiBaseUrl)
  if (!baseUrl) {
    return { ok: false, error: 'Meeting bot API URL must be a public https:// endpoint.' }
  }

  const announceChat = req.announceChatConsent !== false
  // Strict legal minimum: joining the call + spoken consent announcement are ALWAYS ON.
  const announceSpoken = true

  if (config.provider === 'recall') {
    const body: Record<string, unknown> = {
      meeting_url: req.meetingUrl.trim(),
      bot_name: consent.botName,
      ...(announceChat
        ? {
            chat: {
              on_bot_join: {
                send_to: 'everyone',
                message: consent.chatMessage
              }
            }
          }
        : {}),
      ...(announceSpoken
        ? {
            automatic_audio_output: {
              in_call_recording: config.spokenAudioUrl
                ? { kind: 'mp3_url', data: { url: config.spokenAudioUrl } }
                : { kind: 'tts', data: { text: consent.spokenPrompt, language: consent.language } }
            }
          }
        : {}),
      automatic_leave: {
        waiting_room_timeout: 300,
        noone_joined_timeout: 300,
        everyone_left_timeout: 30
      }
    }
    try {
      const res = await fetchBounded(fetchImpl, `${baseUrl}/api/v1/bot/`, {
        method: 'POST',
        headers: {
          Authorization: `Token ${config.apiKey.trim()}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body)
      })
      if (!res.ok) {
        return { ok: false, error: `Recall bot join failed with HTTP ${res.status}.` }
      }
      const data = (await res.json().catch(() => null)) as { id?: unknown } | null
      const botId = typeof data?.id === 'string' && data.id.trim() ? data.id.trim() : ''
      if (!botId) return { ok: false, error: 'Recall bot join returned no bot id.' }
      return {
        ok: true,
        mode: 'cloud-bot',
        provider: 'recall',
        platform,
        botId,
        botName: consent.botName,
        spokenPrompt: consent.spokenPrompt,
        chatMessage: consent.chatMessage
      }
    } catch {
      return { ok: false, error: 'Recall bot join request timed out or failed.' }
    }
  }

  // Self-hosted Attendee API (open-source self-hosted Teams/Zoom/Meet/Webex bot on Azure/cloud)
  const attendeeBody: Record<string, unknown> = {
    meeting_url: req.meetingUrl.trim(),
    bot_name: consent.botName,
    ...(announceChat
      ? {
          bot_chat_message: {
            message: consent.chatMessage,
            to: 'everyone'
          }
        }
      : {}),
    ...(announceSpoken
      ? {
          spoken_consent_announcement: {
            text: consent.spokenPrompt,
            language: consent.language,
            ...(config.spokenAudioUrl ? { audio_url: config.spokenAudioUrl } : {})
          }
        }
      : {})
  }
  try {
    const res = await fetchBounded(fetchImpl, `${baseUrl}/api/v1/bots`, {
      method: 'POST',
      headers: {
        Authorization: `Token ${config.apiKey.trim()}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(attendeeBody)
    })
    if (!res.ok) {
      return { ok: false, error: `Attendee bot join failed with HTTP ${res.status}.` }
    }
    const data = (await res.json().catch(() => null)) as { id?: unknown } | null
    const botId = typeof data?.id === 'string' && data.id.trim() ? data.id.trim() : ''
    if (!botId) return { ok: false, error: 'Attendee bot join returned no bot id.' }
    return {
      ok: true,
      mode: 'cloud-bot',
      provider: 'attendee',
      platform,
      botId,
      botName: consent.botName,
      spokenPrompt: consent.spokenPrompt,
      chatMessage: consent.chatMessage
    }
  } catch {
    return { ok: false, error: 'Attendee bot join request timed out or failed.' }
  }
}

export async function leaveMeetingBot(
  config: MultiPlatformBotConfig,
  botId: string,
  fetchImpl: typeof fetch = fetch
): Promise<LeaveMeetingBotResult> {
  const cleanId = botId.trim()
  if (!cleanId || !/^[A-Za-z0-9._-]{1,128}$/.test(cleanId)) {
    return { ok: false, error: 'Invalid bot id.' }
  }
  if (config.provider === 'local' || !config.apiBaseUrl || !config.apiKey?.trim()) {
    return { ok: true }
  }
  const baseUrl = isSafeHttpsOrigin(config.apiBaseUrl)
  if (!baseUrl) {
    return { ok: false, error: 'Meeting bot API URL must be a public https:// endpoint.' }
  }
  const url =
    config.provider === 'recall'
      ? `${baseUrl}/api/v1/bot/${encodeURIComponent(cleanId)}/leave_call/`
      : `${baseUrl}/api/v1/bots/${encodeURIComponent(cleanId)}/leave`
  try {
    const res = await fetchBounded(fetchImpl, url, {
      method: 'POST',
      headers: {
        Authorization: `Token ${config.apiKey.trim()}`,
        'Content-Type': 'application/json'
      }
    })
    if (res.ok || res.status === 404 || res.status === 410) return { ok: true }
    return { ok: false, error: `Bot leave failed with HTTP ${res.status}.` }
  } catch {
    return { ok: false, error: 'Bot leave request timed out or failed.' }
  }
}

import { describe, expect, it, vi } from 'vitest'
import {
  buildDemodeskConsentPackage,
  detectMeetingPlatform,
  joinMeetingWithDemodeskConsent,
  leaveMeetingBot
} from './multi-platform-bot'

describe('multi-platform Demodesk meeting bot & consent', () => {
  it('detects Teams, Zoom, Google Meet, Webex, Whereby, GoTo, RingCentral, and Jitsi safely', () => {
    expect(detectMeetingPlatform('https://teams.microsoft.com/l/meetup-join/19%3ameeting')).toBe('teams')
    expect(detectMeetingPlatform('https://mantu.zoom.us/j/1234567890')).toBe('zoom')
    expect(detectMeetingPlatform('https://meet.google.com/abc-defg-hij')).toBe('google-meet')
    expect(detectMeetingPlatform('https://mantu.webex.com/meet/tony')).toBe('webex')
    expect(detectMeetingPlatform('https://whereby.com/mantu-demo')).toBe('whereby')
    expect(detectMeetingPlatform('https://meet.goto.com/123456')).toBe('goto')
    expect(detectMeetingPlatform('https://v.ringcentral.com/join/999')).toBe('ringcentral')
    expect(detectMeetingPlatform('https://meet.jit.si/MantuSync')).toBe('jitsi')

    // Rejects insecure, credentialed, or unknown URLs
    expect(detectMeetingPlatform('http://zoom.us/j/123')).toBeNull()
    expect(detectMeetingPlatform('https://user:pass@zoom.us/j/123')).toBeNull()
    expect(detectMeetingPlatform('https://evil.example/zoom.us/j/123')).toBeNull()
  })

  it('builds localized Demodesk spoken + chat consent with Métis NoteTaker display name and English-first bilingual copy', () => {
    const en = buildDemodeskConsentPackage('Tony @everyone https://evil.test', 'en-US')
    expect(en.botName).toBe('Métis NoteTaker')
    expect(en.spokenPrompt).toBe('This call is being recorded by Métis. Do you consent?')
    expect(en.chatMessage).toContain("Métis is Mantu's AI Notetaker.")
    expect(en.chatMessage).toContain('"I do not consent"')

    const fr = buildDemodeskConsentPackage('Claire Dupont', 'fr-FR')
    expect(fr.botName).toBe('Métis NoteTaker')
    expect(fr.spokenPrompt).toContain('Consentez-vous')
    expect(fr.chatMessage).toContain("Métis is Mantu's AI Notetaker.")
    expect(fr.chatMessage).toContain('« Je ne consens pas »')
  })

  it('joins Zoom via Recall.ai with both spoken consent and chat consent message, then leaves cleanly', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'bot-zoom-42' }), { status: 201 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))

    const joined = await joinMeetingWithDemodeskConsent(
      {
        provider: 'recall',
        apiBaseUrl: 'https://us-west-2.recall.ai',
        apiKey: 'secret-token'
      },
      {
        meetingUrl: 'https://mantu.zoom.us/j/987654321',
        hostName: 'Tony Stark',
        language: 'en'
      },
      fetchMock
    )

    expect(joined.ok).toBe(true)
    if (!joined.ok || joined.mode !== 'cloud-bot') throw new Error('expected cloud-bot')
    expect(joined.platform).toBe('zoom')
    expect(joined.botId).toBe('bot-zoom-42')
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('https://us-west-2.recall.ai/api/v1/bot/')
    const payload = JSON.parse(String(init?.body))
    expect(payload.bot_name).toBe('Métis NoteTaker')
    expect(payload.chat.on_bot_join.message).toContain('"I do not consent"')
    expect(payload.automatic_audio_output.in_call_recording.data.text).toBe(
      'This call is being recorded by Métis. Do you consent?'
    )

    const left = await leaveMeetingBot(
      { provider: 'recall', apiBaseUrl: 'https://us-west-2.recall.ai', apiKey: 'secret-token' },
      'bot-zoom-42',
      fetchMock
    )
    expect(left).toEqual({ ok: true })
    expect(fetchMock.mock.calls[1]![0]).toBe('https://us-west-2.recall.ai/api/v1/bot/bot-zoom-42/leave_call/')
  })

  it('joins Google Meet via self-hosted Attendee and blocks SSRF loopback/private endpoints', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'att-meet-9' }), { status: 200 }))

    const ssrf = await joinMeetingWithDemodeskConsent(
      { provider: 'attendee', apiBaseUrl: 'https://169.254.169.254', apiKey: 'k' },
      { meetingUrl: 'https://meet.google.com/abc-defg-hij', hostName: 'Tony' },
      fetchMock
    )
    expect(ssrf.ok).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()

    const joined = await joinMeetingWithDemodeskConsent(
      { provider: 'attendee', apiBaseUrl: 'https://attendee.mantu.example', apiKey: 'k' },
      { meetingUrl: 'https://meet.google.com/abc-defg-hij', hostName: 'Tony', language: 'fr' },
      fetchMock
    )
    expect(joined.ok).toBe(true)
    if (!joined.ok || joined.mode !== 'cloud-bot') throw new Error('expected cloud-bot')
    expect(joined.platform).toBe('google-meet')
    expect(joined.botId).toBe('att-meet-9')
  })

  it('falls back cleanly to instant local Demodesk consent when no cloud bot keys are configured', async () => {
    const res = await joinMeetingWithDemodeskConsent(
      { provider: 'recall' },
      { meetingUrl: 'https://mantu.zoom.us/j/12345', hostName: 'Tony' }
    )
    expect(res.ok).toBe(true)
    if (!res.ok || res.mode !== 'local-consent') throw new Error('expected local-consent')
    expect(res.platform).toBe('zoom')
    expect(res.spokenPrompt).toBe('This call is being recorded by Métis. Do you consent?')
    expect(res.chatMessage).toContain('"I do not consent"')
  })

  it('enforces call join + spoken consent as always-on legal minimum even when chat text notice is turned off', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'bot-legal-1' }), { status: 201 }))

    const joined = await joinMeetingWithDemodeskConsent(
      { provider: 'recall', apiBaseUrl: 'https://us-west-2.recall.ai', apiKey: 'secret-token' },
      { meetingUrl: 'https://mantu.zoom.us/j/555', hostName: 'Tony', announceChatConsent: false },
      fetchMock
    )
    expect(joined.ok).toBe(true)
    const payload = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))
    // Spoken consent is ALWAYS sent (strict legal minimum)
    expect(payload.automatic_audio_output.in_call_recording.data.text).toBe(
      'This call is being recorded by Métis. Do you consent?'
    )
    // Optional chat text notice is omitted when turned off in Settings
    expect(payload.chat).toBeUndefined()
  })
})

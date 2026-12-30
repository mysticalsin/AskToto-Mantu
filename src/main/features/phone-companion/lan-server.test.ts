import { afterEach, describe, expect, it, vi } from 'vitest'
import { PhoneCompanionLanServer, type PhoneCapturePayload } from './lan-server'
import { encodeQrMatrix, generateQrSvg } from './qr-svg'

describe('PhoneCompanionLanServer & QR SVG generator', () => {
  const servers: PhoneCompanionLanServer[] = []

  afterEach(async () => {
    for (const s of servers) await s.stop()
    servers.length = 0
  })

  it('generates valid QR matrices and crisp SVG with finder patterns across versions 1-4', () => {
    const m1 = encodeQrMatrix('http://10.0.0.1/')
    expect(m1.length).toBe(21)
    expect(m1[0][0]).toBe(true)
    expect(m1[0][6]).toBe(true)
    expect(m1[6][0]).toBe(true)
    expect(m1[1][1]).toBe(false)
    expect(m1[3][3]).toBe(true)

    const m3 = encodeQrMatrix('http://192.168.1.42:54321/?pin=123456')
    expect(m3.length).toBe(29)

    const svg = generateQrSvg('http://192.168.1.42:54321/?pin=123456')
    expect(svg.startsWith('<svg ')).toBe(true)
    expect(svg).toContain('viewBox="0 0 37 37"')
    expect(svg).toContain('<path d="')
  })

  it('serves mobile capture page, enforces 6-digit PIN pairing, and emits captures via onCapture', async () => {
    const captures: PhoneCapturePayload[] = []
    const onCapture = vi.fn((c: PhoneCapturePayload) => {
      captures.push(c)
    })
    const srv = new PhoneCompanionLanServer({
      port: 0,
      hostOverride: '192.168.1.42',
      onCapture
    })
    servers.push(srv)

    const status = await srv.start()
    expect(status.enabled).toBe(true)
    expect(status.pairingPin).toMatch(/^\d{6}$/)
    expect(status.qrSvg).toContain('<svg ')
    expect(status.url).toMatch(/^http:\/\/192\.168\.1\.42:\d+\/$/)

    // Mobile capture HTML page loads
    const htmlRes = await srv.inject({ method: 'GET', path: '/' })
    expect(htmlRes.status).toBe(200)
    expect(htmlRes.body).toContain('Metis Phone Companion')
    expect(htmlRes.body).toContain('Voice Memo')
    expect(htmlRes.body).toContain('Quick Dictation')

    // Unpaired capture is rejected
    const unauth = await srv.inject({
      method: 'POST',
      path: '/api/capture',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'dictation', text: 'hello' })
    })
    expect(unauth.status).toBe(401)

    // Wrong PIN is rejected
    const wrongPin = await srv.inject({
      method: 'POST',
      path: '/api/pair',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '000000' })
    })
    expect(wrongPin.status).toBe(403)

    // Correct PIN pairs and sets HttpOnly session cookie
    const paired = await srv.inject({
      method: 'POST',
      path: '/api/pair',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: status.pairingPin, clientLabel: 'iPhone 16' })
    })
    expect(paired.status).toBe(200)
    const pairBody = paired.json<{ ok: boolean; token: string }>()
    expect(pairBody.ok).toBe(true)
    expect(paired.headers['set-cookie']).toContain('metis_phone_session=')
    expect(paired.headers['set-cookie']).toContain('HttpOnly')

    // Authenticated capture succeeds and invokes callback
    const capRes = await srv.inject({
      method: 'POST',
      path: '/api/capture',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${pairBody.token}`
      },
      body: JSON.stringify({ kind: 'memo', text: 'Send proposal before Friday', durationMs: 4200 })
    })
    expect(capRes.status).toBe(200)
    expect(onCapture).toHaveBeenCalledTimes(1)
    expect(captures[0].kind).toBe('memo')
    expect(captures[0].text).toBe('Send proposal before Friday')
    expect(captures[0].clientLabel).toBe('iPhone 16')

    expect(srv.getStatus().connectedClients).toBe(1)
    expect(srv.getStatus().recentCaptures).toHaveLength(1)

    // Rotating PIN invalidates prior sessions and refreshes QR SVG
    const rotated = srv.rotatePin()
    expect(rotated.connectedClients).toBe(0)
    expect(rotated.qrSvg).toContain('<svg ')
    const afterRotate = await srv.inject({
      method: 'GET',
      path: '/api/status',
      headers: { Authorization: `Bearer ${pairBody.token}` }
    })
    expect(afterRotate.status).toBe(401)
    expect(rotated.pairingPin).toMatch(/^\d{6}$/)

    // Stop clears state
    const stopped = await srv.stop()
    expect(stopped.enabled).toBe(false)
    expect(stopped.pairingPin).toBe('')
    expect(stopped.qrSvg).toBe('')
  })

  it('coalesces concurrent start(), enforces PIN rate limiting (429), caps sessions at 32, and handles malformed cookies', async () => {
    let clock = 1_000_000
    const srv = new PhoneCompanionLanServer({
      port: 0,
      hostOverride: '127.0.0.1',
      onCapture: () => undefined,
      now: () => clock
    })
    servers.push(srv)

    const [s1, s2] = await Promise.all([srv.start(), srv.start()])
    expect(s1.url).toBe(s2.url)
    expect(s1.pairingPin).toBe(s2.pairingPin)

    // Malformed percent-encoded cookie must not throw unhandled rejection
    const badCookie = await srv.inject({
      method: 'GET',
      path: '/api/status',
      headers: { Cookie: 'metis_phone_session=%E0%A4%A' }
    })
    expect(badCookie.status).toBe(401)

    // 5 failed PIN attempts trigger HTTP 429 rate limit
    for (let i = 0; i < 5; i += 1) {
      const fail = await srv.inject({
        method: 'POST',
        path: '/api/pair',
        remoteAddress: '10.0.0.9',
        body: JSON.stringify({ pin: '000000' })
      })
      expect(fail.status).toBe(403)
    }
    const limited = await srv.inject({
      method: 'POST',
      path: '/api/pair',
      remoteAddress: '10.0.0.9',
      body: JSON.stringify({ pin: s1.pairingPin })
    })
    expect(limited.status).toBe(429)

    // Pairing more than 32 clients caps sessions at 32
    for (let i = 0; i < 36; i += 1) {
      const ok = await srv.inject({
        method: 'POST',
        path: '/api/pair',
        remoteAddress: `10.0.1.${i}`,
        body: JSON.stringify({ pin: s1.pairingPin, clientLabel: `Phone ${i}` })
      })
      expect(ok.status).toBe(200)
      clock += 10
    }
    expect(srv.getStatus().connectedClients).toBe(32)
  })

  it('refuses a recording that came without words, and does not tell the phone it was sent', async () => {
    const onCapture = vi.fn()
    const srv = new PhoneCompanionLanServer({ port: 0, hostOverride: '127.0.0.1', onCapture })
    servers.push(srv)
    const { pairingPin } = await srv.start()
    const paired = await srv.inject({ method: 'POST', path: '/api/pair', body: JSON.stringify({ pin: pairingPin }) })
    const res = await srv.inject({
      method: 'POST',
      path: '/api/capture',
      headers: { Authorization: `Bearer ${paired.json<{ token: string }>().token}` },
      body: JSON.stringify({ kind: 'memo', text: '', audioBase64: 'c3ludGhldGlj', mimeType: 'audio/webm' })
    })
    expect(res.status).toBe(422)
    expect(res.json()).toEqual({ ok: false, error: 'no_words' })
    expect(onCapture).not.toHaveBeenCalled()
    expect(srv.getStatus().recentCaptures).toHaveLength(0)
    const page = await srv.inject({ method: 'GET', path: '/' })
    expect(page.body).toContain('Nothing was saved. Metis found no words with this recording.')
    await srv.stop()
  })

  it('says a capture was not saved, and does not call the session expired', async () => {
    const srv = new PhoneCompanionLanServer({
      port: 0,
      hostOverride: '127.0.0.1',
      onCapture: () => {
        throw new Error('not saved')
      }
    })
    servers.push(srv)
    const { pairingPin } = await srv.start()
    const paired = await srv.inject({
      method: 'POST',
      path: '/api/pair',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: pairingPin })
    })
    const res = await srv.inject({
      method: 'POST',
      path: '/api/capture',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${paired.json<{ token: string }>().token}`
      },
      body: JSON.stringify({ kind: 'dictation', text: 'A synthetic line.' })
    })
    expect(res.status).toBe(500)
    const page = await srv.inject({ method: 'GET', path: '/' })
    expect(page.body).toContain('Metis could not save it. Your text is still here.')
    await srv.stop()
  })
})

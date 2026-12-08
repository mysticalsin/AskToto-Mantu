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
})

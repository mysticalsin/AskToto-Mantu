import { describe, expect, it, vi } from 'vitest'
import { OPERATOR_HMAC_HEADERS } from '@shared/operator-hmac'
import { signOperatorIngest } from '../../operator-hmac-sign'
import { OperatorMeetingClient } from './client'
import { PKG_ID_1, PKG_ID_2, PKG_KEY, samplePackage } from './__fixtures__/package-fixtures'

const SECRET = 'test-only-seat-secret-for-client-tests'
const DEVICE = 'device-ada-example-0001'
const NOW = 1_800_000_000_000

const reply = (status: number, body: unknown): Response =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
const client = (f: typeof fetch) =>
  new OperatorMeetingClient({ baseUrl: 'https://operator.test', secret: SECRET, deviceId: DEVICE }, f, () => NOW)

describe('notes package calls', () => {
  it('lists pending packages with a signed GET', async () => {
    const f = vi.fn(async () =>
      reply(200, { ok: true, packages: [{ packageId: PKG_ID_1, meetingKey: PKG_KEY, createdAt: 5 }] })
    )
    const out = await client(f as never).listPackages()
    expect(out).toEqual({
      kind: 'ok',
      data: { ok: true, packages: [{ packageId: PKG_ID_1, meetingKey: PKG_KEY, createdAt: 5 }] }
    })
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://operator.test/v1/meetings/packages')
    const h = init.headers as Record<string, string>
    expect(h[OPERATOR_HMAC_HEADERS.sig]).toBe(
      signOperatorIngest(SECRET, String(NOW), h[OPERATOR_HMAC_HEADERS.nonce], DEVICE, '')
    )
  })

  it('fetches one package, accepts a large transcript, and rejects a package whose id is not the one asked for', async () => {
    const big = samplePackage({ markdown: `# T\n\n${'word '.repeat(60_000)}` })
    const f = vi.fn(async () => reply(200, { ok: true, package: big }))
    expect(await client(f as never).fetchPackage(PKG_ID_1)).toEqual({ kind: 'ok', data: big })
    expect((f.mock.calls[0] as unknown as [string])[0]).toBe(`https://operator.test/v1/meetings/package?id=${PKG_ID_1}`)
    const other = vi.fn(async () => reply(200, { ok: true, package: samplePackage({ packageId: PKG_ID_2 }) }))
    expect(await client(other as never).fetchPackage(PKG_ID_1)).toEqual({ kind: 'unavailable' })
  })

  it('maps 404 to gone and junk, extra fields or transport errors to unavailable', async () => {
    expect(await client((async () => reply(404, { ok: false })) as never).fetchPackage(PKG_ID_1)).toEqual({
      kind: 'gone'
    })
    expect(
      await client((async () =>
        reply(200, { ok: true, package: { ...samplePackage(), extra: 1 } })) as never).fetchPackage(PKG_ID_1)
    ).toEqual({ kind: 'unavailable' })
    expect(
      await client((async () => {
        throw new Error('offline')
      }) as never).fetchPackage(PKG_ID_1)
    ).toEqual({ kind: 'unavailable' })
    expect(await client((async () => reply(200, 'x'.repeat(20_000))) as never).listPackages()).toEqual({
      kind: 'unavailable'
    })
  })

  it('acks by posting only the package id', async () => {
    const f = vi.fn(async () => reply(200, { ok: true, alreadyAcked: false }))
    expect(await client(f as never).ackPackage(PKG_ID_1)).toEqual({
      kind: 'ok',
      data: { ok: true, alreadyAcked: false }
    })
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://operator.test/v1/meetings/package/ack')
    expect(JSON.parse(String(init.body))).toEqual({ id: PKG_ID_1 })
  })
})

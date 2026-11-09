import { describe, expect, it, vi } from 'vitest'

const fetchMock = vi.hoisted(() => vi.fn())
const closeMock = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('undici', () => ({
  fetch: fetchMock,
  ProxyAgent: class {
    close = closeMock
  }
}))

const installTrust = vi.hoisted(() => vi.fn())
vi.mock('./net/system-ca', () => ({ installSystemCaTrust: installTrust }))

import { installQaTlsProbe, qaTlsProbe, QA_TLS_PROBE_GLOBAL } from './qa-tls-probe'

describe('qaTlsProbe', () => {
  it('makes the OS trust available before it measures', async () => {
    fetchMock.mockResolvedValueOnce({ status: 200, body: { cancel: async () => {} } })
    installTrust.mockClear()
    await qaTlsProbe(8080, 'example.com')
    expect(installTrust).toHaveBeenCalledTimes(1)
    expect(installTrust.mock.invocationCallOrder[0]).toBeLessThan(fetchMock.mock.invocationCallOrder.at(-1) as number)
  })

  it('reports success with the status only', async () => {
    fetchMock.mockResolvedValueOnce({ status: 200, body: { cancel: async () => {} } })
    await expect(qaTlsProbe(8080, 'example.com')).resolves.toEqual({
      ok: true,
      status: 200,
      code: null,
      classifiedTlsInspection: false
    })
    expect(closeMock).toHaveBeenCalled()
  })

  it('classifies an untrusted-issuer failure with the app classifier and returns a code only', async () => {
    const cause = Object.assign(new Error('unable to get local issuer certificate CN=corp'), {
      code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'
    })
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed', { cause }))
    const out = await qaTlsProbe(8080, 'example.com')
    expect(out).toEqual({
      ok: false,
      status: null,
      code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
      classifiedTlsInspection: true
    })
    expect(JSON.stringify(out)).not.toContain('corp')
  })

  it('does not classify an unrelated failure as tls_inspection', async () => {
    fetchMock.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }))
    expect((await qaTlsProbe(8080, 'example.com')).classifiedTlsInspection).toBe(false)
  })

  it('rejects a bad port or host before any request', async () => {
    await expect(qaTlsProbe(0, 'example.com')).rejects.toThrow()
    await expect(qaTlsProbe(8080, 'a b;')).rejects.toThrow()
  })

  it('installs one named global', () => {
    const target: Record<string, unknown> = {}
    installQaTlsProbe(target)
    expect(target[QA_TLS_PROBE_GLOBAL]).toBe(qaTlsProbe)
  })
})

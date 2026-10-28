import { describe, expect, it, vi } from 'vitest'
import { installOsTrustRetryFetch, withOsTrustRetry, type TrustRetryDeps } from './trust-retry'

const trustError = () =>
  new TypeError('fetch failed', {
    cause: Object.assign(new Error('x'), { code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' })
  })

function setup(opts: { settled?: boolean; status?: string } = {}) {
  let settled = opts.settled ?? false
  const install = vi.fn(() => {
    settled = true
    return { status: opts.status ?? 'installed' }
  })
  const deps: TrustRetryDeps = { isSettled: () => settled, install }
  return { deps, install }
}

describe('CA-DEFER withOsTrustRetry', () => {
  it('installs the OS trust on a TLS trust error and returns the single retry result', async () => {
    const { deps, install } = setup()
    const ok = new Response('ok')
    const base = vi.fn().mockRejectedValueOnce(trustError()).mockResolvedValueOnce(ok)
    await expect(withOsTrustRetry(base, deps)('https://a.example/')).resolves.toBe(ok)
    expect(install).toHaveBeenCalledTimes(1)
    expect(base).toHaveBeenCalledTimes(2)
  })

  it('retries a string body (replayable)', async () => {
    const { deps } = setup()
    const base = vi.fn().mockRejectedValueOnce(trustError()).mockResolvedValueOnce(new Response('ok'))
    await withOsTrustRetry(base, deps)('https://a.example/', { method: 'POST', body: '{}' })
    expect(base).toHaveBeenCalledTimes(2)
  })

  it('does not retry a stream body', async () => {
    const { deps, install } = setup()
    const err = trustError()
    const base = vi.fn().mockRejectedValue(err)
    const body = new ReadableStream()
    await expect(
      withOsTrustRetry(base, deps)('https://a.example/', { method: 'POST', body, duplex: 'half' } as RequestInit)
    ).rejects.toBe(err)
    expect(base).toHaveBeenCalledTimes(1)
    expect(install).not.toHaveBeenCalled()
  })

  it('surfaces a second trust error after the install without a third attempt', async () => {
    const { deps, install } = setup()
    const second = trustError()
    const base = vi.fn().mockRejectedValueOnce(trustError()).mockRejectedValueOnce(second)
    await expect(withOsTrustRetry(base, deps)('https://a.example/')).rejects.toBe(second)
    expect(base).toHaveBeenCalledTimes(2)
    expect(install).toHaveBeenCalledTimes(1)
  })

  it('does not retry once the OS trust is already installed', async () => {
    const { deps, install } = setup({ settled: true })
    const err = trustError()
    const base = vi.fn().mockRejectedValue(err)
    await expect(withOsTrustRetry(base, deps)('https://a.example/')).rejects.toBe(err)
    expect(base).toHaveBeenCalledTimes(1)
    expect(install).not.toHaveBeenCalled()
  })

  it('does not retry when the install added nothing', async () => {
    const { deps } = setup({ status: 'no-system-roots' })
    const err = trustError()
    const base = vi.fn().mockRejectedValue(err)
    await expect(withOsTrustRetry(base, deps)('https://a.example/')).rejects.toBe(err)
    expect(base).toHaveBeenCalledTimes(1)
  })

  it('does not retry non-TLS errors', async () => {
    const { deps, install } = setup()
    const err = Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })
    const base = vi.fn().mockRejectedValue(err)
    await expect(withOsTrustRetry(base, deps)('https://a.example/')).rejects.toBe(err)
    expect(base).toHaveBeenCalledTimes(1)
    expect(install).not.toHaveBeenCalled()
  })

  it('installOsTrustRetryFetch wraps once and never stacks', async () => {
    const original = vi.fn().mockResolvedValue(new Response('ok'))
    const target = { fetch: original as unknown as typeof fetch }
    installOsTrustRetryFetch(target)
    const first = target.fetch
    installOsTrustRetryFetch(target)
    expect(target.fetch).toBe(first)
    expect(first).not.toBe(original)
    await first('https://a.example/')
    expect(original).toHaveBeenCalledTimes(1)
  })
})

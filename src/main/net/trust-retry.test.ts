import { describe, expect, it, vi } from 'vitest'

vi.mock('./system-ca', () => ({
  installSystemCaTrustOffThread: vi.fn(async () => ({ status: 'installed' })),
  isSystemCaTrustSettled: () => false,
  systemCaTrustGeneration: () => 0
}))

import { installOsTrustRetryFetch, withOsTrustRetry, type TrustRetryDeps } from './trust-retry'

const trustError = () =>
  new TypeError('fetch failed', {
    cause: Object.assign(new Error('x'), { code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' })
  })

function setup(opts: { settled?: boolean; status?: string } = {}) {
  let settled = opts.settled ?? false
  let generation = 0
  let inflight: Promise<{ status: string }> | undefined
  const install = vi.fn(() => {
    // Match the real off-thread read: one Worker, and the fetch starts before it has answered.
    inflight ??= (async () => {
      await Promise.resolve()
      settled = true
      if ((opts.status ?? 'installed') === 'installed') generation += 1
      return { status: opts.status ?? 'installed' }
    })()
    return inflight
  })
  const deps: TrustRetryDeps = { isSettled: () => settled, install, generation: () => generation }
  return { deps, install }
}

describe('CA-DEFER withOsTrustRetry', () => {
  // 2.22.0 Windows package measured streamFirstTextMs 3239 then 4445 against max 3000; main 2.21.3
  // on the same kind of runner was 268 then 250. Starting the roots thread only after later bootWork
  // jobs put that wait on Enter. Starting it at whenReady races Playwright's first evaluate
  // (packaged-asr: Execution context was destroyed). The first fetch must start the thread itself.
  it('starts the OS-roots thread on the first fetch, before the request, even when later boot jobs never run', async () => {
    const order: string[] = []
    const { deps } = setup()
    const innerInstall = deps.install
    deps.install = async () => {
      order.push('install')
      return innerInstall()
    }
    const base = vi.fn(async () => {
      order.push('fetch')
      return new Response('ok')
    })
    await expect(withOsTrustRetry(base, deps)('https://a.example/')).resolves.toBeInstanceOf(Response)
    expect(order).toEqual(['install', 'fetch'])
    expect(base).toHaveBeenCalledTimes(1)
  })

  it('a TLS trust error waits for that already-started install rather than starting it only after the failure', async () => {
    const order: string[] = []
    const { deps } = setup()
    const innerInstall = deps.install
    deps.install = async () => {
      order.push('install')
      return innerInstall()
    }
    const ok = new Response('ok')
    const base = vi.fn(async () => {
      order.push('fetch')
      if (base.mock.calls.length === 1) throw trustError()
      return ok
    })
    await expect(withOsTrustRetry(base, deps)('https://a.example/')).resolves.toBe(ok)
    expect(order[0]).toBe('install')
    expect(order).toContain('fetch')
    expect(base).toHaveBeenCalledTimes(2)
  })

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
    expect(install).toHaveBeenCalledTimes(1)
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

  it.each(['no-system-roots', 'failed'])('does not retry when a pending install resolves to %s', async (status) => {
    let settled = false
    let answer!: (outcome: { status: string }) => void
    const reading = new Promise<{ status: string }>((resolve) => (answer = resolve))
    const install = vi.fn(() => reading)
    const deps: TrustRetryDeps = { isSettled: () => settled, install, generation: () => 0 }
    const err = trustError()
    const base = vi.fn().mockRejectedValueOnce(err).mockResolvedValue(new Response('unexpected retry'))
    let finished = false
    const outcome = withOsTrustRetry(
      base as unknown as typeof fetch,
      deps
    )('https://a.example/').then(
      (value) => {
        finished = true
        return { resolved: true as const, value }
      },
      (reason: unknown) => {
        finished = true
        return { resolved: false as const, reason }
      }
    )
    await new Promise((resolve) => setImmediate(resolve))
    expect(base).toHaveBeenCalledTimes(1)
    expect(finished).toBe(false)

    settled = true
    answer({ status })
    const result = await outcome
    expect(base).toHaveBeenCalledTimes(1)
    expect(result).toEqual({ resolved: false, reason: err })
  })

  it('does not retry non-TLS errors', async () => {
    const { deps, install } = setup()
    const err = Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })
    const base = vi.fn().mockRejectedValue(err)
    await expect(withOsTrustRetry(base, deps)('https://a.example/')).rejects.toBe(err)
    expect(base).toHaveBeenCalledTimes(1)
    expect(install).toHaveBeenCalledTimes(1)
  })

  it('QA-2121 retries a concurrent request that failed before another request installed the trust', async () => {
    const { deps, install } = setup()
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const base = vi.fn(async (input: string | URL | Request) => {
      if (base.mock.calls.filter((c) => c[0] === input).length > 1) return new Response('ok')
      await gate
      throw trustError()
    })
    const wrapped = withOsTrustRetry(base as unknown as typeof fetch, deps)
    const both = Promise.allSettled([wrapped('https://a.example/'), wrapped('https://b.example/')])
    release()
    const results = await both
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled'])
    expect(install.mock.calls.length).toBeGreaterThanOrEqual(1)
    expect(base).toHaveBeenCalledTimes(4)
  })

  it('waits for an install that is still reading the store; every request that failed meanwhile gets its retry', async () => {
    let answer!: (outcome: { status: string }) => void
    const reading = new Promise<{ status: string }>((resolve) => (answer = resolve))
    const deps: TrustRetryDeps = { isSettled: () => false, install: () => reading, generation: () => 0 }
    const asked = new Set<unknown>()
    const base = vi.fn(async (input: string | URL | Request) => {
      if (asked.has(input)) return new Response('ok')
      asked.add(input)
      throw trustError()
    })
    const wrapped = withOsTrustRetry(base as unknown as typeof fetch, deps)
    const both = Promise.all([wrapped('https://a.example/'), wrapped('https://b.example/')])
    await new Promise((resolve) => setImmediate(resolve))
    expect(base).toHaveBeenCalledTimes(2)
    answer({ status: 'installed' })
    await expect(both).resolves.toHaveLength(2)
    expect(base).toHaveBeenCalledTimes(4)
  })

  it('QA-2121 does not retry a request that started after the install and still fails', async () => {
    const { deps } = setup({ settled: true })
    const err = trustError()
    const base = vi.fn().mockRejectedValue(err)
    await expect(withOsTrustRetry(base, deps)('https://a.example/')).rejects.toBe(err)
    expect(base).toHaveBeenCalledTimes(1)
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

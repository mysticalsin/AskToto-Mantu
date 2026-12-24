import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { lateBoundFetch } from './late-fetch'
import { type TrustRetryDeps, withOsTrustRetry } from './trust-retry'

const mainDir = join(__dirname, '..')
const original = globalThis.fetch

afterEach(() => {
  globalThis.fetch = original
})

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return sources(p)
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : []
  })
}

describe('QA-2121 late-bound fetch', () => {
  it('goes through the OS-trust retry wrapper installed after the module loaded', async () => {
    let generation = 0
    const deps: TrustRetryDeps = {
      isSettled: () => generation > 0,
      install: async () => {
        generation += 1
        return { status: 'installed' }
      },
      generation: () => generation
    }
    const trustError = new TypeError('fetch failed', {
      cause: Object.assign(new Error('x'), { code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' })
    })
    const inner = vi.fn().mockRejectedValueOnce(trustError).mockResolvedValueOnce(new Response('ok'))
    globalThis.fetch = withOsTrustRetry(inner as unknown as typeof fetch, deps)
    const res = await lateBoundFetch('https://a.example/')
    expect(await res.text()).toBe('ok')
    expect(inner).toHaveBeenCalledTimes(2)
  })

  it('no main-process module captures fetch at import time', () => {
    const offenders = sources(mainDir).filter((p) =>
      /^(?:export )?(?:let|const|var)\s+\w+(?::[^=\n]+)?\s*=\s*(?:globalThis\.)?fetch(?:\.bind\([^)]*\))?\s*$/m.test(
        readFileSync(p, 'utf8')
      )
    )
    expect(offenders).toEqual([])
  })
})

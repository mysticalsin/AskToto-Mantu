/** The highlighter worker, driven directly with the real grammars. */
import { afterAll, describe, expect, it, vi } from 'vitest'

const posted: Array<{ id: number; html?: string; error?: string }> = []
const scope: { postMessage: (m: (typeof posted)[number]) => void; onmessage?: (e: { data: unknown }) => unknown } = {
  postMessage: (message) => void posted.push(message)
}
vi.stubGlobal('self', scope)
afterAll(() => vi.unstubAllGlobals())

describe('shiki worker', () => {
  it('returns coloured html with the request id, and plain text for an unknown language', async () => {
    await import('./shiki.worker')
    await scope.onmessage?.({ data: { id: 7, code: 'const a = 1', lang: 'ts', theme: 'github-dark' } })
    await scope.onmessage?.({ data: { id: 8, code: 'plain words', lang: 'cobol', theme: 'github-dark' } })
    await scope.onmessage?.({ data: { id: 9, code: 'x', lang: 'ts', theme: 'no-such-theme' } })
    expect(posted[0]).toMatchObject({ id: 7 })
    expect(posted[0].html).toContain('style="color:')
    expect(posted[1].html).toContain('plain words')
    expect(posted[2]).toMatchObject({ id: 9 })
    expect(posted[2].error).toBeTruthy()
  })
})

import { describe, expect, it } from 'vitest'

/** The resolver is the contract under test. Until it exists, every case reads as missing. */
async function resolve(raw: unknown): Promise<string> {
  try {
    const mod = await import('./live-bar-placement')
    return mod.resolveLiveBarPlacement(raw)
  } catch {
    return 'missing'
  }
}

describe('live bar placement', () => {
  it('a fresh profile defaults to top center', async () => {
    expect(await resolve(undefined)).toBe('top-center')
    expect(await resolve({})).toBe('top-center')
    expect(await resolve({ overlayPlacement: undefined })).toBe('top-center')
    expect(await resolve({ overlayPlacement: 'nope' })).toBe('top-center')
  })

  it('a saved position is preserved', async () => {
    expect(await resolve({ overlayPlacement: 'right-edge' })).toBe('right-edge')
    expect(await resolve({ overlayPlacement: 'top-center' })).toBe('top-center')
  })
})

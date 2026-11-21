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

  it('a saved right edge migrates to top center and a saved top center stays', async () => {
    expect(await resolve({ overlayPlacement: 'right-edge' })).toBe('top-center')
    expect(await resolve({ overlayPlacement: 'top-center' })).toBe('top-center')
  })

  it('a read keeps a saved placement and does not invent one for a fresh profile', async () => {
    let apply: ((raw: Record<string, unknown>) => void) | undefined
    try {
      apply = (await import('./live-bar-placement')).applyReadTimeOverlay
    } catch {
      apply = undefined
    }
    expect(apply).toBeTypeOf('function')
    const saved = { overlayPlacement: 'right-edge' }
    apply?.(saved)
    expect(saved.overlayPlacement).toBe('top-center')
    const fresh: Record<string, unknown> = {}
    apply?.(fresh)
    expect(fresh).not.toHaveProperty('overlayPlacement')
  })
})

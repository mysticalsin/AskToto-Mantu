import { afterEach, describe, expect, it, vi } from 'vitest'
import { noteSoftwareRendering, readBridgedDeviceTier } from '@shared/perf-onboarding-compositor'
import { installQualityTier } from './quality-tier'
import { isSoftwareRendering } from './software-rendering-probe'

/** A canvas whose WebGL context is refused (null) or reports the given renderer name. */
function canvas(renderer: string | null) {
  return () =>
    ({
      getContext: (_kind: string, options: { failIfMajorPerformanceCaveat?: boolean }) =>
        renderer === null && options.failIfMajorPerformanceCaveat
          ? null
          : {
              getExtension: (name: string) =>
                name === 'WEBGL_debug_renderer_info' ? { UNMASKED_RENDERER_WEBGL: 1 } : null,
              getParameter: () => renderer
            }
    }) as unknown as HTMLCanvasElement
}

afterEach(() => {
  noteSoftwareRendering(false)
  vi.unstubAllGlobals()
})

describe('isSoftwareRendering', () => {
  it('is true when WebGL is refused for a major performance caveat, or drawn by a software rasteriser', () => {
    vi.stubGlobal('WebGLRenderingContext', class {})
    expect(isSoftwareRendering(canvas(null))).toBe(true)
    expect(isSoftwareRendering(canvas('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device), SwiftShader driver)'))).toBe(
      true
    )
    expect(isSoftwareRendering(canvas('ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11)'))).toBe(true)
  })

  it('is false on a hardware renderer, and where it cannot tell', () => {
    vi.stubGlobal('WebGLRenderingContext', class {})
    expect(isSoftwareRendering(canvas('ANGLE (Intel, Intel(R) UHD Graphics Direct3D11 vs_5_0)'))).toBe(false)
    vi.unstubAllGlobals()
    expect(isSoftwareRendering(canvas(null))).toBe(false)
  })
})

describe('a PC that draws in software', () => {
  it('gets the low visual tier, for the style sheet and for the animation loops', () => {
    expect(installQualityTier(undefined, () => true)).toBe('low')
    expect(readBridgedDeviceTier()).toBe('low-end')
  })

  it('keeps an ultra-low-end verdict', () => {
    noteSoftwareRendering(true)
    vi.stubGlobal('metisPerf', { deviceTier: 'ultra-low-end' })
    expect(readBridgedDeviceTier()).toBe('ultra-low-end')
  })
})

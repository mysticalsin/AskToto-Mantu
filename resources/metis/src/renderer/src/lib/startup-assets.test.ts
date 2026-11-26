import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import {
  builtRendererStartup,
  startupHeavyAssets,
  RENDERER_JS_BUDGET_BYTES
} from '../../../../scripts/renderer-startup-assets.mjs'

describe('overlay startup keeps heavy media and wasm lazy', () => {
  it('the static graph does not import mp4, ogg, or wasm', () => {
    const { hits } = startupHeavyAssets()
    expect(hits).toEqual([])
  })

  it('a built renderer, when present, keeps those assets out of the startup chunks and under the JS budget', () => {
    const built = builtRendererStartup(join(__dirname, '../../../../out/renderer'))
    if (!built) return
    expect(built.heavy).toEqual([])
    expect(built.jsBytes).toBeLessThanOrEqual(RENDERER_JS_BUDGET_BYTES)
  })
})

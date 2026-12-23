import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LOCAL_MODEL_ID } from './local-model-assets.mjs'

const notices = readFileSync(join(__dirname, '..', 'THIRD_PARTY_NOTICES.md'), 'utf8')

describe('third-party notices name the models the app carries or downloads', () => {
  it('names the packaged local model as its licence requires', () => {
    expect(LOCAL_MODEL_ID).toBe('superwhisper-s1-mini')
    // The licence has an additional term: this exact name and capitalisation.
    expect(notices).toContain('"S1-mini" by "Superwhisper"')
    expect(notices).not.toContain('Qwen3.5')
  })

  it.each(['CAM++', 'pyannote segmentation 3.0', 'Cohere Transcribe 2.0 Nano'])('lists %s', (model) => {
    expect(notices).toContain(model)
  })
})

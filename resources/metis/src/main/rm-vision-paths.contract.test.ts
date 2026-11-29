import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, SettingsSchema } from '@shared/ipc'
import { readModuleSource } from '../test-helpers/module-source'
import { groundScreenAsk } from './features/screen-ocr/screen-ask'
import { buildSpawnArgs } from './llm/local-runtime'

function moduleMissing(specifier: string): boolean {
  try {
    readModuleSource(__dirname, specifier)
    return false
  } catch {
    return true
  }
}

describe('rm-vision-paths: OCR is the only screen path', () => {
  it('drops the stored vision toggle and the vision-advice and operator-vision modules', () => {
    expect(moduleMissing('./vision-advice')).toBe(true)
    expect(moduleMissing('../shared/operator-vision')).toBe(true)
    const parsed = SettingsSchema.parse(
      JSON.parse(
        JSON.stringify({
          ...DEFAULT_SETTINGS,
          localLlm: {
            ...DEFAULT_SETTINGS.localLlm,
            useFor: { suggest: true, summary: false, vision: true }
          }
        })
      )
    )
    expect(parsed.localLlm.useFor).toEqual({ suggest: false, summary: false })
    expect(Object.keys(parsed.localLlm.useFor)).not.toContain('vision')
  })

  it('never spawns the local runtime with the multimodal projector', () => {
    const args = buildSpawnArgs({
      gguf: 'g.gguf',
      mmproj: 'm.gguf',
      ctxSize: 8192,
      parallel: 2,
      gpuLayers: 0
    })
    expect(args).toContain('--no-mmproj')
    expect(args).not.toContain('--mmproj')
    const runtime = readModuleSource(__dirname, './llm/local-runtime').text
    expect(runtime).not.toContain("'--mmproj'")
    expect(runtime).not.toMatch(/input\.vision|a\.vision/)
  })

  it('does not advise a vision-capable provider or force a screenshot onto local', () => {
    const index = readModuleSource(__dirname, './index').text
    expect(index).not.toMatch(/visionSwitchAdvice/)
    expect(index).not.toMatch(/can't read screenshots/)
    expect(index).not.toMatch(/providerVisionOk/)
    expect(index).not.toMatch(/localVisionPrivacyRequired/)
    expect(index).toMatch(/settleScreenAsk\(req\)/)
    const memory = readModuleSource(__dirname, './features/screen-ocr/vision-fallback').text
    expect(memory).not.toContain('answerFromScreenText')
    expect(memory).not.toContain('image_url')
  })

  it('keeps the OCR reader and the background and hover gates that feed it', () => {
    const preprocess = readModuleSource(__dirname, './screen-preprocess').text
    expect(preprocess).not.toContain('image_url')
    expect(preprocess).not.toContain('chat/completions')
    expect(preprocess).not.toContain('--mmproj')
    expect(preprocess).toContain('backgroundScreenContext === true')
    expect(preprocess).toContain('readScreen')
    const observation = readModuleSource(__dirname, './features/screen-observation/screen-observation').text
    expect(observation).toContain('screenHoverPrewarm')
  })

  it('turns a vision frame into answer text and drops the pixels', async () => {
    const req: { mode: string; prompt: string; image?: string; screenContext?: string } = {
      mode: 'vision',
      prompt: 'What changed?',
      image: 'QUJD'
    }
    expect(
      await groundScreenAsk(req, {
        read: async () => 'board notes',
        latest: () => null,
        redact: false,
        log: () => undefined
      })
    ).toBe(true)
    expect(req.mode).toBe('answer')
    expect(req.image).toBeUndefined()
    expect(req.screenContext).toContain('board notes')
    expect(JSON.stringify(req)).not.toContain('QUJD')
  })
})

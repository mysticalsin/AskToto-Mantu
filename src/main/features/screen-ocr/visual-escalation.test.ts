import { describe, expect, it } from 'vitest'
import { NO_SCREEN_TEXT_MESSAGE, settleScreenAsk } from './empty-screen'
import { modelSupportsVision, shouldEscalateScreenVisual } from './visual-escalation'

describe('Cluely-style OCR-first + Step-2 visual escalation policy', () => {
  it('stays 100% OCR-only (no image bytes sent) on text-rich IDE/email/doc screens', () => {
    const richOcr = [
      "Text visible on the user's screen (on-device OCR, ordered top to bottom).",
      '[Main]',
      'src/main/features/screen-ocr/host.ts - Metis',
      'export async function readTextWithFallback(image: string): Promise<string | null> {',
      '  const pixels = decodeMainFrame(image)',
      '  const text = await frames().readText(image, pixels)',
      '  return text',
      '}'
    ].join('\n')

    const d = shouldEscalateScreenVisual({
      ocrText: richOcr,
      prompt: 'What is on my screen right now? Help me with it.'
    })
    expect(d.escalate).toBe(false)
    expect(d.reason).toBe('none')
    expect(d.substantiveChars).toBeGreaterThan(150)
  })

  it('escalates when the screen has significant chart/picture/diagram regions with sparse text', () => {
    const chartOcr = [
      "Text visible on the user's screen (on-device OCR).",
      '[Main]',
      'Q4 Revenue Trend',
      'Q1 Q2 Q3 Q4',
      'Pictures or charts on screen:',
      '- center (62% wide x 54% tall) picture or chart'
    ].join('\n')

    const d = shouldEscalateScreenVisual({
      ocrText: chartOcr,
      prompt: 'What is on my screen right now? Help me with it.'
    })
    expect(d.escalate).toBe(true)
    expect(d.reason).toBe('chart-or-picture-regions')
  })

  it('escalates when the user explicitly asks about a chart, diagram, image, or layout', () => {
    const richSlideOcr =
      "Text visible on the user's screen (on-device OCR).\nQ4 Strategic Pipeline - Amaris Consulting. Enterprise AI deals grew +42% YoY while deal cycle time dropped 18 days across EMEA enterprise accounts."
    const d = shouldEscalateScreenVisual({
      ocrText: richSlideOcr,
      prompt: 'Explain the bar chart on this slide'
    })
    expect(d.escalate).toBe(true)
    expect(d.reason).toBe('visual-prompt')
  })

  it('escalates when OCR is insufficient (< 80 chars) or garbled', () => {
    expect(
      shouldEscalateScreenVisual({
        ocrText: "Text visible on the user's screen (on-device OCR).\nFigma",
        prompt: 'What am I looking at?'
      })
    ).toMatchObject({ escalate: true, reason: 'insufficient-ocr' })

    expect(
      shouldEscalateScreenVisual({
        ocrText: 'rt8ilyR8vqnue BNPP£ilb&8',
        prompt: 'Help me with this',
        garbled: true
      })
    ).toMatchObject({ escalate: true, reason: 'garbled-ocr' })
  })

  it('routes vision images only to vision-capable providers/models (including Dust & Claude, excluding DeepSeek/local)', () => {
    expect(modelSupportsVision('dust', 'metis-agent-sid')).toBe(true)
    expect(modelSupportsVision('anthropic', 'claude-sonnet-4-6')).toBe(true)
    expect(modelSupportsVision('openai', 'gpt-4o')).toBe(true)
    expect(modelSupportsVision('google', 'gemini-2.5-pro')).toBe(true)
    expect(modelSupportsVision('xai', 'grok-4')).toBe(true)
    expect(modelSupportsVision('cloudflare', 'gpt-4o-mini')).toBe(true)
    expect(modelSupportsVision('deepseek', 'deepseek-chat')).toBe(false)
    expect(modelSupportsVision('cloudflare', 'deepseek-chat')).toBe(false)
    expect(modelSupportsVision('local', 'qwen2.5-3b')).toBe(false)
    expect(modelSupportsVision('cli', 'claude-cli')).toBe(false)
  })

  it('asks the model ladder first, and the id pattern only for ids the ladder does not know', () => {
    expect(modelSupportsVision('openrouter', 'openai/gpt-6-luna')).toBe(true)
    expect(modelSupportsVision('openai', 'gpt-6.1-terra')).toBe(true)
    expect(modelSupportsVision('openrouter', 'openai/gpt-6.3-astra')).toBe(true) // not in the ladder
    expect(modelSupportsVision('deepseek', 'deepseek-flash')).toBe(true)
    expect(modelSupportsVision('deepseek', 'deepseek-v4-pro')).toBe(false)
    expect(modelSupportsVision('groq', 'openai/gpt-oss-20b')).toBe(false)
    expect(modelSupportsVision('nvidia', 'nvidia/nemotron-3.5-lightning-30b-a3b')).toBe(false)
    expect(modelSupportsVision('claude-cli', 'haiku')).toBe(false)
  })

  it('settleScreenAsk continues pure-image asks ONLY when Step-2 visionImage is attached', () => {
    const withVision = { mode: 'answer', screenContext: NO_SCREEN_TEXT_MESSAGE, visionImage: 'QUJD' }
    expect(settleScreenAsk(withVision)).toBe('continue')
    expect(withVision.screenContext).toContain('Visual screen capture attached')

    const textOnly = { mode: 'answer', screenContext: NO_SCREEN_TEXT_MESSAGE }
    expect(settleScreenAsk(textOnly)).toBe('empty')
  })
})

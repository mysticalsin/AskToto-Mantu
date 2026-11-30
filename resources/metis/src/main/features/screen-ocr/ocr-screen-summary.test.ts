import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'
import { formatOcrScreenFallback } from './ocr-screen-summary'
import { DEFAULT_SCREEN_PROMPT } from './vision-fallback'

describe('formatOcrScreenFallback', () => {
  it('formats layout-tagged OCR text with headings, key bullets, and deduplicated lines', () => {
    const raw = [
      "Text visible on the user's screen (on-device OCR, may contain small misreads). Blocks are in reading order; [x-range, y-range] is where each sits, in % of the screen from the top left; # marks a heading; | separates cells on one row.",
      '[0-100%, 0-6%] # Q4 Pipeline Review',
      '',
      '[5-90%, 10-20%]',
      '- Enterprise ARR: $4.2M',
      '  Enterprise ARR: $4.2M  ',
      'Renewal rate: 94%',
      '[5-90%, 30-40%] # Next Actions',
      '[5-90%, 42-60%]',
      'Send revised proposal by Friday',
      'Confirm security sign-off',
      'Pictures on screen:',
      '[60-95%, 10-40%] picture, chart or video (not described)',
      '[…]'
    ].join('\n')

    const out = formatOcrScreenFallback(raw, 'Help me with what is on my screen.')
    expect(out.startsWith('**On your screen (on-device OCR)**\n\n')).toBe(true)
    expect(out).toContain('### Q4 Pipeline Review')
    expect(out).toContain('### Next Actions')
    expect(out).toContain('- Enterprise ARR: $4.2M')
    expect(out).toContain('- Renewal rate: 94%')
    expect(out).toContain('- Send revised proposal by Friday')
    expect(out).toContain('- Confirm security sign-off')
    expect(out.match(/Enterprise ARR: \$4\.2M/g)).toHaveLength(1)
    expect(out).not.toContain('[0-100%')
    expect(out).not.toContain('Pictures on screen')
    expect(out).not.toContain('not described')
    expect(out).not.toContain('Connect an active AI model')
  })

  it('omits the follow-up note for empty and default screen prompts', () => {
    const ocr = 'Release Checklist\nVerify smoke tests\nPublish notes'
    for (const prompt of [undefined, '', '   ', 'Help me with what is on my screen.', DEFAULT_SCREEN_PROMPT]) {
      const out = formatOcrScreenFallback(ocr, prompt)
      expect(out).toContain('**On your screen (on-device OCR)**')
      expect(out).toContain('### Release Checklist')
      expect(out).toContain('- Verify smoke tests')
      expect(out).toContain('- Publish notes')
      expect(out).not.toContain('Connect an active AI model')
    }
  })

  it('appends the follow-up note when the user typed a custom question', () => {
    const ocr = 'Invoice #4021\nTotal due: EUR 12,400\nDue date: Dec 15'
    const out = formatOcrScreenFallback(ocr, 'What is the total due on this invoice?')
    expect(out).toContain('**On your screen (on-device OCR)**')
    expect(out).toContain('### Invoice #4021')
    expect(out).toContain('- Total due: EUR 12,400')
    expect(out).toContain(
      '_Connect an active AI model in Settings to ask follow-up questions about this screen capture._'
    )
  })

  it('deduplicates noisy repeated and blank lines case-insensitively', () => {
    const ocr = '\n\n  Dashboard  \n\ndashboard\n\nRevenue up 12%\nREVENUE UP 12%\nActive seats: 310\n\n'
    const out = formatOcrScreenFallback(ocr)
    expect(out).toContain('### Dashboard')
    expect(out).toContain('- Revenue up 12%')
    expect(out).toContain('- Active seats: 310')
    expect(out.toLowerCase().match(/revenue up 12%/g)).toHaveLength(1)
  })

  it('caps very dense captures and notes omitted lines cleanly', () => {
    const lines = ['Dense Table', ...Array.from({ length: 30 }, (_, i) => `Row item ${i + 1}.`)]
    const out = formatOcrScreenFallback(lines.join('\n'))
    expect(out).toContain('### Dense Table')
    expect(out).toContain('- Row item 1.')
    expect(out).toContain('- Row item 24.')
    expect(out).not.toContain('- Row item 25.')
    expect(out).toContain('_6 additional lines captured on device._')
  })

  it('handles empty input without throwing', () => {
    const out = formatOcrScreenFallback('   \n\n  ')
    expect(out).toContain('**On your screen (on-device OCR)**')
    expect(out).toContain('No readable text was extracted from this capture.')
  })
})

describe('screen capture OCR-first failover and fallback wiring', () => {
  const indexSrc = readModuleSource(__dirname, '../../index').text.replace(/\r\n/g, '\n')

  it('excludes usage-capped providers from pickFailover eligibility', () => {
    const start = indexSrc.indexOf('const eligible = (p: ProviderId): boolean => {')
    const end = indexSrc.indexOf('const budgetBlocked =', start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const body = indexSrc.slice(start, end)
    expect(body).toContain("if (p !== 'local' && Boolean(cappedNotice(p, PROVIDERS[p].label))) return false")
  })

  it('attempts failover immediately on first-attempt capped providers and falls back to OCR text when no LLM can answer', () => {
    const start = indexSrc.indexOf('const tryOcrScreenFallback = (): boolean => {')
    const end = indexSrc.indexOf('const friendly = exhaustion', start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const body = indexSrc.slice(start, end)
    expect(body).toContain('ocrCapture.formatFallback(ocrText, req.prompt)')
    expect(body).toContain("turn.send(IPC.streamMeta, { id: req.id, provider: 'local', tier: 'base', usedScreen: true })")
    expect(body).toContain('if (route.unavailable && tryOcrScreenFallback()) return')
    expect(body).toContain('if (isCapped && allowCrossProviderFailover(req) && failover(attempted.concat(provider), true))')
    expect(body).toContain('if (!gotToken && tryOcrScreenFallback()) return')
  })
})

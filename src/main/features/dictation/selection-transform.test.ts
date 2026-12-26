import { describe, expect, it, vi } from 'vitest'
import { parseSelectionCommand, transformSelectedText } from './selection-transform'

describe('parseSelectionCommand & transformSelectedText (R13)', () => {
  it('routes common formatting commands to zero-latency local deterministic fast-paths', async () => {
    const llm = vi.fn(async () => 'should not be called')

    const upper = await transformSelectedText({ selection: 'hello world', instruction: 'uppercase', llmTransform: llm })
    expect(upper).toEqual({ ok: true, text: 'HELLO WORLD', mode: 'local', action: 'uppercase' })

    const lower = await transformSelectedText({
      selection: 'HELLO WORLD',
      instruction: 'make this lowercase',
      llmTransform: llm
    })
    expect(lower).toEqual({ ok: true, text: 'hello world', mode: 'local', action: 'lowercase' })

    const title = await transformSelectedText({
      selection: 'adoption of the API in europe',
      instruction: 'title case',
      llmTransform: llm
    })
    expect(title).toEqual({ ok: true, text: 'Adoption of the API in Europe', mode: 'local', action: 'title_case' })

    const bullets = await transformSelectedText({
      selection: 'alpha, beta, gamma',
      instruction: 'make bullets',
      llmTransform: llm
    })
    expect(bullets).toEqual({ ok: true, text: '- alpha\n- beta\n- gamma', mode: 'local', action: 'bullet_list' })

    const oneLine = await transformSelectedText({
      selection: 'line one\n\nline two\nline three',
      instruction: 'remove line breaks',
      llmTransform: llm
    })
    expect(oneLine).toEqual({
      ok: true,
      text: 'line one line two line three',
      mode: 'local',
      action: 'remove_line_breaks'
    })

    const trim = await transformSelectedText({
      selection: '  too   many   spaces  \n\n\n  next line  ',
      instruction: 'clean whitespace',
      llmTransform: llm
    })
    expect(trim).toEqual({ ok: true, text: 'too many spaces\n\nnext line', mode: 'local', action: 'trim_whitespace' })

    const quote = await transformSelectedText({ selection: 'First\nSecond', instruction: 'quote', llmTransform: llm })
    expect(quote).toEqual({ ok: true, text: '> First\n> Second', mode: 'local', action: 'quote' })

    const code = await transformSelectedText({ selection: 'const x = 1', instruction: 'code block', llmTransform: llm })
    expect(code).toEqual({ ok: true, text: '```\nconst x = 1\n```', mode: 'local', action: 'code_block' })

    expect(llm).not.toHaveBeenCalled()
  })

  it('delegates semantic commands to llmTransform with strict prompt contract & strips accidental preamble', async () => {
    expect(parseSelectionCommand('translate to French')).toEqual({
      kind: 'semantic',
      instruction: 'translate to French'
    })

    const llm = vi.fn(async (req) => {
      expect(req.systemPrompt).toContain('Return ONLY the transformed text')
      expect(req.userPrompt).toContain('Before ctx')
      expect(req.userPrompt).toContain('After ctx')
      return 'Here is the rewritten text: Veuillez consulter https://mantu.com pour 42 EUR.'
    })

    const res = await transformSelectedText({
      selection: 'Please check https://mantu.com for 42 EUR.',
      instruction: 'translate to French',
      beforeContext: 'Before ctx',
      afterContext: 'After ctx',
      llmTransform: llm
    })
    expect(res).toEqual({
      ok: true,
      text: 'Veuillez consulter https://mantu.com pour 42 EUR.',
      mode: 'semantic'
    })
  })

  it('rejects semantic outputs that drop URLs or numbers on non-lossy transforms', async () => {
    const badUrlDrop = await transformSelectedText({
      selection: 'See https://mantu.com for 120 EUR details.',
      instruction: 'more formal',
      llmTransform: async () => 'Please review the details for 120 EUR.'
    })
    expect(badUrlDrop.ok).toBe(false)
    if (!badUrlDrop.ok) expect(badUrlDrop.reason).toBe('transform_rejected')

    const badNumberDrop = await transformSelectedText({
      selection: 'Revenue reached 250 EUR this quarter.',
      instruction: 'more formal',
      llmTransform: async () => 'Revenue reached a strong level this quarter.'
    })
    expect(badNumberDrop.ok).toBe(false)
    if (!badNumberDrop.ok) expect(badNumberDrop.reason).toBe('transform_rejected')
  })

  it('returns clean failure when semantic llmTransform is unavailable or throws', async () => {
    const missing = await transformSelectedText({ selection: 'Hello', instruction: 'make this shorter' })
    expect(missing).toEqual({ ok: false, reason: 'llm_unavailable', text: 'Hello', mode: 'semantic' })

    const err = await transformSelectedText({
      selection: 'Hello',
      instruction: 'make this shorter',
      llmTransform: async () => {
        throw new Error('network down')
      }
    })
    expect(err).toEqual({ ok: false, reason: 'llm_error', text: 'Hello', mode: 'semantic' })
  })
})

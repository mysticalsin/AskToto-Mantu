import { describe, expect, it } from 'vitest'
import { ARG_PREVIEW_CHARS, ARG_PREVIEW_MAX_ARGS, previewArgs } from './arg-preview'

describe('write-card argument previews (G63-2)', () => {
  it('shows the value, not only the name', () => {
    expect(previewArgs({ text: 'wire 5000 to acct 9', n: 3, ok: true })).toEqual({
      args: [
        { key: 'text', preview: 'wire 5000 to acct 9', length: 19, truncated: false },
        { key: 'n', preview: '3', length: 1, truncated: false },
        { key: 'ok', preview: 'true', length: 4, truncated: false }
      ],
      moreArgs: 0
    })
  })

  it('truncates long values with a visible marker and the true length', () => {
    const { args } = previewArgs({ text: 'a'.repeat(ARG_PREVIEW_CHARS + 50) })
    expect(args[0]).toMatchObject({ length: ARG_PREVIEW_CHARS + 50, truncated: true })
    expect(args[0]!.preview).toBe(`${'a'.repeat(ARG_PREVIEW_CHARS)}… [+50 more characters]`)
  })

  it('escapes controls, zero-width and bidi characters instead of hiding them', () => {
    const { args } = previewArgs({ text: 'ok‮evil​\nx⁦' })
    expect(args[0]!.preview).toBe('ok\\u{202E}evil\\u{200B}\\u{000A}x\\u{2066}')
    expect(args[0]!.preview).not.toMatch(/[‮​\n⁦]/u)
  })

  it('caps how many arguments are shown and counts the rest', () => {
    const many = Object.fromEntries(Array.from({ length: ARG_PREVIEW_MAX_ARGS + 4 }, (_, i) => [`k${i}`, i]))
    const out = previewArgs(many)
    expect(out.args).toHaveLength(ARG_PREVIEW_MAX_ARGS)
    expect(out.moreArgs).toBe(4)
  })

  it('does not split a surrogate pair at the cut', () => {
    const { args } = previewArgs({ t: '😀'.repeat(ARG_PREVIEW_CHARS + 1) })
    expect(args[0]!.preview.startsWith('😀'.repeat(ARG_PREVIEW_CHARS))).toBe(true)
    expect(args[0]!.length).toBe(ARG_PREVIEW_CHARS + 1)
  })
})

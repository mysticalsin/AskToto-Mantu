import { describe, expect, it } from 'vitest'
import { ARG_FULL_VALUE_CHARS, ARG_PREVIEW_CHARS, ARG_PREVIEW_MAX_ARGS, fullArgs, previewArgs } from './arg-preview'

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
    const { args } = previewArgs({ text: 'ok\u202Eevil\u200B\nx\u2066' })
    expect(args[0]!.preview).toBe('ok\\u{202E}evil\\u{200B}\\u{000A}x\\u{2066}')
    expect(args[0]!.preview).not.toMatch(/[\u202E\u200B\n\u2066]/u)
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

describe('full arguments for calls that cannot be taken back (G97, S-05)', () => {
  it('shows every value whole, escaped, never cut', () => {
    const long = `a\u202Eb ${'z'.repeat(ARG_PREVIEW_CHARS * 3)}`
    const full = fullArgs({ body: long, n: 3 }, 79)
    expect(full).toEqual({
      ok: true,
      args: [
        {
          key: 'body',
          preview: `a\\u{202E}b ${'z'.repeat(ARG_PREVIEW_CHARS * 3)}`,
          length: long.length,
          truncated: false
        },
        { key: 'n', preview: '3', length: 1, truncated: false }
      ]
    })
  })

  it('is not reviewable when a value or the argument count goes past what the card can carry', () => {
    expect(fullArgs({ body: 'x'.repeat(ARG_FULL_VALUE_CHARS) }, 79).ok).toBe(true)
    expect(fullArgs({ body: 'x'.repeat(ARG_FULL_VALUE_CHARS + 1) }, 79)).toEqual({ ok: false })
    // Escaping can push a value over the line limit: what would be shown is what is measured.
    expect(fullArgs({ body: '\u200B'.repeat(ARG_FULL_VALUE_CHARS / 4) }, 79)).toEqual({ ok: false })
    expect(fullArgs({ a: 1, b: 2, c: 3 }, 2)).toEqual({ ok: false })
  })
})

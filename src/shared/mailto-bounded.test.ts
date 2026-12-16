import { describe, expect, it } from 'vitest'
import { boundedMailtoUrl, MAILTO_CUT_NOTE } from './mailto-bounded'

const MAX = 1900

function decodedBody(url: string): string {
  const body = url.slice(url.indexOf('&body=') + '&body='.length)
  return decodeURIComponent(body)
}

function decodedSubject(url: string): string {
  const start = url.indexOf('?subject=') + '?subject='.length
  return decodeURIComponent(url.slice(start, url.indexOf('&body=')))
}

describe('boundedMailtoUrl', () => {
  it('005-US2-AS1: leaves a short email whole and not truncated', () => {
    const { url, truncated } = boundedMailtoUrl('Recap: Weekly (2026-12-16)', 'Line one\nLine two', MAX)
    expect(truncated).toBe(false)
    expect(url.startsWith('mailto:?subject=')).toBe(true)
    expect(decodedSubject(url)).toBe('Recap: Weekly (2026-12-16)')
    expect(decodedBody(url)).toBe('Line one\r\nLine two')
  })

  it('005-US2-AS4: encodes every line break as CRLF', () => {
    const { url } = boundedMailtoUrl('S', 'a\nb\r\nc\rd', MAX)
    expect(url).toContain('a%0D%0Ab%0D%0Ac%0D%0Ad')
    expect(url).not.toMatch(/(?<!%0D)%0A/)
  })

  it('005-US2-AS1: keeps a URL of exactly the limit untouched', () => {
    const base = boundedMailtoUrl('S', '', MAX).url.length
    const body = 'x'.repeat(MAX - base)
    const { url, truncated } = boundedMailtoUrl('S', body, MAX)
    expect(url.length).toBe(MAX)
    expect(truncated).toBe(false)
  })

  it('005-US2-AS1: bounds a long French recap with accents and many newlines to the limit', () => {
    const lines = Array.from(
      { length: 200 },
      (_, i) => `- Décision ${i}: réunir l'équipe à Montréal, vérifier l'échéance et préparer le suivi`
    )
    const body = lines.join('\n')
    const { url, truncated } = boundedMailtoUrl('Récap: Réunion hebdomadaire (16 déc.)', body, MAX)
    expect(truncated).toBe(true)
    expect(url.length).toBeLessThanOrEqual(MAX)
    const out = decodedBody(url)
    expect(out.endsWith(MAILTO_CUT_NOTE)).toBe(true)
    expect(out).toContain('Décision 0')
  })

  it('005-US2-AS1: cuts at a line boundary, never inside a line or an escape', () => {
    const lines = Array.from({ length: 200 }, (_, i) => `- Élément numéro ${i} avec accents é è à ç et œ`)
    const { url, truncated } = boundedMailtoUrl('S', lines.join('\n'), MAX)
    expect(truncated).toBe(true)
    // Every %XX is complete: decoding must not throw and no stray percent remains.
    expect(() => decodeURIComponent(url.slice(url.indexOf('&body=') + 6))).not.toThrow()
    expect(url).not.toMatch(/%(?![0-9A-F]{2})/)
    const kept = decodedBody(url).split('\r\n')
    const note = kept.pop()
    expect(note).toBe(MAILTO_CUT_NOTE)
    expect(kept.pop()).toBe('')
    for (const line of kept) expect(lines).toContain(line)
  })

  it('005-US2-AS1: ends the cut body with the clipboard note on its own line', () => {
    const { url } = boundedMailtoUrl('S', Array.from({ length: 300 }, () => 'word word word').join('\n'), MAX)
    const out = decodedBody(url)
    expect(out).toMatch(/\r\n\r\n[^\r\n]+$/)
    expect(MAILTO_CUT_NOTE).toMatch(/clipboard/i)
    expect(MAILTO_CUT_NOTE).not.toContain(String.fromCharCode(0x2014))
  })

  it('005-US2-AS1: still bounds one single enormous line, on a character boundary', () => {
    const { url, truncated } = boundedMailtoUrl('S', 'é'.repeat(5000), MAX)
    expect(truncated).toBe(true)
    expect(url.length).toBeLessThanOrEqual(MAX)
    expect(() => decodeURIComponent(url.slice(url.indexOf('&body=') + 6))).not.toThrow()
  })

  it('005-US2-AS1: does not split an emoji (surrogate pair) when it cuts inside a line', () => {
    const { url } = boundedMailtoUrl('S', '😀'.repeat(2000), MAX)
    expect(url.length).toBeLessThanOrEqual(MAX)
    const out = decodedBody(url)
    expect(out).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
  })

  it('005-US2-AS1: shortens an oversized subject so the whole URL still fits, and keeps a short body whole', () => {
    const { url, truncated } = boundedMailtoUrl('Recap: ' + 'é'.repeat(3000), 'Short body', MAX)
    expect(truncated).toBe(false)
    expect(url.length).toBeLessThanOrEqual(MAX)
    expect(decodedSubject(url).startsWith('Recap: é')).toBe(true)
    expect(decodedBody(url)).toBe('Short body')
  })

  it('005-US2-AS1: cuts both an oversized subject and a long body', () => {
    const { url, truncated } = boundedMailtoUrl('Recap: ' + 'é'.repeat(3000), 'line\n'.repeat(2000), MAX)
    expect(truncated).toBe(true)
    expect(url.length).toBeLessThanOrEqual(MAX)
    expect(decodedBody(url).endsWith(MAILTO_CUT_NOTE)).toBe(true)
  })

  it('005-US2-AS1: a leading blank line never leaves the cut body empty', () => {
    const { url, truncated } = boundedMailtoUrl('S', '\n' + 'x'.repeat(5000), MAX)
    expect(truncated).toBe(true)
    expect(url.length).toBeLessThanOrEqual(MAX)
    expect(decodedBody(url).startsWith('xxx')).toBe(true)
  })

  it('005-US2-AS1: survives lone surrogates without throwing', () => {
    expect(() => boundedMailtoUrl('a\uD800b', 'x\uDC00y', MAX)).not.toThrow()
  })

  it('005-US2-AS1: honours a smaller limit', () => {
    const { url, truncated } = boundedMailtoUrl('S', Array.from({ length: 50 }, () => 'abcdefghij').join('\n'), 400)
    expect(truncated).toBe(true)
    expect(url.length).toBeLessThanOrEqual(400)
  })
})

import { describe, expect, it } from 'vitest'
import { askedForScreen, followUpVerdict } from './screen-ask'

/**
 * MF-102. index.ts sets `screenGrounded` with `ambient || followUp`. `||` turns a missing ambient
 * verdict into whatever follow-up returns. `false` means "this ask asked for the screen and nothing
 * was attached". A typed question did not ask, so "nothing attached" must stay `undefined` (no verdict),
 * not `false` (a miss the renderer shows as "Ask again to re-capture").
 */
describe('follow-up screen verdict', () => {
  it.each([
    [false, false, undefined],
    [true, false, true],
    [false, true, false],
    [true, true, true]
  ] as const)('attached %s asked %s → %s', (attached, asked, verdict) => {
    expect(followUpVerdict(attached, asked)).toBe(verdict)
  })

  it('joins with ambient the way the ask handler does', () => {
    const join = (ambient: boolean | undefined, attached: boolean, asked: boolean): boolean | undefined =>
      ambient || followUpVerdict(attached, asked)
    expect(join(undefined, false, false)).toBeUndefined()
    expect(join(undefined, true, false)).toBe(true)
    expect(join(false, false, true)).toBe(false)
    expect(join(false, true, true)).toBe(true)
    expect(join(true, false, true)).toBe(true)
    expect(join(true, true, false)).toBe(true)
  })

  it('a plain, empty, or malformed ask did not ask to see the screen', () => {
    expect(askedForScreen({})).toBe(false)
    expect(askedForScreen({ mode: '' })).toBe(false)
    expect(askedForScreen({ mode: 'answer' })).toBe(false)
    expect(askedForScreen({ mode: 'suggest' })).toBe(false)
    expect(askedForScreen({ mode: 'answer', wantsScreenContext: false })).toBe(false)
    expect(askedForScreen({ mode: 'answer', wantsScreenContext: undefined })).toBe(false)
    expect(askedForScreen({ wantsScreenContext: null as unknown as boolean })).toBe(false)
  })

  it('a vision ask or an explicit screen flag did ask', () => {
    expect(askedForScreen({ mode: 'vision' })).toBe(true)
    expect(askedForScreen({ mode: 'vision', wantsScreenContext: false })).toBe(true)
    expect(askedForScreen({ mode: 'answer', wantsScreenContext: true })).toBe(true)
  })

  it('does not depend on the operating system', () => {
    const source = `${askedForScreen.toString()}\n${followUpVerdict.toString()}`
    expect(source).not.toMatch(/darwin|win32|platform/)
  })
})

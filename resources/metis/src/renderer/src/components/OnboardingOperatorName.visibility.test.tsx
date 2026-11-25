import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { OnboardingOperatorName } from './OnboardingOperatorName'

/** QA blocker 6: the "your name" field read as a small footnote. Layout only: flow, order and scenes are untouched. */
describe('QA blocker 6: the setup name field is easy to see', () => {
  const html = renderToStaticMarkup(<OnboardingOperatorName name="" onName={() => {}} />)

  it('shows a large label and a large, clearly bordered input', () => {
    expect(html).toMatch(/<span[^>]*text-\[16px\][^>]*>Your name<\/span>/)
    expect(html).toMatch(/<input[^>]*text-\[18px\]/)
    expect(html).toMatch(/<input[^>]*py-3/)
    expect(html).toMatch(/<input[^>]*border-2 border-\[color:var\(--color-ink-3\)\]/)
  })

  it('gives a plain prompt that says why the name is asked, without an em dash', () => {
    expect(html).toContain('Type your name')
    expect(html).toContain('Your lines in meeting transcripts are labelled with it.')
    expect(html).not.toMatch(/[—–]/)
  })

  it('keeps the field required, named and labelled', () => {
    expect(html).toMatch(/<input[^>]*required/)
    expect(html).toMatch(/<input[^>]*autoComplete="name"|<input[^>]*autocomplete="name"/)
    expect(html).toMatch(/<label[^>]*for=/)
  })
})

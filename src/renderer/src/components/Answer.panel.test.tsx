import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Answer } from './Answer'

const noop = (): void => {}

const FONT = /text-\[(\d+(?:\.\d+)?)px\]/g

function fontSizes(tag: string): number[] {
  return [...tag.matchAll(FONT)].map((match) => Number(match[1]))
}

/** The element whose opening tag carries `marker`, including nested divs. */
function sliceDiv(html: string, marker: string): string {
  const at = html.indexOf(marker)
  expect(at, marker).toBeGreaterThan(-1)
  const start = html.lastIndexOf('<div', at)
  expect(start).toBeGreaterThan(-1)
  let depth = 0
  let i = start
  while (i < html.length) {
    const nextOpen = html.indexOf('<div', i)
    const nextClose = html.indexOf('</div>', i)
    expect(nextClose, marker).toBeGreaterThan(-1)
    if (nextOpen !== -1 && nextOpen < nextClose) {
      depth += 1
      i = nextOpen + 4
      continue
    }
    depth -= 1
    const end = nextClose + '</div>'.length
    if (depth === 0) return html.slice(start, end)
    i = end
  }
  throw new Error(`unclosed div for ${marker}`)
}

function assertReplyIsLargest(html: string, replyText: string): void {
  const tags = html.match(/<[^>]+>/g) ?? []
  const replyTags = tags.filter((tag) => tag.includes('data-answer-reply'))
  expect(replyTags).toHaveLength(1)
  expect(fontSizes(replyTags[0])).toEqual([13])
  for (const tag of tags) {
    if (tag.includes('data-answer-reply')) continue
    for (const size of fontSizes(tag)) expect(size).toBeLessThan(13)
  }
  const reply = sliceDiv(html, 'data-answer-reply')
  expect(reply).toContain(replyText)
}

function oneMenu(html: string): string {
  expect(html.match(/role="menu"/g)).toHaveLength(1)
  return sliceDiv(html, 'role="menu"')
}

function buttonTag(html: string, label: string): string {
  const tag = (html.match(/<button\b[^>]*>/g) ?? []).find((candidate) => candidate.includes(`aria-label="${label}"`))
  expect(tag, label).toBeTruthy()
  return tag!
}

const settled = {
  text: 'The reply body.',
  streaming: false as const,
  error: null,
  label: 'What is two plus two',
  provider: 'nvidia' as const,
  onRetry: noop,
  onGoDeeper: noop
}

describe('Answer reply is the panel body (MF-3)', () => {
  it('gives the reply the largest font-size class in the panel', () => {
    const html = renderToStaticMarkup(<Answer {...settled} />)
    assertReplyIsLargest(html, 'The reply body.')
    expect(html).toContain('What is two plus two')
    expect(html).toContain('Answered by NVIDIA')
  })

  it('stays the largest text beside a capture notice and a fact-check verdict', () => {
    const html = renderToStaticMarkup(
      <Answer
        text={'VERDICT: TRUE\n\nThe claim holds.'}
        streaming={false}
        error={null}
        label="The claim"
        kind="factcheck"
        captureNotice="Screen recording permission is off."
        onRetry={noop}
        onGoDeeper={noop}
      />
    )
    assertReplyIsLargest(html, 'The claim holds.')
    expect(html).toContain('Screen recording permission is off.')
  })

  it('stays the largest text when a partial reply sits above an error', () => {
    const html = renderToStaticMarkup(
      <Answer
        text="Part of an answer."
        streaming={false}
        error="The provider refused the request."
        label="The question"
        onRetry={noop}
        onOpenSettings={noop}
      />
    )
    assertReplyIsLargest(html, 'Part of an answer.')
  })

  it('stays the largest text in the narrow sidecar', () => {
    const html = renderToStaticMarkup(<Answer {...settled} variant="sidecar" />)
    assertReplyIsLargest(html, 'The reply body.')
    expect(html).toContain('answer--sidecar')
    expect(html).toContain('answer__footer-row')
  })

  it('stays the largest text while the reply is still streaming', () => {
    const html = renderToStaticMarkup(
      <Answer text="Partial reply." streaming error={null} label="The question" provider="nvidia" />
    )
    assertReplyIsLargest(html, 'Partial reply.')
    expect(html).not.toContain('role="menu"')
  })
})

describe('Answer secondary menu (MF-3)', () => {
  it('puts Save note, Retry, Go deeper and Keep open in one menu, and leaves Copy outside', () => {
    const html = renderToStaticMarkup(<Answer {...settled} />)
    const menu = oneMenu(html)
    for (const label of ['Save note', 'Retry', 'Go deeper', 'Keep open']) {
      expect(menu).toContain(label)
    }
    expect(menu).not.toContain('Copy')
    const outside = html.replace(menu, '')
    expect(outside).toContain('Copy')
    expect(outside).not.toContain('Save note')
    expect(outside).not.toContain('Go deeper')
    expect(outside).not.toContain('Keep open')
    expect(outside).not.toContain('Retry')
    expect(html).toContain('aria-haspopup="menu"')
    expect(html).toContain('aria-expanded="false"')
    expect(menu).toContain('hidden')
  })

  it('omits Go deeper from the menu when that action is not offered', () => {
    const html = renderToStaticMarkup(
      <Answer text="The reply body." streaming={false} error={null} onRetry={noop} />
    )
    const menu = oneMenu(html)
    expect(menu).not.toContain('Go deeper')
    expect(menu).toContain('Save note')
    expect(menu).toContain('Retry')
    expect(menu).toContain('Keep open')
  })

  it('keeps an unparsed fact-check as the reply, with no Go deeper item', () => {
    const html = renderToStaticMarkup(
      <Answer text="No verdict line here." streaming={false} error={null} kind="factcheck" onRetry={noop} />
    )
    assertReplyIsLargest(html, 'No verdict line here.')
    expect(oneMenu(html)).not.toContain('Go deeper')
    expect(html).not.toContain('Instant answer')
  })

  it('omits Go deeper from a fact-check even when a deeper handler is passed', () => {
    const html = renderToStaticMarkup(
      <Answer
        text={'VERDICT: FALSE\n\nThe claim does not hold.'}
        streaming={false}
        error={null}
        kind="factcheck"
        onRetry={noop}
        onGoDeeper={noop}
      />
    )
    const menu = oneMenu(html)
    expect(menu).not.toContain('Go deeper')
    expect(menu).toContain('Save note')
    expect(menu).toContain('Retry')
    expect(menu).toContain('Keep open')
  })

  it('leaves Retry on the error card and out of the menu when a partial reply remains', () => {
    const html = renderToStaticMarkup(
      <Answer
        text="Part of an answer."
        streaming={false}
        error="The provider refused the request."
        onRetry={noop}
        onGoDeeper={noop}
      />
    )
    const menu = oneMenu(html)
    expect(menu).not.toContain('Retry')
    expect(menu).toContain('Save note')
    expect(menu).toContain('Go deeper')
    expect(menu).toContain('Keep open')
    expect(menu).not.toContain('Copy')
    const outside = html.replace(menu, '')
    expect(outside).toContain('Copy')
    expect(outside).toContain('Retry')
    expect(outside.indexOf('Copy')).toBeLessThan(outside.indexOf('data-answer-error'))
  })
})

describe('Answer thumbs expose pressed state (MF-3)', () => {
  it('renders both thumbs unpressed before a rating', () => {
    const html = renderToStaticMarkup(<Answer {...settled} askId="ask-1" />)
    expect(buttonTag(html, 'Good answer')).toContain('aria-pressed="false"')
    expect(buttonTag(html, 'Bad answer')).toContain('aria-pressed="false"')
  })

  it('renders both thumbs unpressed on a partial reply above an error', () => {
    const html = renderToStaticMarkup(
      <Answer text="Part of an answer." streaming={false} error="The provider refused the request." onRetry={noop} />
    )
    expect(buttonTag(html, 'Good answer')).toContain('aria-pressed="false"')
    expect(buttonTag(html, 'Bad answer')).toContain('aria-pressed="false"')
  })
})

describe('Answer drops the instant label (MF-3)', () => {
  it('does not render Instant answer, and does not credit a provider', () => {
    const html = renderToStaticMarkup(
      <Answer text="4" streaming={false} error={null} provider="claude-cli" instant />
    )
    expect(html).not.toContain('Instant answer')
    expect(html).not.toContain('Answered by')
    expect(html).not.toContain('Claude Code')
  })

  it('keeps a stopped partial honest, with the reply still the largest text', () => {
    const html = renderToStaticMarkup(
      <Answer text="Alternate pl" streaming={false} error={null} provider="nvidia" instant completion="stopped" />
    )
    assertReplyIsLargest(html, 'Alternate pl')
    expect(html).toContain('Stopped. Partial answer.')
    expect(html).not.toContain('Instant answer')
    expect(html).not.toContain('Answered by')
    expect(oneMenu(html)).toContain('Keep open')
  })
})

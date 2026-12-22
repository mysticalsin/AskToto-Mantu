/** What Markdown hands Streamdown while an answer streams, so finished blocks are left alone. */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const seen = vi.hoisted(() => [] as Array<Record<string, unknown>>)
vi.mock('streamdown', async (original) => ({
  ...(await original<typeof import('streamdown')>()),
  Streamdown: (props: Record<string, unknown>) => {
    seen.push(props)
    return null
  }
}))

import { parseMarkdownIntoBlocks } from 'streamdown'
import { prepareAnswerMarkdown } from '@shared/answer-markdown'
import { createTextBatcher } from '../lib/stream-batch'
import { Markdown } from './Markdown'

const render = (text: string): Record<string, unknown> => {
  renderToStaticMarkup(<Markdown>{text}</Markdown>)
  return seen[seen.length - 1]
}

const ANSWER = '## Plan\n\nAcme ships **Friday**.\n\n```ts\nconst a = 1\n```\n\n- one\n- two\n\nClosing words.'

describe('Markdown while streaming', () => {
  it('hands Streamdown the same theme and component objects on every update', () => {
    const first = render('Acme')
    const second = render('Acme ships')
    expect(second.shikiTheme).toBe(first.shikiTheme)
    expect(second.components).toBe(first.components)
  })

  it('marks the answer as open only while its last code fence is unclosed and a stream runs', () => {
    const stream = createTextBatcher(() => {})
    stream.begin()
    expect(render('Text\n\n```ts\nconst a').isAnimating).toBe(true)
    expect(render('Text\n\n```ts\nconst a = 1\n```').isAnimating).toBe(false)
    expect(render('Text ~~~ inline, no fence').isAnimating).toBe(false)
    expect(render('~~~\nraw').isAnimating).toBe(true)
    // Done, stopped or failed: the fence counts as closed, so table buttons work and the block is highlighted.
    stream.end()
    expect(render('Text\n\n```ts\nconst a').isAnimating).toBe(false)
  })

  it('keeps every finished block identical as the answer grows', () => {
    let finished: string[] = []
    for (let end = 1; end <= ANSWER.length; end++) {
      const blocks = parseMarkdownIntoBlocks(prepareAnswerMarkdown(ANSWER.slice(0, end)))
      // The last block and its separator can still change; everything before them may not.
      expect(blocks.slice(0, finished.length)).toEqual(finished)
      finished = blocks.slice(0, Math.max(0, blocks.length - 3))
    }
    expect(finished.length).toBeGreaterThan(3)
  })
})

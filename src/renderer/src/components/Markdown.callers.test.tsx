/** The views that show a growing answer tell Markdown so; an unclosed fence is only "open" for them. */
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const seen = vi.hoisted(() => [] as Array<{ streaming?: boolean }>)
vi.mock('./Markdown', () => ({
  Markdown: (props: { streaming?: boolean }) => {
    seen.push(props)
    return null
  }
}))

import { Answer } from './Answer'
import { Copilot } from './Copilot'

const TEXT = 'Acme plan\n\n```ts\nconst a'

beforeEach(() => void (seen.length = 0))

describe('streaming flag passed to Markdown', () => {
  it.each([true, false])('Answer passes streaming=%s', (streaming) => {
    renderToStaticMarkup(<Answer text={TEXT} streaming={streaming} error={null} />)
    expect(seen.at(-1)?.streaming).toBe(streaming)
  })

  it.each([true, false])('Copilot passes streaming=%s', (streaming) => {
    renderToStaticMarkup(
      <Copilot
        lines={[]}
        suggestion={{ id: 'card', text: TEXT, streaming, error: null, prompt: '' }}
        mode="general"
        listening={false}
        loading={false}
        loadingPct={null}
        error={null}
        showTranscript={false}
        onEnd={() => undefined}
      />
    )
    expect(seen.at(-1)?.streaming).toBe(streaming)
  })
})

import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

type ButtonProps = { onClick?: () => void; children?: ReactNode }
const buttons = vi.hoisted(() => [] as Array<{ onClick?: () => void; children?: unknown }>)

// Records every footer button the card renders so the test can press Copy without a DOM.
vi.mock('./ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./ui')>()),
  TextButton: (props: ButtonProps) => {
    buttons.push(props)
    return null
  }
}))

import { Answer } from './Answer'

function labelOf(children: unknown): string {
  return [children]
    .flat(Infinity)
    .filter((part) => typeof part === 'string')
    .join('')
}

describe('Answer copy', () => {
  afterEach(() => {
    buttons.length = 0
    vi.unstubAllGlobals()
  })

  it('puts plain text on the clipboard, not Markdown markers', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    renderToStaticMarkup(
      <Answer text={'## Plan\n\n**Bold** and [the docs](https://example.test/a)'} streaming={false} error={null} />
    )

    const copy = buttons.find((button) => labelOf(button.children) === 'Copy')
    expect(copy?.onClick).toBeTypeOf('function')
    copy?.onClick?.()
    await Promise.resolve()

    expect(writeText).toHaveBeenCalledOnce()
    expect(writeText).toHaveBeenCalledWith('Plan\n\nBold and the docs (https://example.test/a)')
  })
})

import { isValidElement, cloneElement, memo, useMemo, useSyncExternalStore, type ReactElement } from 'react'
import { prepareAnswerMarkdown } from '@shared/answer-markdown'
import { Streamdown } from 'streamdown'
import { CodeBlock } from './CodeBlock'
import { liveStreamCount, subscribeLiveStreams } from '../lib/stream-batch'
import { safeHref } from '@shared/safe-url'

/* eslint-disable @typescript-eslint/no-explicit-any */
// Override streamdown's code rendering with our shiki block (reliable colors) and
// flatten <pre> so we don't double-wrap. Table is left to streamdown's default renderer:
// it already emits a real <table> inside its own horizontally-scrollable wrapper, which is
// what the `.md table` CSS below targets and what gives us the built-in copy-table button.
//
// Streamdown's OWN default `pre` does the same flattening, but first clones its child (the
// already-rendered `code` element) to stamp a `data-block` prop on it — that's the ONLY signal a
// fenced ``` block carries (there is no `inline` prop; streamdown never passes one). Skipping that
// clone used to drop the signal entirely, forcing CodeBlock to guess from language/newlines, which
// misclassified a single-line fence with no language as inline. Mirror streamdown's own trick so
// CodeBlock can tell fenced from inline reliably.
const components: any = {
  code: CodeBlock,
  pre: ({ children }: any) =>
    isValidElement(children) ? cloneElement(children as ReactElement, { 'data-block': true }) : children,
  a: ({ href, children, ...rest }: any) => {
    const safe = safeHref(href)
    if (!safe) return <span>{children}</span>
    return (
      <a href={safe} target="_blank" rel="noopener noreferrer" {...rest}>
        {children}
      </a>
    )
  }
}

// One object for the life of the app: a new array each render re-renders every block that reads the theme.
const SHIKI_THEME: ['catppuccin-mocha', 'catppuccin-mocha'] = ['catppuccin-mocha', 'catppuccin-mocha']

/** True while the last code fence has no closing line yet. Tells Streamdown which block is still open. */
function hasOpenFence(markdown: string): boolean {
  let open = ''
  for (const [, fence, rest] of markdown.matchAll(/^ {0,3}(`{3,}|~{3,})(.*)$/gmu)) {
    if (!open) open = fence
    else if (fence[0] === open[0] && fence.length >= open.length && !rest.trim()) open = ''
  }
  return open !== ''
}

export const Markdown = memo(function Markdown({ children }: { children: string }): JSX.Element {
  const prepared = useMemo(() => prepareAnswerMarkdown(children), [children])
  // Once no answer is streaming (done, stopped or failed) an unclosed fence counts as closed: Streamdown then
  // gives the table buttons back and the block is highlighted. Read as one boolean so nothing else re-renders.
  const openFence = useMemo(() => hasOpenFence(prepared), [prepared])
  const isOpen = (): boolean => openFence && liveStreamCount() > 0
  const open = useSyncExternalStore(subscribeLiveStreams, isOpen, isOpen)
  return (
    <div className="md">
      <Streamdown components={components} shikiTheme={SHIKI_THEME} isAnimating={open}>
        {prepared}
      </Streamdown>
    </div>
  )
})

/**
 * F10 (round-7 P0): "Show a Python function that reverses a string." rendered the prose inside the code block and
 * the code as one flattened paragraph. Fixtures are the raw text streamed by the real Claude Code CLI (haiku, the
 * app's system prompt + coding-level line) at each coding level. The CLI output is well formed: the opening fence
 * was eaten by the answer-first post-filter ("python" is a substring of the question), so these run the whole
 * pipeline: filter in small streamed chunks, then Markdown, then CodeBlock.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AnswerFirstFilter } from '@shared/answer-first'
import { Markdown } from './Markdown'
import beginner from './__fixtures__/cli-python-beginner.json'
import intermediate from './__fixtures__/cli-python-intermediate.json'
import expert from './__fixtures__/cli-python-expert.json'

const QUESTION = 'Show a Python function that reverses a string.'

function streamed(raw: string, chunk: number): string {
  const f = new AnswerFirstFilter(QUESTION)
  let out = ''
  for (let i = 0; i < raw.length; i += chunk) out += f.push(raw.slice(i, i + chunk))
  return out + f.flush()
}

const CASES: Array<[string, string, string | null]> = [
  ['beginner', beginner, 'creates a function named'],
  ['intermediate', intermediate, 'Slicing with'],
  ['expert', expert, null]
]

describe('real CLI python answers render code in a python block, prose outside', () => {
  for (const [level, raw, prose] of CASES) {
    for (const chunk of [1, 7, 4096]) {
      it(`${level}, streamed in ${chunk}-char deltas`, () => {
        const text = streamed(raw, chunk)
        expect(text.startsWith('```python\n')).toBe(true)
        const html = renderToStaticMarkup(<Markdown>{text}</Markdown>)
        const pres = html.match(/<pre[\s\S]*?<\/pre>/g) ?? []
        expect(pres).toHaveLength(1)
        expect(html).toContain('>python<')
        expect(pres[0]).toContain('def reverse_string')
        expect(pres[0]).toMatch(/\n\s+return /)
        expect(pres[0]).not.toContain('```')
        if (prose) {
          expect(pres[0]).not.toContain(prose)
          expect(html.replace(pres[0], '')).toContain(prose)
        }
        expect(html.replace(pres[0], '')).not.toMatch(/\n\s+return /)
      })
    }
  }
})

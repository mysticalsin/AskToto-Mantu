/**
 * Sweep C listen contracts, copied unchanged from 72bc7386.
 * Do not skip, xfail, or todo them. Do not loosen them to match the defect.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { TranscriptLine } from '@shared/ipc'
import { RightEdgeReaderTranscript } from '../components/right-edge/RightEdgeReader'
import type { RightEdgeStrings } from './right-edge/strings'

const ROOT = join(__dirname, '../../../..')
const src = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')

describe('sweep C: a long meeting does not mount every line', () => {
  it('the right-edge transcript windows a two-hour meeting', () => {
    const started = Date.now()
    const lines: TranscriptLine[] = Array.from({ length: 7_200 }, (_, i) => ({
      speaker: i % 2 === 0 ? 'you' : 'them',
      text: `Synthetic line ${i} about the roadmap.`,
      t: 1_700_000_000_000 + i * 1000
    }))
    const html = renderToStaticMarkup(
      <RightEdgeReaderTranscript lines={lines} strings={{} as RightEdgeStrings} youLabel="Synthetic" />
    )
    const nodes = html.split('re-reader__line').length - 1
    const elapsed = Date.now() - started
    expect(elapsed).toBeLessThan(30_000)
    expect(nodes).toBeLessThanOrEqual(150)
  })

  it('live lines are capped, the way cloud segment ids already are', () => {
    const listen = src('src/renderer/src/lib/listen-transcript-pipeline.ts')
    const at = listen.indexOf('const next = [...withoutStale, line]')
    expect(at).toBeGreaterThan(-1)
    const commit = listen.slice(at, listen.indexOf('setLines(next)', at))
    expect(commit).toMatch(/MAX_LIVE_LINES|LINE_CAP|next\.slice\(/)
  })
})

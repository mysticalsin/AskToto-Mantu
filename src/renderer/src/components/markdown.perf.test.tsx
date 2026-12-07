import { renderToStaticMarkup } from 'react-dom/server'
import { it } from 'vitest'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Markdown } from './Markdown'

const para = 'The **Q3 renewal** is at risk because the buyer asked for a 12% discount; see [the call](https://example.com/call) and `pricing.md`.\n\n- Next step: send the revised quote\n- Owner: Maria (due Friday)\n\n'
let md = ''
while (md.length < 2048) md += para

it('markdown render cost (SSR, no DOM commit)', () => {
  const med = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)]!
  const out: Record<string, number> = {}
  renderToStaticMarkup(<Markdown>{md}</Markdown>) // warm module
  const one: number[] = []
  for (let i = 0; i < 20; i++) {
    const t = performance.now()
    renderToStaticMarkup(<Markdown>{md}</Markdown>)
    one.push(performance.now() - t)
  }
  out['markdown_2KB_full_render_ms'] = Math.round(med(one) * 100) / 100
  // streaming: 30 growing prefixes of the same answer (what rAF-batched deltas produce)
  const steps = 30
  const t0 = performance.now()
  for (let i = 1; i <= steps; i++) renderToStaticMarkup(<Markdown>{md.slice(0, Math.floor((md.length * i) / steps))}</Markdown>)
  out['markdown_2KB_stream_30_renders_total_ms'] = Math.round(performance.now() - t0)
  writeFileSync(process.env.PERF_OUT || join(tmpdir(), 'metis-md-perf.json'), JSON.stringify(out, null, 1))
})

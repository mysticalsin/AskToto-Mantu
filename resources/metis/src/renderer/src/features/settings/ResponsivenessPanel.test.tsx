import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { buildResponsivenessReport, emptySnapshot, type ResponsivenessSnapshot } from '@shared/responsiveness-metrics'
import { readModuleSource } from '../../../../test-helpers/module-source'
import { ResponsivenessRows } from './ResponsivenessPanel'

const identity = { platform: 'darwin', arch: 'arm64', appVersion: '0.0.0-test' }
const at = new Date('2026-10-22T00:00:00.000Z')

function html(snapshot: ResponsivenessSnapshot): string {
  return renderToStaticMarkup(
    createElement(ResponsivenessRows, { report: buildResponsivenessReport(snapshot, { identity, generatedAt: at }) })
  )
}

describe('ResponsivenessRows', () => {
  it('says "not measured" for every metric when nothing has been measured, and shows no number', () => {
    const out = html(emptySnapshot())
    expect(out.match(/not measured/g)?.length).toBeGreaterThanOrEqual(14)
    expect(out).not.toMatch(/\d+ ms/)
    expect(out).toContain('First partial transcript')
    expect(out).toContain('Ask cancellation')
  })

  it('shows a measured latency with its sample count and its PROPOSED target', () => {
    const out = html({ ...emptySnapshot(), latencies: { first_partial_ms: Array.from({ length: 25 }, () => 640) } })
    expect(out).toContain('p50 640 ms, p95 640 ms, n=25')
    expect(out).toContain('Target p95 1000 ms (draft): within')
  })

  it('names the host and the budget status so a figure is never read without its conditions', () => {
    const out = html(emptySnapshot())
    expect(out).toContain('macOS (ARM)')
    expect(out).toContain('Targets are drafts')
    expect(out).not.toMatch(/darwin|arm64|PROPOSED/)
  })

  it('marks metrics that are not collected yet in plain words, with no tracker code', () => {
    const out = html(emptySnapshot())
    expect(out).toContain('Not available yet')
    expect(out).not.toMatch(/\bG\d{2}\b/)
  })

  it('sits behind a Details disclosure the user opens on purpose', () => {
    const out = html(emptySnapshot())
    expect(out).toMatch(/^<details/)
    expect(out).toContain('<summary')
    expect(out).toContain('Responsiveness details')
  })

  it('escapes nothing it should not render: no raw JSON of the snapshot reaches the page', () => {
    const out = html({ ...emptySnapshot(), counters: { asks_cancelled: 2 } })
    expect(out).not.toContain('asks_cancelled')
    expect(out).not.toContain('"snapshot"')
  })
})

describe('Settings wiring', () => {
  it('keeps About usage metrics and does not mount the responsiveness panel', () => {
    const section = readModuleSource(__dirname, './DiagnosticsSection').text
    expect(section).not.toMatch(/ResponsivenessPanel/)
    expect(section).not.toMatch(/First partial transcript/)
    expect(section).not.toMatch(/Queue depth peak/)
    const panel = readModuleSource(__dirname, './ResponsivenessPanel').text
    expect(panel).toMatch(/window\.toto\s*\.readResponsiveness\(\)/)
    expect(panel).toMatch(/Retry/)
  })
})

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { StreamMetaSchema } from '@shared/ipc'
import { readModuleSource } from '../test-helpers/module-source'

const read = (p: string): string => readFileSync(join(__dirname, p), 'utf8')

describe('known-capped providers are skipped until their reset (round 4)', () => {
  const index = read('index.ts')
  it('attempt() fails over, or fails fast, before any call to a capped provider', () => {
    expect(index).toMatch(/cappedNotice\(provider, def\.label\)/)
    expect(index).toMatch(/const ineligible = .*cappedNotice/)
  })
  it('the CLI session probe parks a signed-in but capped CLI in the same health record', () => {
    expect(read('cli.ts')).toMatch(/noteCliProbe\(/)
    expect(index).toMatch(/markCliConnected\(p, r\.session, r\.error\)/)
  })
  it('a screen read does not offer a switch to a vision model', () => {
    expect(index).not.toMatch(/visionAdviceText\(/)
    expect(index).toMatch(/settleScreenAsk\(req\) === 'empty'/)
    expect(index).not.toMatch(/const target = ready \?\? candidates\[0\]/)
  })
  it('instant answers are sent as instant, never as a provider answer', () => {
    expect(read('instant-answer-ask.ts')).toMatch(/instant: true/)
  })
  it('the stream meta schema carries the instant flag through to the answer card', () => {
    expect(StreamMetaSchema.safeParse({ id: 'a', provider: 'claude-cli', tier: 'base', instant: true }).success).toBe(true)
    expect(read('../renderer/src/state.ts')).toMatch(/instant: m\.instant/)
    expect(
      readModuleSource(join(__dirname, '../renderer/src'), './features/answer/AnswerContainer').text
    ).toMatch(/instant=\{ask\.answer\?\.instant\}/)
  })
  it('over-800-line files did not grow', () => {
    const lines = (p: string): number => read(p).split('\n').length - 1
    expect(lines('index.ts')).toBeLessThanOrEqual(9814)
    expect(lines('cli.ts')).toBeLessThanOrEqual(1680)
  })
})

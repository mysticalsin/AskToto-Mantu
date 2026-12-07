import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (name: string): string => readFileSync(join(__dirname, name), 'utf8').replace(/\r\n/g, '\n')

describe('sandbox acceptance stop label', () => {
  it('looks for the End meeting & get summary control and keeps Bar stop labels consistent', () => {
    const scenario = read('scenario.mjs')
    const stress = read('stress.mjs')
    const readme = read('README.md')
    const endLine = scenario.split('\n').find((line) => line.startsWith('const END_MEETING_LABEL'))
    const stopLine = scenario.split('\n').find((line) => line.startsWith('const STOP_LABEL'))
    expect(endLine).toBe("const END_MEETING_LABEL = 'End meeting & get summary'")
    expect(stopLine).toBe('const STOP_LABEL = END_MEETING_LABEL')
    expect(stress).toContain('button[aria-label="End meeting & get summary"]')
    const meetingLive = readme.split('\n').find((line) => line.startsWith('| `meeting-live`'))
    expect(meetingLive).toContain('End meeting & get summary')
    const liveLine = scenario.split('\n').find((line) => line.startsWith('const LIVE_LABEL'))
    expect(liveLine).toBe('const LIVE_LABEL = END_MEETING_LABEL')
    const barFile = ['Bar', 'tsx'].join('.')
    const bar = readFileSync(join(__dirname, '../../../src/renderer/src/components', barFile), 'utf8')
    expect(bar).toContain('aria-label="Stop meeting"')
    expect(bar).toContain('aria-label="Stop"')
    const lib = read('lib.mjs')
    const seedAt = lib.indexOf('export function seedSettings')
    const seed = lib.slice(seedAt, lib.indexOf('export function executableForApp', seedAt))
    expect(seed).toContain("overlayLayout: 'bar'")
    expect(seed).not.toContain("overlayPlacement: 'right-edge'")
  })
})

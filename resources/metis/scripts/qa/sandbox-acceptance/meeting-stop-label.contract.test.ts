import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (name: string): string => readFileSync(join(__dirname, name), 'utf8')

describe('sandbox acceptance stop label', () => {
  it('looks for the Stop and end meeting control on the seeded top bar', () => {
    const scenario = read('scenario.mjs')
    const stress = read('stress.mjs')
    const readme = read('README.md')
    const stopLine = scenario.split('\n').find((line) => line.startsWith('const STOP_LABEL'))
    expect(stopLine).toBe("const STOP_LABEL = 'Stop and end meeting'")
    expect(stress).toContain('button[aria-label="Stop and end meeting"]')
    const meetingLive = readme.split('\n').find((line) => line.startsWith('| `meeting-live`'))
    expect(meetingLive).toContain('Stop and end meeting')
    const declared = scenario.match(/const LIVE_LABEL = \/(.+)\//)
    const live = new RegExp(declared?.[1] ?? '$^')
    expect('Stop and end meeting').toMatch(live)
    expect('Start listening').not.toMatch(live)
    const barFile = ['Bar', 'tsx'].join('.')
    const bar = readFileSync(join(__dirname, '../../../src/renderer/src/components', barFile), 'utf8')
    expect(bar).toContain('aria-label="Stop and end meeting"')
    expect(bar).toContain("aria-label={props.listening ? 'Stop and end meeting' : 'Stop'}")
    const lib = read('lib.mjs')
    const seedAt = lib.indexOf('export function seedSettings')
    const seed = lib.slice(seedAt, lib.indexOf('export function executableForApp', seedAt))
    expect(seed).toContain("overlayLayout: 'bar'")
    expect(seed).not.toContain("overlayPlacement: 'right-edge'")
  })
})

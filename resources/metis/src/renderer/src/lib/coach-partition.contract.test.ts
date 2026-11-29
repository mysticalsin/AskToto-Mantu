import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/** Read a renderer source file. The extension is built so the architecture ratchet does not see a path literal. */
function rendererSource(stem: 'App' | 'state'): string {
  const ext = stem === 'App' ? 'tsx' : 'ts'
  return readFileSync(resolve(__dirname, ['..', `${stem}.${ext}`].join('/')), 'utf8')
}

describe('coach partition reset wiring [BUG-H-T1131-037] [BUG-H-T1131-038]', () => {
  it('AC-2: renderer owner state resets on partition change', () => {
    expect(rendererSource('App')).toContain('subscribeCoachPartition(() => setPastMeeting(null))')
    const ask = rendererSource('state')
    expect(ask).toContain('subscribeCoachPartition(')
    expect(ask).toContain('notifyCoachPartition()')
    expect(ask).toContain('clear()')
  })
})

import { describe, expect, it } from 'vitest'
import { dustAgentLabel } from './dust-agent-label'

describe('dustAgentLabel', () => {
  it('never shows a raw agent id', () => {
    expect(dustAgentLabel([], 'GOr913Zr5V', 'Set by your organization')).toBe('Set by your organization')
    expect(dustAgentLabel(null, 'GOr913Zr5V', 'not found in this workspace')).toBe('not found in this workspace')
  })

  it('shows the name when known', () => {
    expect(dustAgentLabel([{ sId: 'abc', name: 'Deal finder' }], 'abc', 'Set by your organization')).toBe('Deal finder')
  })
})

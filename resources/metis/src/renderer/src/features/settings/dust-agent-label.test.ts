import { describe, expect, it } from 'vitest'
import { dustAgentLabel, dustAgentMissingFallback } from './dust-agent-label'

describe('dustAgentMissingFallback', () => {
  it('stays neutral while the agent list has not loaded, so a saved agent is not called missing', () => {
    expect(dustAgentMissingFallback(null)).toBe('your saved agent')
    expect(dustAgentMissingFallback(undefined)).toBe('your saved agent')
  })

  it('says not found only once the workspace list has loaded without the agent', () => {
    expect(dustAgentMissingFallback([])).toBe('not found in this workspace')
    expect(dustAgentMissingFallback([{ sId: 'abc', name: 'Deal finder' }])).toBe('not found in this workspace')
  })
})

describe('dustAgentLabel', () => {
  it('never shows a raw agent id', () => {
    expect(dustAgentLabel([], 'GOr913Zr5V', 'Set by your organization')).toBe('Set by your organization')
    expect(dustAgentLabel(null, 'GOr913Zr5V', 'not found in this workspace')).toBe('not found in this workspace')
  })

  it('shows the name when known', () => {
    expect(dustAgentLabel([{ sId: 'abc', name: 'Deal finder' }], 'abc', 'Set by your organization')).toBe('Deal finder')
  })
})

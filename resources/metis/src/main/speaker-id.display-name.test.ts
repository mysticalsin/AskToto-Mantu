import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' }, powerMonitor: { on() {} } }))
vi.mock('./logger', () => ({
  mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  auditLog: vi.fn()
}))

import { mainLog } from './logger'
import { speakerNameForTranscript } from './speaker-id'

describe('speakerNameForTranscript', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('shows a trimmed display label and otherwise keeps the cluster key', () => {
    expect(speakerNameForTranscript({ name: 'Speaker 1', displayName: 'Mina Cho' })).toBe('Mina Cho')
    expect(speakerNameForTranscript({ name: 'Speaker 1', displayName: '  Mina Cho  ' })).toBe('Mina Cho')
    expect(speakerNameForTranscript({ name: 'Speaker 1' })).toBe('Speaker 1')
    expect(speakerNameForTranscript({ name: 'Speaker 1', displayName: '   ' })).toBe('Speaker 1')
    expect(speakerNameForTranscript({ name: 'Speaker 1', displayName: '\t\n' })).toBe('Speaker 1')
    expect(speakerNameForTranscript({ name: ' Speaker 1 ', displayName: '   ' })).toBe(' Speaker 1 ')
  })

  it('keeps the cluster key when the display label is missing or not text', () => {
    expect(speakerNameForTranscript({ name: 'Speaker 1', displayName: undefined })).toBe('Speaker 1')
    expect(
      speakerNameForTranscript({ name: 'Speaker 1', displayName: null as unknown as string })
    ).toBe('Speaker 1')
    expect(
      speakerNameForTranscript({ name: 'Speaker 1', displayName: 12 as unknown as string })
    ).toBe('Speaker 1')
  })

  it('does not log the label', () => {
    speakerNameForTranscript({ name: 'Speaker 1', displayName: 'Mina Cho' })
    expect(mainLog.info).not.toHaveBeenCalled()
    expect(mainLog.warn).not.toHaveBeenCalled()
    expect(mainLog.error).not.toHaveBeenCalled()
  })
})

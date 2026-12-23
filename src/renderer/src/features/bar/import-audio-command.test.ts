import { afterEach, describe, expect, it, vi } from 'vitest'
import { importMeetingAudioFromCommand } from './useCommandPalette'

afterEach(() => vi.unstubAllGlobals())

describe('the import audio quick command says why it could not run', () => {
  it.each([
    ['the picker refuses', { importAudioPick: async () => ({ error: 'Imports are turned off.' }) }],
    [
      'the batch start rejects',
      {
        importAudioPick: async () => ({ token: 't1' }),
        importAudioStartBatch: async () => Promise.reject(new Error('Could not start.'))
      }
    ]
  ])('opens History when %s', async (_name, toto) => {
    vi.stubGlobal('window', { toto })
    const openHistory = vi.fn()
    await importMeetingAudioFromCommand(openHistory)
    expect(openHistory).toHaveBeenCalledOnce()
  })

  it('stays put when the person cancels the picker', async () => {
    vi.stubGlobal('window', { toto: { importAudioPick: async () => ({ cancelled: true }) } })
    const openHistory = vi.fn()
    await importMeetingAudioFromCommand(openHistory)
    expect(openHistory).not.toHaveBeenCalled()
  })
})

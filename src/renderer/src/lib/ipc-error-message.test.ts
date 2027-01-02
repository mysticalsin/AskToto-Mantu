import { describe, expect, it } from 'vitest'
import { ipcErrorMessage } from './save-failure'

describe('ipcErrorMessage', () => {
  it('keeps only the sentence main threw', () => {
    const wrapped = new Error(
      "Error invoking remote method 'import-audio:start-batch': Error: That file is not an audio or video recording."
    )
    expect(ipcErrorMessage(wrapped, 'Could not start the imports.')).toBe(
      'That file is not an audio or video recording.'
    )
    expect(ipcErrorMessage('nothing', 'Could not start the imports.')).toBe('Could not start the imports.')
  })
})

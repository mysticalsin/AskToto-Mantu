import { describe, expect, it } from 'vitest'
import { displayedPackState, downloadsTurnedOffNote } from './speech-pack-section-state'

describe('an engine that already has its model', () => {
  it('is not reported as not downloaded when the model came with the install', () => {
    expect(displayedPackState('not-installed', 'ready')).toBe('Ready')
  })

  it('still says not downloaded when no model is there', () => {
    expect(displayedPackState('not-installed', 'model-needed')).toBe('Model needed')
    expect(displayedPackState('not-installed', undefined)).toBe('Engine status unavailable')
  })

  it('does not say downloads are turned off when there is nothing to download', () => {
    expect(downloadsTurnedOffNote(false, true, false, true)).toBeNull()
    expect(downloadsTurnedOffNote(false, true, false, false)).toBe('Downloads are turned off.')
  })
})

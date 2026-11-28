import { describe, expect, it } from 'vitest'
import { settingsTabAfterRequest } from './settings-tab-request'

describe('settingsTabAfterRequest', () => {
  it('stays put when this request was already applied and the person is on that tab', () => {
    expect(
      settingsTabAfterRequest({ current: 'meetings', requested: 'meetings', request: 1, seen: 1 })
    ).toEqual({ tab: 'meetings', seen: 1 })
  })

  it('follows a tab name that arrived without a new request number', () => {
    expect(
      settingsTabAfterRequest({ current: 'audio', requested: 'meetings', request: 1, seen: 1 })
    ).toEqual({ tab: 'meetings', seen: 1 })
  })

  it('follows the same tab again when the request number moves', () => {
    expect(
      settingsTabAfterRequest({ current: 'audio', requested: 'meetings', request: 2, seen: 1 })
    ).toEqual({ tab: 'meetings', seen: 2 })
  })

  it('follows a different tab even when the request number did not move', () => {
    expect(
      settingsTabAfterRequest({ current: 'audio', requested: 'ai', request: 2, seen: 2 })
    ).toEqual({ tab: 'ai', seen: 2 })
  })

  it('an open with no tab does not pull the person back', () => {
    expect(
      settingsTabAfterRequest({ current: 'audio', requested: null, request: 3, seen: 2 })
    ).toEqual({ tab: 'audio', seen: 3 })
  })
})

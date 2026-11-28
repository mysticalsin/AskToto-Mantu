import { describe, expect, it } from 'vitest'
import { settingsTabAfterRequest } from './settings-tab-request'

describe('settingsTabAfterRequest', () => {
  it('stays put when this request was already applied and the person is on that tab', () => {
    expect(
      settingsTabAfterRequest({ current: 'meetings', requested: 'meetings', request: 1, seen: 1 })
    ).toEqual({ tab: 'meetings', seen: 1, clearSearch: false })
  })

  it('follows a tab name that arrived without a new request number and clears a stale search', () => {
    expect(
      settingsTabAfterRequest({ current: 'audio', requested: 'meetings', request: 1, seen: 1 })
    ).toEqual({ tab: 'meetings', seen: 1, clearSearch: true })
  })

  it('follows the same tab again when the request number moves and clears a stale search', () => {
    expect(
      settingsTabAfterRequest({ current: 'audio', requested: 'meetings', request: 2, seen: 1 })
    ).toEqual({ tab: 'meetings', seen: 2, clearSearch: true })
  })

  it('follows a different tab even when the request number did not move', () => {
    expect(
      settingsTabAfterRequest({ current: 'audio', requested: 'ai', request: 2, seen: 2 })
    ).toEqual({ tab: 'ai', seen: 2, clearSearch: true })
  })

  it('an open with no tab does not pull the person back or clear the search', () => {
    expect(
      settingsTabAfterRequest({ current: 'audio', requested: null, request: 3, seen: 2 })
    ).toEqual({ tab: 'audio', seen: 3, clearSearch: false })
  })
})

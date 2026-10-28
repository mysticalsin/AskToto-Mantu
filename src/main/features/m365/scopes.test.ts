import { describe, expect, it } from 'vitest'
import { assertAllowedM365Scope, M365_BASE_SCOPES, m365Scopes } from './scopes'

describe('m365 scopes', () => {
  it('base set is openid, profile, offline_access, User.Read', () => {
    expect([...M365_BASE_SCOPES]).toEqual(['openid', 'profile', 'offline_access', 'User.Read'])
    expect(m365Scopes({})).toEqual(['openid', 'profile', 'offline_access', 'User.Read'])
  })

  it('adds only the narrow per-user read scope for each source', () => {
    expect(m365Scopes({ mail: true })).toContain('Mail.Read')
    expect(m365Scopes({ calendar: true })).toContain('Calendars.Read')
    expect(m365Scopes({ files: true })).toContain('Files.Read')
    expect(m365Scopes({ mail: true, calendar: true, files: true })).toEqual([
      ...M365_BASE_SCOPES,
      'Mail.Read',
      'Calendars.Read',
      'Files.Read'
    ])
  })

  it('there is no sharePoint switch', () => {
    expect(() => m365Scopes({ sharePoint: true } as never)).toThrow()
  })

  it.each([
    'Sites.Read.All',
    'Files.Read.All',
    'Mail.Read.All',
    'Files.ReadWrite',
    'Mail.ReadWrite',
    'Calendars.ReadWrite',
    'https://graph.microsoft.com/.default',
    '.default',
    'Directory.Read.All',
    'files.read.all',
    'Mail.Send',
    ''
  ])('refuses %s', (scope) => {
    expect(() => assertAllowedM365Scope(scope)).toThrow()
  })

  it('accepts the allowed scopes', () => {
    for (const s of ['Mail.Read', 'Calendars.Read', 'Files.Read', 'User.Read', 'openid']) {
      expect(() => assertAllowedM365Scope(s)).not.toThrow()
    }
  })
})

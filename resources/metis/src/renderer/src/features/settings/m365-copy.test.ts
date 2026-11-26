import { describe, expect, it } from 'vitest'
import { M365_STATUSES } from '@shared/m365'
import { CONSENT_CARD, SOURCE_TOGGLES, consentScopes, selectedSources, statusCopy } from './m365-copy'

describe('m365 status copy', () => {
  it('covers all six states with a title and a body', () => {
    expect([...M365_STATUSES].sort()).toEqual(
      ['blocked_by_policy', 'connected', 'expired', 'needs_admin_consent', 'not_configured', 'not_connected'].sort()
    )
    for (const s of M365_STATUSES) {
      const c = statusCopy({ status: s, grantedScopes: [] })
      expect(c.title.length).toBeGreaterThan(3)
      expect(c.body.length).toBeGreaterThan(10)
    }
  })

  it('needs_admin_consent offers the copy-the-admin-link action; no other state does', () => {
    expect(statusCopy({ status: 'needs_admin_consent', grantedScopes: [] }).actions).toContain('copy_admin_link')
    for (const s of M365_STATUSES.filter((x) => x !== 'needs_admin_consent')) {
      expect(statusCopy({ status: s, grantedScopes: [] }).actions).not.toContain('copy_admin_link')
    }
  })

  it('connect is offered when not connected or expired; disconnect only when connected', () => {
    expect(statusCopy({ status: 'not_connected', grantedScopes: [] }).actions).toContain('connect')
    expect(statusCopy({ status: 'expired', grantedScopes: [] }).actions).toContain('connect')
    expect(statusCopy({ status: 'connected', grantedScopes: [] }).actions).toContain('disconnect')
    expect(statusCopy({ status: 'blocked_by_policy', grantedScopes: [] }).actions).toEqual([])
  })

  it('maps closed error codes to plain text and never echoes unknown text', () => {
    const c = statusCopy({ status: 'not_connected', grantedScopes: [], error: 'account_mismatch' })
    expect(c.body).toMatch(/signed in/i)
    const odd = statusCopy({ status: 'not_connected', grantedScopes: [], error: 'Bearer eyJ-fake' as never })
    expect(JSON.stringify(odd)).not.toContain('eyJ-fake')
  })
})

describe('m365 first-run consent card', () => {
  it('lists exactly the narrow scopes per selected source and never a broad one', () => {
    expect(consentScopes({ mail: true, calendar: true, files: true })).toEqual([
      'openid',
      'profile',
      'offline_access',
      'User.Read',
      'Mail.Read',
      'Calendars.Read',
      'Files.Read'
    ])
    expect(consentScopes({ mail: false, calendar: false, files: false })).toEqual([
      'openid',
      'profile',
      'offline_access',
      'User.Read'
    ])
    expect(consentScopes({ mail: true, calendar: false, files: false })).toEqual([
      'openid',
      'profile',
      'offline_access',
      'User.Read',
      'Mail.Read'
    ])
    const all = JSON.stringify([CONSENT_CARD, SOURCE_TOGGLES])
    expect(all).not.toMatch(/\.All|ReadWrite|\.default/)
  })

  it('does not claim Ask uses Microsoft 365, and shows the offline-access scope (REVIEW-S1419-P2-4, P3-6)', () => {
    const text = CONSENT_CARD.lines.join(' ')
    expect(text).toMatch(/Ask does not search Microsoft 365/)
    expect(text).toMatch(/offline_access/)
    expect(text).toMatch(/read-only/i)
    const copy = JSON.stringify(M365_STATUSES.map((s) => statusCopy({ status: s, grantedScopes: [] })))
    expect(copy).not.toMatch(/Ask can read|let Ask|Graph when it does/i)
  })

  it('the policy-off state says it is not turned on, not that the organisation blocked it', () => {
    const c = statusCopy({ status: 'blocked_by_policy', grantedScopes: [] })
    expect(c.title).toBe('Not turned on by your organisation')
    expect(c.title).not.toMatch(/blocked/i)
  })

  it('toggles are mail, calendar and files only; SharePoint is never offered (decision (c))', () => {
    expect(SOURCE_TOGGLES.map((t) => t.source)).toEqual(['mail', 'calendar', 'files'])
    expect(JSON.stringify(SOURCE_TOGGLES)).not.toMatch(/sharepoint/i)
    expect(selectedSources({ mail: true, calendar: false, files: true })).toEqual({
      mail: true,
      calendar: false,
      files: true
    })
  })
})

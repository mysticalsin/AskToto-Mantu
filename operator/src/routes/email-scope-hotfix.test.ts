import { describe, expect, it } from 'vitest'
import { resolveSeatToGroup } from './groups'
import { seatInScope } from './integrations-seat'
import { memoryStore, type GroupMemberRow, type IssuedLicenseRow } from '../store'

// SEC-T H1 hotfix: a device-claimed sso_email is unverified, so e-mail group membership must grant nothing.
const NOW = 1_800_000_000_000
const CLAIMED = 'cfo@example.test'

function member(kind: 'email' | 'device', value: string, groupId = 'g-cfo'): GroupMemberRow {
  return { group_id: groupId, member: value, kind, added_at: NOW, added_by: 'owner@example.test' }
}

describe('SEC-T H1 hotfix: claimed e-mail grants no group scope', () => {
  it('seatInScope: e-mail member does not grant, device-id member still does', async () => {
    const store = memoryStore()
    await store.putGroupMember(member('email', CLAIMED))
    const scope = { groups: ['g-cfo'] }
    expect(await seatInScope(store, scope, { device_id: 'dev-attacker', sso_email: CLAIMED }, null)).toBe(false)
    expect(await seatInScope(store, scope, { device_id: 'dev-attacker', sso_email: CLAIMED.toUpperCase() }, null)).toBe(
      false
    )
    await store.putGroupMember(member('device', 'dev-legit'))
    expect(await seatInScope(store, scope, { device_id: 'dev-legit', sso_email: null }, null)).toBe(true)
    expect(await seatInScope(store, scope, { device_id: 'dev-attacker', sso_email: CLAIMED }, null)).toBe(false)
  })

  it('resolveSeatToGroup: e-mail member does not resolve, device-id member still does', () => {
    const tiers = new Map([['g-cfo', 'metis']])
    const seat = { device_id: 'dev-attacker', license_jti: null, sso_email: CLAIMED }
    expect(resolveSeatToGroup(seat, new Map(), [member('email', CLAIMED)], tiers, NOW)).toBeNull()
    expect(
      resolveSeatToGroup(
        { ...seat, device_id: 'dev-legit' },
        new Map(),
        [member('email', CLAIMED), member('device', 'dev-legit')],
        tiers,
        NOW
      )
    ).toEqual({ groupId: 'g-cfo', tier: 'metis' })
  })

  it('resolveSeatToGroup: licence-based grouping still works', () => {
    const issued = {
      jti: '0123456789abcdef',
      group_id: 'g-cfo',
      tier: 'metis',
      exp: Math.floor(NOW / 1000) + 3600,
      revoked: 0
    } as unknown as IssuedLicenseRow
    const seat = { device_id: 'dev-licensed', license_jti: '0123456789abcdef', sso_email: null }
    const out = resolveSeatToGroup(
      seat,
      new Map([['0123456789abcdef', issued]]),
      [],
      new Map([['g-cfo', 'metis']]),
      NOW
    )
    expect(out?.groupId).toBe('g-cfo')
  })
})

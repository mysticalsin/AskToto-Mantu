import { describe, expect, it } from 'vitest'
import { memoryStore } from '../store'
import { seatInScope } from './integrations-seat'

const NOW = 1_725_000_000_000

describe('seatInScope: group membership by e-mail needs a verified identity (SEC-T H1)', () => {
  async function storeWithCfoGroup() {
    const store = memoryStore()
    await store.putGroupMember({
      group_id: 'grp-cfo',
      member: 'cfo@example.test',
      kind: 'email',
      added_at: NOW,
      added_by: null
    })
    return store
  }

  it('does not grant a group integration from a device-claimed sso_email', async () => {
    const store = await storeWithCfoGroup()
    const seat = { device_id: 'device-mallory', sso_email: 'cfo@example.test', sso_verified_email: null }
    expect(await seatInScope(store, { groups: ['grp-cfo'] }, seat, 'metis')).toBe(false)
  })

  it('does not let a claimed sso_email override a different verified e-mail', async () => {
    const store = await storeWithCfoGroup()
    const seat = {
      device_id: 'device-mallory',
      sso_email: 'cfo@example.test',
      sso_verified_email: 'mallory@example.test'
    }
    expect(await seatInScope(store, { groups: ['grp-cfo'] }, seat, 'metis')).toBe(false)
  })

  it('grants the group integration to a seat whose Worker-verified e-mail is a member', async () => {
    const store = await storeWithCfoGroup()
    const seat = { device_id: 'device-cfo', sso_email: null, sso_verified_email: 'CFO@example.test' }
    expect(await seatInScope(store, { groups: ['grp-cfo'] }, seat, 'metis')).toBe(true)
  })

  it('still grants by device-id membership', async () => {
    const store = memoryStore()
    await store.putGroupMember({ group_id: 'grp-x', member: 'device-1', kind: 'device', added_at: NOW, added_by: null })
    expect(await seatInScope(store, { groups: ['grp-x'] }, { device_id: 'device-1', sso_email: null }, null)).toBe(true)
  })
})

import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  status: { signedIn: false, configured: false, enforced: false, email: undefined as string | undefined },
  tenant: null as string | null
}))
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/synthetic/profile' },
  safeStorage: { isEncryptionAvailable: () => false },
  webContents: { fromFrame: () => ({ id: 1 }) }
}))
vi.mock('node:fs/promises', () => ({
  readFile: async () => Buffer.alloc(32, 9),
  writeFile: async () => undefined,
  mkdir: async () => undefined,
  rename: async () => undefined
}))
vi.mock('../auth', () => ({
  authSessionGeneration: () => 1,
  authTenantId: () => state.tenant,
  authStatus: () => state.status
}))

import { createMainOwnerSessionAuthority } from './owner-session-authority'

const frame = { processId: 1, routingId: 2 }

async function ready() {
  const authority = createMainOwnerSessionAuthority(() => 0)
  await new Promise((r) => setTimeout(r, 25))
  return authority
}

beforeEach(() => {
  state.status = { signedIn: false, configured: false, enforced: false, email: undefined }
  state.tenant = null
})

describe('local single-user session under the no-SSO pass-through', () => {
  it('mints an owner session when the pass-through is legitimately active', async () => {
    const authority = await ready()
    const ref = authority.mint(frame, 0)
    expect(ref).not.toBeNull()
    expect(authority.currentOwnerKey()).toMatch(/^[0-9a-f]{64}$/)
    expect(authority.currentTenantKey()).toMatch(/^[0-9a-f]{64}$/)
    expect(authority.validate(ref!, frame)).toEqual({ ok: true })
  })

  it('stays signed out when SSO is configured and nobody has signed in', async () => {
    state.status = { signedIn: false, configured: true, enforced: false, email: undefined }
    const authority = await ready()
    expect(authority.mint(frame, 0)).toBeNull()
    expect(authority.currentOwnerKey()).toBeNull()
  })

  it('stays signed out when packaged without config and without allowNoSso (enforced)', async () => {
    state.status = { signedIn: false, configured: false, enforced: true, email: undefined }
    const authority = await ready()
    expect(authority.mint(frame, 0)).toBeNull()
  })

  it('a real sign-in still wins over the local owner', async () => {
    const local = await ready()
    const localKey = (local.mint(frame, 0), local.currentOwnerKey())
    state.status = { signedIn: true, configured: true, enforced: true, email: 'a@example.invalid' }
    state.tenant = 'tenant-a'
    expect(local.currentOwnerKey()).not.toBe(localKey)
    expect(local.mint(frame, 0)).not.toBeNull()
  })
})

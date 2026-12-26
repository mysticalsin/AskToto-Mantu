/**
 * BUG-H-T503-001. A signed-out second profile must hit the profile boundary before requireAuth
 * side effects, and must not delete the member-licence cache. The Dust probe half is gone with
 * the channel.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import type { MemberLicenseStatus } from '@shared/license-types'
import { registerSignedOutProfileIpc } from '../ipc/signed-out-profile-ipc'

const STATUS = { state: 'unlicensed' } as MemberLicenseStatus

describe('signed-out IPC stays closed', () => {
  it('AC-1: second profile fails closed before requireAuth side effects', () => {
    const root = mkdtempSync(join(tmpdir(), 'asktoto-sweep-licence-'))
    const cache = join(root, 'member-license-cache.json')
    writeFileSync(cache, '{"org":"profile-a"}', { mode: 0o600 })
    const order: string[] = []
    let boundary = 0
    const handlers = new Map<string, (event: unknown) => unknown>()
    const requireAuth = vi.fn(() => {
      order.push('requireAuth')
      return true
    })
    const deactivate = vi.fn(() => {
      rmSync(cache)
      return { state: 'licensed' } as MemberLicenseStatus
    })
    registerSignedOutProfileIpc({
      ipcMain: { handle: (channel, fn) => void handlers.set(channel, fn as (event: unknown) => unknown) },
      assertMainWindow: vi.fn(),
      requireAuth,
      signedIn: () => false,
      profileBoundary: () => {
        order.push('boundary')
        return boundary
      },
      deactivateMemberLicense: deactivate,
      memberLicenseStatus: () => STATUS
    })
    boundary = 1
    order.length = 0
    try {
      expect(handlers.get(IPC.memberLicenseDeactivate)?.({})).toEqual(STATUS)
      expect(existsSync(cache)).toBe(true)
      expect(deactivate).not.toHaveBeenCalled()
      expect(requireAuth).not.toHaveBeenCalled()
      expect(order[0]).toBe('boundary')
      expect(order).not.toContain('requireAuth')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

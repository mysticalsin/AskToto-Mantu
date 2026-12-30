import { describe, expect, it, vi } from 'vitest'
import { MONID_PREP_IPC } from '@shared/monid-prep'
import { registerMonidPrepIpc } from './monid-prep-ipc'
import type { AuthorizeSender } from './sender-auth'

type Handler = (event: unknown, arg?: unknown) => Promise<unknown>

function setupIpc(overrides: Partial<Parameters<typeof registerMonidPrepIpc>[0]> = {}) {
  const handlers = new Map<string, Handler>()
  let storedKey = ''
  const reset = vi.fn()
  const syncSecondBrain = vi.fn(async () => ({
    ok: true,
    foundationPeoplePaths: ['people/alice.md'],
    vaultNotePath: null
  }))
  registerMonidPrepIpc({
    ipcMain: {
      handle: (channel: string, fn: unknown) => {
        handlers.set(channel, fn as Handler)
      }
    },
    authorizeSender: vi.fn() as unknown as AuthorizeSender,
    requireAuth: () => true,
    hasKey: () => storedKey.length > 0,
    saveKey: (k) => {
      storedKey = k
    },
    clearKey: () => {
      storedKey = ''
      return true
    },
    getConfig: () => ({ enabled: true, autoSecondBrain: true, vaultSyncFolder: '' }),
    client: {
      checkWallet: vi.fn(async () => ({
        ok: true,
        workspaceName: 'Test WS',
        balanceUsd: 0.95,
        heldUsd: 0
      }))
    },
    prep: {
      enrichPerson: vi.fn(),
      enrichCompany: vi.fn(),
      enrichMeeting: vi.fn(async (req) => ({
        ok: true,
        subject: req.subject,
        generatedAtIso: '2026-12-12T18:00:00.000Z',
        company: null,
        people: [],
        estimatedCostUsd: 0.01
      })),
      reset
    },
    syncSecondBrain,
    ...overrides
  })
  return { handlers, reset, syncSecondBrain, getStoredKey: () => storedKey }
}

describe('registerMonidPrepIpc', () => {
  it('saves and validates a key and clears it immediately if Monid rejects it', async () => {
    const good = setupIpc()
    const saved = (await good.handlers.get(MONID_PREP_IPC.saveKey)!({}, { apiKey: 'test-mcp-key-123' })) as {
      configured: boolean
      balanceUsd: number
    }
    expect(saved.configured).toBe(true)
    expect(saved.balanceUsd).toBe(0.95)
    expect(good.getStoredKey()).toBe('test-mcp-key-123')

    const bad = setupIpc({
      client: {
        checkWallet: vi.fn(async () => ({
          ok: false,
          workspaceName: null,
          balanceUsd: null,
          heldUsd: null,
          error: 'Monid API key was rejected.'
        }))
      }
    })
    const rejected = (await bad.handlers.get(MONID_PREP_IPC.saveKey)!(
      {},
      { apiKey: 'placeholder-not-a-real-key' }
    )) as {
      configured: boolean
      error?: string
    }
    expect(rejected.configured).toBe(false)
    expect(rejected).toHaveProperty('notSaved', true)
    expect(rejected.error).toContain('rejected')
    expect(bad.getStoredKey()).toBe('')
  })

  it('refuses private or confidential meetings on enrichMeeting', async () => {
    const ctx = setupIpc({
      hasKey: () => true,
      resolveMeetingAttendees: async () => ({ attendees: [], restricted: true })
    })
    const res = (await ctx.handlers.get(MONID_PREP_IPC.enrichMeeting)!(
      {},
      { subject: 'Confidential HR', attendees: [], includePosts: false }
    )) as { ok: boolean; error?: string }
    expect(res.ok).toBe(false)
    expect(res.error).toContain('Private or confidential')
  })

  it('refuses private or confidential meetings even when explicit attendees are supplied', async () => {
    const ctx = setupIpc({
      hasKey: () => true,
      resolveMeetingAttendees: async () => ({ attendees: [], restricted: true })
    })
    const res = (await ctx.handlers.get(MONID_PREP_IPC.enrichMeeting)!(
      {},
      {
        subject: 'Confidential HR',
        attendees: [{ name: 'External Legal', email: 'counsel@external.example' }],
        includePosts: false
      }
    )) as { ok: boolean; error?: string }
    expect(res.ok).toBe(false)
    expect(res.error).toContain('Private or confidential')
  })

  it('excludes internal Mantu and own-domain contacts from enrichPerson and enrichMeeting', async () => {
    const ctx = setupIpc({
      hasKey: () => true,
      ownDomains: () => ['mantu.com', 'amaris.com']
    })
    const personRes = (await ctx.handlers.get(MONID_PREP_IPC.enrichPerson)!(
      {},
      { name: 'Internal Colleague', email: 'colleague@amaris.com' }
    )) as { ok: boolean; error?: string }
    expect(personRes.ok).toBe(false)
    expect(personRes.error).toContain('Internal')

    const meetingRes = (await ctx.handlers.get(MONID_PREP_IPC.enrichMeeting)!(
      {},
      {
        subject: 'Internal Sync',
        attendees: [{ name: 'Colleague', email: 'peer@mantu.com' }],
        includePosts: false
      }
    )) as { ok: boolean; error?: string }
    expect(meetingRes.ok).toBe(false)
    expect(meetingRes.error).toContain('external attendees')
  })
})

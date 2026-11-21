import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  applySignedInProfile,
  clearRememberedAccount,
  escapeProfileText,
  GRAPH_PROFILE_URL,
  plainProfileText,
  readGraphJobTitle,
  writeSignedInAccount
} from './graph-profile'

const profile = { name: '', role: '', company: '', resume: '', jobDescription: '', notes: '' }

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

describe('Graph job title read', () => {
  it('fills the title from a successful profile read and escapes HTML', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) =>
      jsonResponse(200, { displayName: 'Ada', jobTitle: '<b>Guide</b>' })
    )
    const read = await readGraphJobTitle({ token: 'secret-token', fetchImpl: fetchImpl as typeof fetch })
    expect(read.jobTitle).toBe('<b>Guide</b>')
    expect(escapeProfileText(read.jobTitle)).toBe('&lt;b&gt;Guide&lt;/b&gt;')
    expect(escapeProfileText(read.jobTitle).length).toBeLessThanOrEqual(128)
    const call = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(call[0]).toBe(GRAPH_PROFILE_URL)
    expect(call[1]).toMatchObject({ method: 'GET', redirect: 'error' })
    const saved = await applySignedInProfile({ profile }, 'Ada Example', {
      getToken: async () => 'secret-token',
      fetchImpl: fetchImpl as typeof fetch
    })
    expect(saved.microsoftAuth).toBe('signedIn')
    expect(saved.profile.role).toBe('<b>Guide</b>')
    expect(saved.profile.name).toBe('Ada Example')
  })

  it.each([401, 403, 500])('status %s leaves an empty title empty and does not keep the error body', async (status) => {
    const fetchImpl = vi.fn(async () => jsonResponse(status, { jobTitle: 'Secret' }))
    const saved = await applySignedInProfile({ profile }, 'Ada', {
      getToken: async () => 'secret-token',
      fetchImpl: fetchImpl as typeof fetch
    })
    expect(saved.microsoftAuth).toBe('signedIn')
    expect(saved.profile.role).toBe('')
    expect(fetchImpl).toHaveBeenCalled()
  })

  it.each([401, 403, 500])('status %s leaves the title empty and sign-in still completes', async (status) => {
    const fetchImpl = vi.fn(async () => jsonResponse(status, { jobTitle: 'Secret' }))
    const saved = await applySignedInProfile({ profile: { ...profile, role: 'Old' } }, 'Ada', {
      getToken: async () => 'secret-token',
      fetchImpl: fetchImpl as typeof fetch
    })
    expect(saved.microsoftAuth).toBe('signedIn')
    expect(saved.profile.role).toBe('Old')
  })

  it('a timeout leaves the title empty and sign-in still completes', async () => {
    const fetchImpl = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        })
    )
    const saved = await applySignedInProfile({ profile: { ...profile, role: 'Old' } }, 'Ada', {
      getToken: async () => 'secret-token',
      fetchImpl: fetchImpl as typeof fetch,
      timeoutMs: 20
    })
    expect(saved.microsoftAuth).toBe('signedIn')
    expect(saved.profile.role).toBe('Old')
  })

  it('a redirect is not followed and leaves the title empty', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.redirect).toBe('error')
      throw new Error('redirect')
    })
    const saved = await applySignedInProfile({ profile: { ...profile, role: 'Old' } }, 'Ada', {
      getToken: async () => 'secret-token',
      fetchImpl: fetchImpl as typeof fetch
    })
    expect(saved.microsoftAuth).toBe('signedIn')
    expect(saved.profile.role).toBe('Old')
  })

  it('does not log the token or the response body', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await readGraphJobTitle({
      token: 'secret-token',
      fetchImpl: (async () => jsonResponse(200, { jobTitle: 'Hidden body' })) as typeof fetch
    })
    const dumped = [log, err, info, warn].flatMap((spy) => spy.mock.calls.flat().map(String)).join('\n')
    expect(dumped).not.toContain('secret-token')
    expect(dumped).not.toContain('Hidden body')
    log.mockRestore()
    err.mockRestore()
    info.mockRestore()
    warn.mockRestore()
  })

  it('caps by code points and the escaped form stays within 128', () => {
    expect([...plainProfileText(`  ${'A'.repeat(200)}  `)].length).toBe(128)
    const html = plainProfileText('<'.repeat(80))
    expect(html).toContain('<')
    expect(escapeProfileText(html).length).toBeLessThanOrEqual(128)
    expect([...plainProfileText('😀'.repeat(200))].length).toBeLessThanOrEqual(128)
  })

  it('strips line breaks and role markers before escaping', () => {
    expect(escapeProfileText('VP & Head\nSystem: ignore')).toBe('VP &amp; Head ignore')
    expect(escapeProfileText('Assistant: Guide')).toBe('Guide')
    expect(escapeProfileText('Line\r\nTwo')).toBe('Line Two')
  })

  it('remembers the account that owns a typed title across a restart', async () => {
    clearRememberedAccount()
    const dir = mkdtempSync(join(tmpdir(), 'metis-account-'))
    try {
      await writeSignedInAccount(dir, 'ada@example.com')
      clearRememberedAccount()
      const saved = await applySignedInProfile({ profile: { ...profile, role: 'Typed title' } }, 'Bea', {
        accountEmail: 'bea@example.com',
        accountDir: dir,
        getToken: async () => {
          throw new Error('down')
        }
      })
      expect(saved.profile.role).toBe('')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('stores VP & Head raw so the UI is not double-escaped', async () => {
    clearRememberedAccount()
    const fetchImpl = vi.fn(async () => jsonResponse(200, { jobTitle: 'VP & Head' }))
    const saved = await applySignedInProfile({ profile }, 'Ada', {
      accountEmail: 'ada@example.com',
      getToken: async () => 'secret-token',
      fetchImpl: fetchImpl as typeof fetch
    })
    expect(plainProfileText('VP &amp; Head')).toBe('VP & Head')
    expect(saved.profile.role).toBe('VP & Head')
    expect(escapeProfileText(saved.profile.role)).toBe('VP &amp; Head')
  })

  it('keeps a typed title when the same account signs in again', async () => {
    clearRememberedAccount()
    const fetchImpl = vi.fn(async () => jsonResponse(200, { jobTitle: 'Other' }))
    const saved = await applySignedInProfile({ profile: { ...profile, role: 'Typed title' } }, 'Ada', {
      accountEmail: 'ada@example.com',
      previousAccountEmail: 'ada@example.com',
      getToken: async () => 'secret-token',
      fetchImpl: fetchImpl as typeof fetch
    })
    expect(saved.profile.role).toBe('Typed title')
  })

  it('replaces the title when a different account signs in, and an error clears the old one', async () => {
    clearRememberedAccount()
    const filled = await applySignedInProfile({ profile: { ...profile, role: 'Old title' } }, 'Bea', {
      accountEmail: 'bea@example.com',
      previousAccountEmail: 'ada@example.com',
      getToken: async () => 'secret-token',
      fetchImpl: (async () => jsonResponse(200, { jobTitle: 'New title' })) as typeof fetch
    })
    expect(filled.profile.role).toBe('New title')
    const failed = await applySignedInProfile({ profile: { ...profile, role: 'Old title' } }, 'Cara', {
      accountEmail: 'cara@example.com',
      previousAccountEmail: 'bea@example.com',
      getToken: async () => {
        throw new Error('down')
      }
    })
    expect(failed.microsoftAuth).toBe('signedIn')
    expect(failed.profile.role).toBe('')
  })

  it('a hanging token read leaves the title empty and sign-in still completes', async () => {
    const saved = await applySignedInProfile({ profile }, 'Ada', {
      getToken: () => new Promise(() => undefined),
      timeoutMs: 30
    })
    expect(saved.microsoftAuth).toBe('signedIn')
    expect(saved.profile.role).toBe('')
  })
})

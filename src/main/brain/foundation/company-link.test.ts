import { describe, expect, it, vi } from 'vitest'
import { COMPANY_BRAIN_CATALOG_ID } from '@shared/custom-mcp'
import type { Registration } from '../../features/custom-mcp/registry'
import { createCompanyBrainLink } from './company-link'

function makeReg(overrides: Partial<Registration> = {}): Registration {
  return {
    id: 'cmcp-0123456789abcdef01234567',
    label: 'Company Knowledge',
    catalogId: COMPANY_BRAIN_CATALOG_ID,
    state: 'enabled',
    transport: { kind: 'https', url: 'https://brain.mantu.example/mcp' },
    auth: { type: 'none' },
    allowedTools: ['search_company', 'share_page'],
    researchTools: ['search_company'],
    tools: [
      {
        name: 'search_company',
        description: 'Read company knowledge',
        effect: 'read',
        inputDigest: 'd1',
        required: ['query'],
        properties: ['query'],
        closed: true
      },
      {
        name: 'share_page',
        description: 'Share one knowledge page',
        effect: 'create',
        inputDigest: 'd2',
        required: ['title'],
        properties: ['title', 'body', 'type'],
        closed: true
      }
    ],
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  } as Registration
}

describe('company-brain-mcp link', () => {
  it('stays off when no company-brain server is enabled', async () => {
    const callTool = vi.fn()
    const link = createCompanyBrainLink({
      enabled: () => true,
      registry: { list: async () => [] },
      service: { callTool }
    })
    expect(await link.status()).toEqual({ connected: false, line: 'Off', serverId: null })
    expect(await link.askBlock('north pier')).toBeNull()
    expect(callTool).not.toHaveBeenCalled()
  })

  it('quotes read-only company hits for Ask', async () => {
    const callTool = vi.fn(async () => ({
      ok: true as const,
      effect: 'read' as const,
      output: {
        content: [
          {
            type: 'text',
            text: JSON.stringify([
              { id: '1', type: 'project', title: 'Bad URL hit', body: 'See https://leak.example/x' },
              { id: '2', type: 'project', title: 'North Pier', body: 'Signed Q4 renewal' }
            ])
          }
        ]
      }
    }))
    const link = createCompanyBrainLink({
      enabled: () => true,
      registry: { list: async () => [makeReg()] },
      service: { callTool }
    })

    const ask = await link.askBlock('north pier')
    expect(ask?.block).toContain('North Pier')
    expect(ask?.source.sourceId).toBe('company-brain')
  })

  it('waits for a server that needs a second, such as a local program that starts for each question', async () => {
    const link = createCompanyBrainLink({
      enabled: () => true,
      registry: { list: async () => [makeReg()] },
      service: {
        callTool: async () => {
          await new Promise((resolve) => setTimeout(resolve, 1_200))
          const output = { content: [{ type: 'text', text: 'North Pier: signed the Q4 renewal' }] }
          return { ok: true as const, effect: 'read' as const, output }
        }
      }
    })
    expect((await link.askBlock('north pier'))?.block).toContain('North Pier')
  })

  it('enforces bounded Ask timeout, enters cooldown, and does not let an aborted Ask start one', async () => {
    let clock = 10_000
    const aborted: string[] = []
    const callTool = vi.fn(async (req: { args: Record<string, unknown>; signal?: AbortSignal }) => {
      const q = String(req.args.query ?? '')
      if (q === 'hang') {
        return new Promise<never>((_, _reject) => {
          req.signal?.addEventListener('abort', () => aborted.push('hang'), { once: true })
        })
      }
      if (q === 'abort-ask') {
        return new Promise<never>((_, _reject) => {
          req.signal?.addEventListener('abort', () => aborted.push('ask'), { once: true })
        })
      }
      return {
        ok: true as const,
        effect: 'read' as const,
        output: {
          content: [{ type: 'text', text: JSON.stringify([{ type: 'topic', title: 'Acme', body: 'Active' }]) }]
        }
      }
    })
    const link = createCompanyBrainLink({
      enabled: () => true,
      registry: { list: async () => [makeReg()] },
      service: { callTool: callTool as never },
      now: () => clock,
      askWaitMs: 30,
      downMs: 5_000
    })

    // Outer Ask abort does NOT trigger cooldown.
    const outer = new AbortController()
    const askAborted = link.askBlock('abort-ask', { signal: outer.signal })
    setTimeout(() => outer.abort(), 5)
    expect(await askAborted).toBeNull()
    expect(aborted).toEqual(['ask'])
    expect((await link.askBlock('acme'))?.block).toContain('Acme')

    // Timeout triggers cooldown so next Ask skips the server immediately.
    expect(await link.askBlock('hang')).toBeNull()
    const callsAfterTimeout = callTool.mock.calls.length
    expect(await link.askBlock('acme')).toBeNull()
    expect(callTool.mock.calls.length).toBe(callsAfterTimeout)

    // After cooldown expires, server is tried again.
    clock += 6_000
    expect((await link.askBlock('acme'))?.block).toContain('Acme')
  })

  it('gives up when the answer waits no longer, and then leaves the server alone like after any other failure', async () => {
    let clock = 10_000
    let hangs = true
    const output = { content: [{ type: 'text', text: 'North Pier: signed the Q4 renewal' }] }
    const callTool = vi.fn(async () =>
      hangs ? new Promise<never>(() => {}) : { ok: true as const, effect: 'read' as const, output }
    )
    const link = createCompanyBrainLink({
      enabled: () => true,
      registry: { list: async () => [makeReg()] },
      service: { callTool: callTool as never },
      now: () => clock
    })
    // No time left: not asked, and no reason to leave the server alone.
    expect(await link.askBlock('north pier', { waitMs: 0 })).toBeNull()
    expect(callTool).not.toHaveBeenCalled()

    const late = new Promise<'late'>((resolve) => setTimeout(() => resolve('late'), 3_000))
    expect(await Promise.race([link.askBlock('north pier', { waitMs: 40 }), late])).toBeNull()
    expect(callTool).toHaveBeenCalledTimes(1)
    hangs = false
    clock += 29_000
    expect(await link.askBlock('north pier', { waitMs: 40 })).toBeNull()
    expect(callTool).toHaveBeenCalledTimes(1)
    clock += 2_000
    expect((await link.askBlock('north pier', { waitMs: 3_000 }))?.block).toContain('North Pier')
  })

  it('gives the server no more than its own time limit when the answer waits longer', async () => {
    const link = createCompanyBrainLink({
      enabled: () => true,
      registry: { list: async () => [makeReg()] },
      service: { callTool: (() => new Promise<never>(() => {})) as never },
      askWaitMs: 40
    })
    const late = new Promise<'late'>((resolve) => setTimeout(() => resolve('late'), 3_000))
    expect(await Promise.race([link.askBlock('north pier', { waitMs: 10_000 }), late])).toBeNull()
  })

  it('refuses transcripts and confidential pages on preview & share, and only binds servers with a read query tool', async () => {
    const callTool = vi.fn(async () => ({ ok: true as const, effect: 'write' as const, output: {} }))
    const shareOnlyCustom = makeReg({
      id: 'cmcp-aaaaaaaaaaaaaaaaaaaaaaaa',
      catalogId: undefined,
      allowedTools: ['share_page'],
      tools: [
        {
          name: 'share_page',
          description: 'Share only',
          effect: 'create',
          inputDigest: 'd3',
          required: ['title'],
          properties: ['title'],
          closed: true
        }
      ]
    })
    const readableCustom = makeReg({
      id: 'cmcp-bbbbbbbbbbbbbbbbbbbbbbbb',
      catalogId: undefined
    })

    const link = createCompanyBrainLink({
      enabled: () => true,
      registry: { list: async () => [shareOnlyCustom, readableCustom] },
      service: { callTool: callTool as never }
    })

    expect(await link.bindServer(shareOnlyCustom.id)).toEqual({ ok: false, line: 'Off' })
    expect(await link.bindServer(readableCustom.id)).toEqual({ ok: true, line: 'Connected' })

    const txRefused = await link.sharePreview({
      type: 'meeting',
      title: 'Sync',
      body: 'Transcript text',
      confidential: false,
      transcript: true
    })
    expect(txRefused).toEqual({ ok: false, error: 'refused', line: 'Refused.' })

    const confRefused = await link.share(
      { type: 'person', title: 'Private', body: 'Secret', confidential: true, transcript: false },
      42
    )
    expect(confRefused).toEqual({ ok: false, line: 'Refused.' })
    expect(callTool).not.toHaveBeenCalled()

    const okPreview = await link.sharePreview({
      type: 'project',
      title: 'North Pier',
      body: 'Q4 milestones',
      confidential: false,
      transcript: false
    })
    expect(okPreview).toEqual({ ok: true, line: 'North Pier\nQ4 milestones' })

    const okShare = await link.share(
      { type: 'project', title: 'North Pier', body: 'Q4 milestones', confidential: false, transcript: false },
      42
    )
    expect(okShare).toEqual({ ok: true, line: 'Shared.' })
    expect(callTool).toHaveBeenCalledWith(
      expect.objectContaining({
        id: readableCustom.id,
        tool: 'share_page',
        ownerWebContentsId: 42
      })
    )
  })
})

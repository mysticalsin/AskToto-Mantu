import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { Settings } from '@shared/ipc'
import { BRAIN_STRUCTURE_IPC } from '@shared/brain-structure'
import { registerBrainStructureIpc } from '../../ipc/brain-structure-ipc'
import {
  attachCompanyAsk,
  bindCompanyServer,
  COMPANY_ASK_WAIT_MS,
  createCompanyLink,
  installCompanyLink,
  type CompanyServerRow
} from './company-link'

const ID = `cmcp-${'a'.repeat(24)}`
const OTHER = `cmcp-${'b'.repeat(24)}`

function row(over: Partial<CompanyServerRow> = {}): CompanyServerRow {
  return {
    id: ID,
    catalogId: 'company-brain',
    state: 'enabled',
    health: 'healthy',
    label: 'Knowledge',
    allowedTools: ['search', 'share_page'],
    tools: [
      { name: 'search', effect: 'read', properties: ['query'] },
      { name: 'share_page', effect: 'create', properties: ['title', 'body', 'type'] }
    ],
    ...over
  }
}

afterEach(() => {
  installCompanyLink(null)
})

describe('marking the user server as company knowledge', () => {
  it('queries that server after bind, and will not bind a second one', async () => {
    const own = row({ id: OTHER, catalogId: undefined, state: 'enabled', label: 'Mine' })
    let rows = [own]
    let calls = 0
    let called = ''
    const link = createCompanyLink({
      list: async () => rows,
      setCatalogId: async (id, catalogId) => {
        rows = rows.map((item) => (item.id === id ? { ...item, catalogId } : item))
        return rows.find((item) => item.id === id) ?? null
      },
      callTool: async (input) => {
        calls += 1
        called = input.id
        return { ok: true, texts: [JSON.stringify({ type: 'topic', title: 'North pier', body: 'note', id: 'p' })] }
      }
    })
    installCompanyLink(link)
    expect((await link.prompt('north pier')).blocks).toEqual([])
    expect(calls).toBe(0)
    expect(await bindCompanyServer(OTHER)).toMatchObject({ ok: true })
    const asked = await link.prompt('north pier')
    expect(calls).toBe(1)
    expect(called).toBe(OTHER)
    expect(asked.blocks[0]).toContain('North pier')
    rows = [...rows, row({ id: ID, catalogId: undefined, state: 'enabled' })]
    expect(await bindCompanyServer(ID)).toMatchObject({ ok: false })
    expect(calls).toBe(1)
  })
})

describe('an aborted ask leaves the connection up', () => {
  it('does not mark the server down when Ask aborts through the wrapper', async () => {
    const link = createCompanyLink({
      timeoutMs: 3_000,
      downMs: 60_000,
      list: async () => [row()],
      callTool: (input) =>
        new Promise((resolve) => {
          input.signal?.addEventListener('abort', () => resolve({ ok: false }))
        })
    })
    installCompanyLink(link)
    const wrapped = attachCompanyAsk(
      {
        gather: async (_prompt: string, _signal?: AbortSignal) => ({ blocks: ['local'], sources: [] })
      },
      link
    )
    const ac = new AbortController()
    const pending = wrapped.gather('north pier', ac.signal)
    ac.abort()
    await expect(pending).resolves.toMatchObject({ blocks: ['local'] })
    expect(await link.status()).toBe('Connected. Company knowledge is read-only until you share a page.')
  })
})

describe('ask cap during a slow catalog read', () => {
  it('does not call the company server when the catalog read outlasts the ask cap', async () => {
    let open = false
    let calls = 0
    const pending: Array<(rows: CompanyServerRow[]) => void> = []
    const link = createCompanyLink({
      timeoutMs: 3_000,
      downMs: 60_000,
      list: () => {
        if (open) return Promise.resolve([row()])
        return new Promise((resolve) => pending.push(resolve))
      },
      callTool: () => {
        calls += 1
        return new Promise(() => undefined)
      }
    })
    const wrapped = attachCompanyAsk(
      {
        gather: async (_prompt: string, _signal?: AbortSignal) => ({ blocks: ['local'], sources: [] })
      },
      link
    )
    const started = Date.now()
    const result = await Promise.race([
      wrapped.gather('north pier').then((value) => ({ kind: 'done' as const, value })),
      new Promise<{ kind: 'held' }>((resolve) => setTimeout(() => resolve({ kind: 'held' }), 1_500))
    ])
    expect(result).toMatchObject({ kind: 'done', value: { blocks: ['local'] } })
    expect(Date.now() - started).toBeLessThan(1_500)
    open = true
    for (const resolve of pending.splice(0)) resolve([row()])
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(calls).toBe(0)
    await wrapped.gather('north pier again')
    expect(calls).toBe(0)
    expect(await link.status()).toBe('Company knowledge is unavailable.')
  })
})

describe('share preview matches the tool', () => {
  const roots: string[] = []
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
  })

  it('shows only the title when that is the only field the tool declares', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'company-preview-'))
    roots.push(folder)
    const root = join(folder, '.brain')
    await mkdir(join(root, 'people'), { recursive: true })
    await writeFile(join(root, 'people/ada.md'), '---\ntype: "person"\ntitle: "Ada Quarry"\n---\n\nNorth pier\n')
    const calls: Array<Record<string, unknown>> = []
    const link = createCompanyLink({
      list: async () => [
        row({
          tools: [
            { name: 'search', effect: 'read', properties: ['query'] },
            { name: 'share_page', effect: 'create', properties: ['title'] }
          ],
          allowedTools: ['search', 'share_page']
        })
      ],
      callTool: async (input) => {
        calls.push(input.args)
        return { ok: true, texts: ['ok'] }
      }
    })
    installCompanyLink(link)
    const handlers = new Map<string, (event: IpcMainInvokeEvent, raw?: unknown) => Promise<unknown>>()
    registerBrainStructureIpc({
      ipcMain: {
        handle: (channel, fn) => {
          handlers.set(channel, fn as (event: IpcMainInvokeEvent, raw?: unknown) => Promise<unknown>)
        }
      },
      assertMainWindow: () => undefined,
      assertBrainReader: () => undefined,
      requireAuth: () => true,
      settings: () => ({ meetingsFolder: folder }) as Settings
    })
    const run = handlers.get(BRAIN_STRUCTURE_IPC)
    if (!run) throw new Error('missing handler')
    const event = { sender: { id: 4 } } as IpcMainInvokeEvent
    const preview = await run(event, { op: 'share-preview', path: 'people/ada.md' })
    expect(preview).toMatchObject({ ok: true, line: 'Ada Quarry' })
    expect(String((preview as { line?: string }).line)).not.toContain('North pier')
    expect(calls).toEqual([])
    const shared = await run(event, { op: 'share', path: 'people/ada.md' })
    expect(shared).toMatchObject({ ok: true, line: 'Shared.' })
    expect(calls).toEqual([{ title: 'Ada Quarry' }])
  })
})

describe('company ask stays inside the CLI wait', () => {
  it('returns sibling research before the CLI ask cap when the company call never answers', async () => {
    let calls = 0
    const link = createCompanyLink({
      timeoutMs: 3000,
      downMs: 60_000,
      list: async () => [row()],
      callTool: () => {
        calls += 1
        return new Promise(() => undefined)
      }
    })
    const wrapped = attachCompanyAsk(
      {
        gather: async (_prompt: string, _signal?: AbortSignal) => ({ blocks: ['local'], sources: [] })
      },
      link
    )
    const started = Date.now()
    const result = await Promise.race([
      wrapped.gather('north pier').then((value) => ({ kind: 'done' as const, value })),
      new Promise<{ kind: 'held' }>((resolve) => setTimeout(() => resolve({ kind: 'held' }), 1500))
    ])
    expect(COMPANY_ASK_WAIT_MS).toBeLessThan(1_500)
    expect(Date.now() - started).toBeLessThan(1500)
    expect(result).toMatchObject({ kind: 'done', value: { blocks: ['local'] } })
    expect(calls).toBe(1)
    const again = await wrapped.gather('north pier again')
    expect(again.blocks).toEqual(['local'])
    expect(calls).toBe(1)
  })

  it('calls the company server again once the down window has passed', async () => {
    let clock = 1_000
    let calls = 0
    const link = createCompanyLink({
      timeoutMs: 3_000,
      downMs: 60_000,
      now: () => clock,
      list: async () => [row()],
      callTool: () => {
        calls += 1
        return new Promise(() => undefined)
      }
    })
    const wrapped = attachCompanyAsk(
      {
        gather: async (_prompt: string, _signal?: AbortSignal) => ({ blocks: ['local'], sources: [] })
      },
      link
    )
    const first = await Promise.race([
      wrapped.gather('north pier').then(() => 'done' as const),
      new Promise<'held'>((resolve) => setTimeout(() => resolve('held'), 1_500))
    ])
    expect(first).toBe('done')
    expect(calls).toBe(1)
    clock += 60_000
    await wrapped.gather('north pier later')
    expect(calls).toBe(2)
  })
})

describe('binding a server Ask can query', () => {
  it('refuses a server with no read query tool and still binds the next one', async () => {
    const shareOnly = `cmcp-${'c'.repeat(24)}`
    const readable = `cmcp-${'d'.repeat(24)}`
    const denied = `cmcp-${'e'.repeat(24)}`
    const wide = `cmcp-${'f'.repeat(24)}`
    const read = { name: 'search', effect: 'read' as const, properties: ['query'] }
    let rows: CompanyServerRow[] = [
      row({
        id: shareOnly,
        catalogId: undefined,
        tools: [{ name: 'share_page', effect: 'create', properties: ['title'] }],
        allowedTools: ['share_page']
      }),
      row({ id: denied, catalogId: undefined, tools: [read], allowedTools: ['share_page'] }),
      row({
        id: wide,
        catalogId: undefined,
        tools: [{ name: 'search', effect: 'read', properties: ['query', 'limit'] }],
        allowedTools: ['search']
      }),
      row({ id: readable, catalogId: undefined, tools: [read], allowedTools: ['search'] })
    ]
    const saved: string[] = []
    let called = ''
    let calls = 0
    const link = createCompanyLink({
      list: async () => rows,
      setCatalogId: async (id, catalogId) => {
        saved.push(id)
        rows = rows.map((item) => (item.id === id ? { ...item, catalogId } : item))
        return rows.find((item) => item.id === id) ?? null
      },
      callTool: async (input) => {
        calls += 1
        called = input.id
        return {
          ok: true,
          texts: [JSON.stringify({ type: 'topic', title: 'North pier', body: 'note', id: 'p' })]
        }
      }
    })
    installCompanyLink(link)
    expect((await link.prompt('north pier')).blocks).toEqual([])
    expect(calls).toBe(0)
    expect(await bindCompanyServer(shareOnly)).toEqual({ ok: false })
    expect(await bindCompanyServer(denied)).toEqual({ ok: false })
    expect(await bindCompanyServer(wide)).toEqual({ ok: false })
    expect(saved).toEqual([])
    expect(await bindCompanyServer(readable)).toEqual({ ok: true })
    expect(saved).toEqual([readable])
    await link.prompt('north pier')
    expect(calls).toBe(1)
    expect(called).toBe(readable)
  })
})

describe('a refused page tells the user and makes no call', () => {
  const roots: string[] = []
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
  })

  it('returns Refused for a transcript or a confidential page and does not call the tool', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'company-refuse-'))
    roots.push(folder)
    const root = join(folder, '.brain')
    await mkdir(join(root, 'people'), { recursive: true })
    await mkdir(join(root, 'meetings', '2026-04-02-cedar'), { recursive: true })
    const spoken = '---\ntype: "meeting"\ntitle: "Cedar"\n---\n\nspoken\n'
    const hidden = '---\ntype: "person"\ntitle: "Ada"\nconfidential: "true"\n---\n\nHidden\n'
    await writeFile(join(root, 'meetings/2026-04-02-cedar/transcript.md'), spoken)
    await writeFile(join(root, 'people/secret.md'), hidden)
    const calls: string[] = []
    installCompanyLink(
      createCompanyLink({
        list: async () => [row()],
        callTool: async () => {
          calls.push('tool')
          return { ok: true, texts: ['ok'] }
        }
      })
    )
    const handlers = new Map<string, (event: IpcMainInvokeEvent, raw?: unknown) => Promise<unknown>>()
    registerBrainStructureIpc({
      ipcMain: {
        handle: (channel, fn) => {
          handlers.set(channel, fn as (event: IpcMainInvokeEvent, raw?: unknown) => Promise<unknown>)
        }
      },
      assertMainWindow: () => undefined,
      assertBrainReader: () => undefined,
      requireAuth: () => true,
      settings: () => ({ meetingsFolder: folder }) as Settings
    })
    const run = handlers.get(BRAIN_STRUCTURE_IPC)
    if (!run) throw new Error('missing handler')
    const event = { sender: { id: 4 } } as IpcMainInvokeEvent
    const refused = { ok: false, error: 'refused', line: 'Refused.', items: [], progress: '' }
    const transcript = await run(event, {
      op: 'share-preview',
      path: 'meetings/2026-04-02-cedar/transcript.md'
    })
    expect(transcript).toEqual(refused)
    const secret = await run(event, { op: 'share-preview', path: 'people/secret.md' })
    expect(secret).toEqual(refused)
    const send = await run(event, { op: 'share', path: 'meetings/2026-04-02-cedar/transcript.md' })
    expect(send).toEqual(refused)
    expect(calls).toEqual([])
  })
})

describe('an unreadable or unavailable page tells the user and makes no call', () => {
  const roots: string[] = []
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
  })

  it('returns Could not share or unavailable without calling the tool, and keeps Refused intact', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'company-missing-'))
    roots.push(folder)
    const root = join(folder, '.brain')
    await mkdir(join(root, 'people'), { recursive: true })
    await mkdir(join(root, 'meetings', '2026-04-02-cedar'), { recursive: true })
    const spoken = '---\ntype: "meeting"\ntitle: "Cedar"\n---\n\nspoken\n'
    const hidden = '---\ntype: "person"\ntitle: "Ada"\nconfidential: "true"\n---\n\nHidden\n'
    await writeFile(join(root, 'meetings/2026-04-02-cedar/transcript.md'), spoken)
    await writeFile(join(root, 'people/secret.md'), hidden)
    const outside = join(folder, 'outside.md')
    await writeFile(outside, '---\ntype: "person"\ntitle: "Outside"\n---\n\nOutside\n')
    await symlink(outside, join(root, 'people/outside-link.md'))
    const calls: string[] = []
    installCompanyLink(
      createCompanyLink({
        list: async () => [row()],
        callTool: async () => {
          calls.push('tool')
          return { ok: true, texts: ['ok'] }
        }
      })
    )
    let meetingsFolder = folder
    const handlers = new Map<string, (event: IpcMainInvokeEvent, raw?: unknown) => Promise<unknown>>()
    registerBrainStructureIpc({
      ipcMain: {
        handle: (channel, fn) => {
          handlers.set(channel, fn as (event: IpcMainInvokeEvent, raw?: unknown) => Promise<unknown>)
        }
      },
      assertMainWindow: () => undefined,
      assertBrainReader: () => undefined,
      requireAuth: () => true,
      settings: () => ({ meetingsFolder }) as Settings
    })
    const run = handlers.get(BRAIN_STRUCTURE_IPC)
    if (!run) throw new Error('missing handler')
    const event = { sender: { id: 4 } } as IpcMainInvokeEvent
    const invalid = { ok: false, error: 'invalid', line: 'Could not share.', items: [], progress: '' }
    const unavailable = {
      ok: false,
      error: 'unavailable',
      line: 'Company knowledge is unavailable.',
      items: [],
      progress: ''
    }
    const refused = { ok: false, error: 'refused', line: 'Refused.', items: [], progress: '' }
    const missing = await run(event, { op: 'share-preview', path: 'people/ada.md' })
    expect(missing).toEqual(invalid)
    const escaped = await run(event, { op: 'share-preview', path: 'people/outside-link.md' })
    expect(escaped).toEqual(invalid)
    expect(calls).toEqual([])
    const transcript = await run(event, {
      op: 'share-preview',
      path: 'meetings/2026-04-02-cedar/transcript.md'
    })
    expect(transcript).toEqual(refused)
    const secret = await run(event, { op: 'share-preview', path: 'people/secret.md' })
    expect(secret).toEqual(refused)
    expect(calls).toEqual([])
    meetingsFolder = ''
    const noRoot = await run(event, { op: 'share-preview', path: 'people/ada.md' })
    expect(noRoot).toEqual(unavailable)
    expect(calls).toEqual([])
  })
})

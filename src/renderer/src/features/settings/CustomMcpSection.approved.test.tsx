/** The servers a company approved have a Connect button in Settings, Connections. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CustomMcpCatalogEntry, CustomMcpView } from '@shared/custom-mcp'
import { mountComponent, textOf, type El } from '../../test-helpers/hook-runtime'
import { CustomMcpSection } from './CustomMcpSection'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const program: CustomMcpCatalogEntry = {
  key: 'a'.repeat(24),
  label: 'Reference finder',
  transport: 'stdio',
  target: 'This device',
  auth: 'none'
}
const remote: CustomMcpCatalogEntry = {
  key: 'b'.repeat(24),
  label: 'Handbook',
  transport: 'https',
  target: 'mcp.example.test',
  auth: 'choose'
}
const reviewed: CustomMcpView = {
  id: `cmcp-${'c'.repeat(24)}`,
  label: program.label,
  transport: 'stdio',
  target: 'local process: finder.exe',
  authType: 'none',
  hasSecret: false,
  state: 'review',
  health: 'unknown',
  tools: []
}

let entries: CustomMcpCatalogEntry[]
let servers: CustomMcpView[]
/** Does the page bring this row into view? */
function broughtIntoView(row: El): boolean {
  const { ref } = row as unknown as { ref: ((el: unknown) => void) | null }
  const scrollIntoView = vi.fn()
  ref?.({ scrollIntoView })
  return scrollIntoView.mock.calls.length > 0
}
const draftFromCatalog = vi.fn()
const requestEnable = vi.fn()
const refresh = vi.fn()
const mounted: Array<{ unmount(): void }> = []

async function section() {
  const card = mountComponent(CustomMcpSection, { embedded: true })
  mounted.push(card)
  await card.settle()
  const tiles = (): El[] => card.all().filter((e) => e.props['data-approved-server'] !== undefined)
  const rows = (): El[] => card.all().filter((e) => e.props['data-tool-server'] !== undefined)
  const connect = (label: string): El =>
    card.one((e) => e.type === 'button' && e.props['aria-label'] === `Connect ${label}`, `Connect ${label}`)
  return { card, tiles, rows, connect }
}

beforeEach(() => {
  entries = [program, remote]
  servers = []
  requestEnable.mockReset()
  refresh.mockReset().mockResolvedValue({ ok: true, server: reviewed })
  draftFromCatalog.mockReset().mockImplementation(async ({ key }: { key: string }) => {
    entries = entries.map((entry) => (entry.key === key ? { ...entry, added: true as const } : entry))
    servers = [reviewed]
    return { ok: true, server: reviewed }
  })
  vi.stubGlobal('window', {
    toto: {
      customMcp: {
        catalog: async () => ({ ok: true, entries }),
        list: async () => ({ ok: true, servers }),
        draftFromCatalog,
        requestEnable,
        refresh
      }
    }
  })
})

afterEach(() => {
  for (const entry of mounted) entry.unmount()
  mounted.length = 0
  vi.unstubAllGlobals()
})

describe('servers approved by the company', () => {
  it('are offered with a button each, except the ones already in the list', async () => {
    const { tiles } = await section()
    expect(tiles().map((tile) => textOf(tile))).toEqual([
      expect.stringContaining('Reference finder'),
      expect.stringContaining('Handbook')
    ])
    entries = [{ ...program, added: true }, remote]
    const again = await section()
    expect(again.tiles()).toHaveLength(1)
  })

  it('takes no room when the company approved none', async () => {
    entries = []
    const { card } = await section()
    expect(card.text()).toBe('')
  })

  it('Connect asks for that server by its key; then it waits for review in sight and its tile is gone', async () => {
    const { card, tiles, rows, connect } = await section()
    connect(program.label).props.onClick()
    await card.settle()
    expect(draftFromCatalog.mock.calls).toEqual([[{ key: program.key }]])
    expect(tiles().map((tile) => tile.props['data-approved-server'])).toEqual([remote.key])
    expect(card.text()).toContain('Needs review')
    expect(card.text()).toContain('Review and turn on')
    expect(rows().map(broughtIntoView)).toEqual([true])
  })

  it('a token goes along once, only where the company left the sign-in open, and leaves the page', async () => {
    draftFromCatalog.mockResolvedValue({ ok: false, error: 'probe_failed' })
    const { card, tiles, connect } = await section()
    const fields = (): El[] => card.all().filter((e) => e.type === 'input')
    expect(fields()).toHaveLength(1)
    fields()[0]!.props.onChange({ target: { value: 'synthetic-token' } })
    await card.settle()
    connect(remote.label).props.onClick()
    await card.settle()
    expect(draftFromCatalog.mock.calls[0]).toEqual([
      { key: remote.key, auth: { type: 'bearer' }, secret: 'synthetic-token' }
    ])
    expect(fields()[0]!.props.value).toBe('')
    expect(tiles()).toHaveLength(2)
  })

  it('Review and turn on needs one press, also after the company changed its rules', async () => {
    servers = [{ ...reviewed, state: 'stale_catalog' }]
    requestEnable
      .mockResolvedValueOnce({ ok: false, error: 'review_required' })
      .mockResolvedValueOnce({ ok: true, server: { ...reviewed, state: 'enabled' } })
    const { card } = await section()
    card.one((e) => e.type === 'button' && textOf(e) === 'Review and turn on', 'Review and turn on').props.onClick()
    await card.settle()
    expect(refresh.mock.calls).toEqual([[reviewed.id]])
    expect(requestEnable.mock.calls).toEqual([[reviewed.id], [reviewed.id]])
    expect(card.all().filter((e) => e.props.role === 'alert')).toEqual([])
  })

  it('a refusal names the rule for IT and keeps the button', async () => {
    draftFromCatalog.mockResolvedValue({ ok: false, error: 'policy_blocked', rule: 'customMcp.stdioNotPinned' })
    const { card, connect } = await section()
    connect(program.label).props.onClick()
    await card.settle()
    const alert = card.one((e) => e.props.role === 'alert', 'alert')
    expect(textOf(alert)).toBe('Blocked by your organisation. (rule: customMcp.stdioNotPinned)')
    expect(connect(program.label).props.disabled).toBe(false)
  })

  it('when the first check fails, Connect leads to the new row, and the reason stands there, once', async () => {
    const says = 'Could not reach the server.'
    const failed: CustomMcpView = { ...reviewed, state: 'draft', lastError: 'probe_failed' }
    draftFromCatalog.mockImplementation(async () => {
      entries = entries.filter((entry) => entry.key !== program.key)
      servers = [{ ...reviewed, id: `cmcp-${'b'.repeat(24)}`, label: 'Other' }, failed]
      return { ok: false, error: 'probe_failed', serverId: failed.id }
    })
    const { card, rows, connect } = await section()
    expect(rows().map(broughtIntoView)).toEqual([])
    connect(program.label).props.onClick()
    await card.settle()
    expect(rows().map((row) => textOf(row).includes(says))).toEqual([false, true])
    expect(card.text().split(says)).toHaveLength(2)
    expect(rows().map(broughtIntoView)).toEqual([false, true])
  })

  it('what went wrong stands at the server whose button was pressed, once', async () => {
    const says = 'Could not reach the server.'
    servers = [
      { ...reviewed, id: `cmcp-${'b'.repeat(24)}`, label: 'Other' },
      { ...reviewed, state: 'enabled' }
    ]
    draftFromCatalog.mockResolvedValue({ ok: false, error: 'probe_failed' })
    const { card, tiles, connect } = await section()
    connect(remote.label).props.onClick()
    await card.settle()
    expect(tiles().map((tile) => textOf(tile).includes(says))).toEqual([false, true])
    expect(card.text().split(says)).toHaveLength(2)

    refresh.mockImplementation(async () => {
      servers = [servers[0]!, { ...reviewed, state: 'degraded', lastError: 'probe_failed' }]
      return { ok: false, error: 'probe_failed' }
    })
    const rows = (): El[] => card.all().filter((e) => e.props['data-tool-server'] !== undefined)
    const buttons = card.all().filter((e) => e.type === 'button' && textOf(e) === 'Refresh tools')
    buttons.at(-1)!.props.onClick()
    await card.settle()
    expect(rows().map((row) => textOf(row).includes(says))).toEqual([false, true])
    expect(card.text().split(says)).toHaveLength(2)

    // The company takes the pressed server out of its list while it connects: the message stays on the page.
    draftFromCatalog.mockImplementation(async () => {
      entries = [program]
      return { ok: false, error: 'policy_blocked' }
    })
    connect(remote.label).props.onClick()
    await card.settle()
    expect(tiles()).toHaveLength(1)
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe('Blocked by your organisation.')
  })
})

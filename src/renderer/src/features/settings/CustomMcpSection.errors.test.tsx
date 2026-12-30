/**
 * A thrown custom-server list or action must show a fixed message and clear the busy flag.
 * The thrown text is not rendered. An access token typed into Add is cleared even when the call throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CustomMcpView } from '@shared/custom-mcp'
import { deferred, mountComponent, textOf, type El, type Mounted } from '../../test-helpers/hook-runtime'
import { CustomMcpSection } from './CustomMcpSection'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const list = vi.fn()
const draft = vi.fn()
const refresh = vi.fn()
const mounted: Array<{ unmount(): void }> = []

const server: CustomMcpView = {
  id: `cmcp-${'a'.repeat(24)}`,
  label: 'Docs',
  transport: 'https',
  target: 'mcp.example.test',
  authType: 'none',
  hasSecret: false,
  state: 'enabled',
  health: 'healthy',
  tools: []
}

function track<T extends { unmount(): void }>(value: T): T {
  mounted.push(value)
  return value
}

function button(card: Mounted<Record<string, never>>, label: string): El {
  return card.one((e) => e.type === 'button' && textOf(e).includes(label), label)
}

beforeEach(() => {
  list.mockReset()
  draft.mockReset()
  refresh.mockReset()
  list.mockResolvedValue({ ok: true, servers: [] })
  vi.stubGlobal('window', {
    toto: {
      customMcp: {
        catalog: async () => ({ ok: true, entries: [] }),
        list,
        draft,
        refresh,
        requestEnable: vi.fn(),
        disable: vi.fn(),
        remove: vi.fn(),
        setResearchTools: vi.fn()
      }
    }
  })
})

afterEach(() => {
  for (const entry of mounted) entry.unmount()
  mounted.length = 0
  vi.unstubAllGlobals()
})

describe('CustomMcpSection thrown calls', () => {
  it('a rejected list renders the error and does not claim the list is empty', async () => {
    list.mockRejectedValue(new Error('fixture-token https://user:secret@example.invalid/mcp'))
    const card = track(mountComponent(CustomMcpSection, {}))
    await card.settle()
    const alert = card.one((e) => e.props.role === 'alert', 'alert')
    expect(textOf(alert)).toBe('Could not load custom servers. Try again.')
    expect(card.text()).not.toContain('No custom servers yet.')
    expect(card.text()).not.toContain('fixture-token')
    expect(card.text()).not.toContain('secret@')
    expect(button(card, 'Add server').props.disabled).toBe(false)
  })

  it('a list that resolves to nothing renders the error', async () => {
    list.mockResolvedValue(undefined)
    const card = track(mountComponent(CustomMcpSection, {}))
    await card.settle()
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe('Could not load custom servers. Try again.')
    expect(card.text()).not.toContain('No custom servers yet.')
  })

  it('a list that omits the server array renders the error and does not crash', async () => {
    list.mockResolvedValue({ ok: true })
    const card = track(mountComponent(CustomMcpSection, {}))
    await card.settle()
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe('Could not load custom servers. Try again.')
    expect(card.text()).not.toContain('No custom servers yet.')
  })

  it('a rejected add clears the token, shows the error, and leaves the button idle', async () => {
    draft.mockRejectedValue(new Error('fixture-token'))
    const card = track(mountComponent(CustomMcpSection, {}))
    await card.settle()
    card
      .one((e) => e.type === 'input' && e.props.placeholder === 'Name', 'name')
      .props.onChange({
        target: { value: 'Docs' }
      })
    card
      .one((e) => e.type === 'input' && e.props.placeholder === 'https://example.com/mcp', 'url')
      .props.onChange({
        target: { value: 'https://example.invalid/mcp' }
      })
    card.one((e) => e.type === 'select', 'auth').props.onChange({ target: { value: 'bearer' } })
    await card.settle()
    const secret = card.one((e) => e.type === 'input' && e.props.type === 'password', 'token')
    secret.props.onChange({ target: { value: 'fixture-token' } })
    await card.settle()
    button(card, 'Add server').props.onClick()
    await card.settle()
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe(
      'Could not update custom servers. Try again.'
    )
    expect(card.text()).not.toContain('fixture-token')
    expect(card.one((e) => e.type === 'input' && e.props.type === 'password', 'token').props.value).toBe('')
    expect(button(card, 'Add server').props.disabled).toBe(false)
  })

  it('a rejected refresh keeps the server row, shows the error, and leaves the button idle', async () => {
    list.mockResolvedValue({ ok: true, servers: [server] })
    refresh.mockRejectedValue(new Error('fixture-token'))
    const card = track(mountComponent(CustomMcpSection, {}))
    await card.settle()
    expect(card.text()).toContain('Docs')
    button(card, 'Refresh tools').props.onClick()
    await card.settle()
    expect(card.text()).toContain('Docs')
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe(
      'Could not update custom servers. Try again.'
    )
    expect(card.text()).not.toContain('fixture-token')
    expect(button(card, 'Refresh tools').props.disabled).toBe(false)
  })

  it('an older empty list does not wipe a newer server list', async () => {
    const first = deferred<{ ok: true; servers: CustomMcpView[] }>()
    list.mockReset()
    list.mockReturnValueOnce(first.promise)
    list.mockResolvedValueOnce({ ok: true, servers: [server] })
    draft.mockResolvedValue({ ok: true, server })
    const card = track(mountComponent(CustomMcpSection, {}))
    await card.settle()
    card
      .one((e) => e.type === 'input' && e.props.placeholder === 'Name', 'name')
      .props.onChange({
        target: { value: 'Docs' }
      })
    card
      .one((e) => e.type === 'input' && e.props.placeholder === 'https://example.com/mcp', 'url')
      .props.onChange({
        target: { value: 'https://example.invalid/mcp' }
      })
    await card.settle()
    button(card, 'Add server').props.onClick()
    await card.settle()
    expect(card.text()).toContain('Docs')
    first.resolve({ ok: true, servers: [] })
    await card.settle()
    expect(card.text()).toContain('Docs')
    expect(card.text()).not.toContain('No custom servers yet.')
  })

  it('a refused refresh keeps its sentence when the follow-up list throws', async () => {
    list.mockResolvedValueOnce({ ok: true, servers: [server] })
    list.mockRejectedValueOnce(new Error('fixture-token'))
    refresh.mockResolvedValue({ ok: false, error: 'policy_blocked' })
    const card = track(mountComponent(CustomMcpSection, {}))
    await card.settle()
    button(card, 'Refresh tools').props.onClick()
    await card.settle()
    expect(card.text()).toContain('Docs')
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe('Blocked by your organisation.')
    expect(card.text()).not.toContain('Could not load custom servers.')
    expect(card.text()).not.toContain('fixture-token')
    expect(button(card, 'Refresh tools').props.disabled).toBe(false)
  })

  it('a refresh that lands but whose reload throws keeps the row and shows the load error', async () => {
    list.mockResolvedValueOnce({ ok: true, servers: [server] })
    list.mockRejectedValueOnce(new Error('fixture-token'))
    refresh.mockResolvedValue({ ok: true })
    const card = track(mountComponent(CustomMcpSection, {}))
    await card.settle()
    button(card, 'Refresh tools').props.onClick()
    await card.settle()
    expect(card.text()).toContain('Docs')
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe('Could not load custom servers. Try again.')
    expect(card.text()).not.toContain('fixture-token')
    expect(button(card, 'Refresh tools').props.disabled).toBe(false)
  })

  it('a list whose server state is unknown renders the error and does not crash', async () => {
    list.mockResolvedValue({ ok: true, servers: [{ ...server, state: 'nope' }] })
    const card = track(mountComponent(CustomMcpSection, {}))
    await card.settle()
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe('Could not load custom servers. Try again.')
    expect(card.text()).not.toContain('Docs')
  })

  it('a list whose server is not a view renders the error and does not crash', async () => {
    list.mockResolvedValue({ ok: true, servers: [null, { ...server, label: 'Docs' }] })
    const card = track(mountComponent(CustomMcpSection, {}))
    await card.settle()
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe('Could not load custom servers. Try again.')
    expect(card.text()).not.toContain('Docs')
    expect(card.text()).not.toContain('No custom servers yet.')
  })

  it('a list with a tool description that is not text renders the error and hides it', async () => {
    list.mockResolvedValue({
      ok: true,
      servers: [
        {
          ...server,
          tools: [
            {
              name: 'alpha',
              description: { leak: 'fixture-token' },
              effect: 'read',
              allowed: true,
              research: false,
              researchable: true
            }
          ]
        }
      ]
    })
    const card = track(mountComponent(CustomMcpSection, {}))
    await card.settle()
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe('Could not load custom servers. Try again.')
    expect(card.text()).not.toContain('fixture-token')
    expect(card.text()).not.toContain('alpha')
    expect(card.text()).not.toContain('Docs')
  })

  it('a second add does not start while the first is still running', async () => {
    const pending = deferred<{ ok: true; server: typeof server }>()
    list.mockResolvedValueOnce({ ok: true, servers: [] })
    list.mockResolvedValueOnce({ ok: true, servers: [server] })
    draft.mockReturnValue(pending.promise)
    const card = track(mountComponent(CustomMcpSection, {}))
    await card.settle()
    card
      .one((e) => e.type === 'input' && e.props.placeholder === 'Name', 'name')
      .props.onChange({
        target: { value: 'Docs' }
      })
    card
      .one((e) => e.type === 'input' && e.props.placeholder === 'https://example.com/mcp', 'url')
      .props.onChange({
        target: { value: 'https://example.invalid/mcp' }
      })
    await card.settle()
    button(card, 'Add server').props.onClick()
    button(card, 'Add server').props.onClick()
    expect(draft).toHaveBeenCalledTimes(1)
    pending.resolve({ ok: true, server })
    await card.settle()
    expect(draft).toHaveBeenCalledTimes(1)
    expect(card.text()).toContain('Docs')
    expect(button(card, 'Add server').props.disabled).toBe(false)
  })

  it('a second refresh does not start while the first is still running', async () => {
    const pending = deferred<{ ok: false; error: 'probe_failed' }>()
    list.mockResolvedValue({ ok: true, servers: [server] })
    refresh.mockReturnValue(pending.promise)
    const card = track(mountComponent(CustomMcpSection, {}))
    await card.settle()
    button(card, 'Refresh tools').props.onClick()
    button(card, 'Refresh tools').props.onClick()
    expect(refresh).toHaveBeenCalledTimes(1)
    pending.resolve({ ok: false, error: 'probe_failed' })
    await card.settle()
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(textOf(card.one((e) => e.props.role === 'alert', 'alert'))).toBe('Could not reach the server.')
    expect(card.text()).toContain('Docs')
    expect(button(card, 'Refresh tools').props.disabled).toBe(false)
  })
})

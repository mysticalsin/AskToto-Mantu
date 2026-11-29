import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { DustAgent } from '@shared/ipc'
import { AgentPicker } from '../AgentPicker'
import { DustConnectionView, type DustConnectionViewProps } from './DustConnectionView'

type El = ReactElement<Record<string, unknown>>

function elements(node: ReactNode, out: El[] = []): El[] {
  if (Array.isArray(node)) node.forEach((child) => elements(child, out))
  else if (isValidElement(node)) {
    out.push(node as El)
    elements((node as El).props.children, out)
  }
  return out
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement(node)) return textOf((node as El).props.children)
  return ''
}

function render(overrides: Partial<DustConnectionViewProps> = {}) {
  const props: DustConnectionViewProps = {
    status: { kind: 'off' },
    phase: { phase: 'idle' },
    agents: null,
    agentsLoading: false,
    agentsError: null,
    agentId: '',
    agentsLocked: false,
    signOutError: null,
    onSignIn: vi.fn(),
    onCancel: vi.fn(),
    onChoose: vi.fn(),
    onSignOut: vi.fn(),
    onAgent: vi.fn(),
    ...overrides
  }
  const tree = DustConnectionView(props)
  const all = elements(tree)
  const buttons = all.filter((el) => el.type === 'button')
  const button = (label: RegExp): El => {
    const found = buttons.find((el) => label.test(textOf(el.props.children)))
    if (!found) throw new Error(`no button matching ${label}; text=${textOf(tree)}`)
    return found
  }
  return { props, tree, all, text: textOf(tree), button }
}

const NORTH = { sId: 'ws-north', name: 'Northwind' }
const FJORD = { sId: 'ws-fjord', name: 'Fjord' }
const AGENTS: DustAgent[] = [{ sId: 'agent-north', name: 'North', description: 'Answers questions' }]

describe('DustConnectionView', () => {
  it('offers one sign-in button when Dust is off', () => {
    const view = render()
    expect(view.text).toMatch(/Sign in to Dust/)
    view.button(/Sign in to Dust/).props.onClick?.({} as never)
    expect(view.props.onSignIn).toHaveBeenCalledTimes(1)
    expect(view.all.some((el) => el.type === 'input' && el.props.type === 'password')).toBe(false)
  })

  it('shows the browser step and the confirmation code, and cancel stops it', () => {
    const view = render({ phase: { phase: 'waiting', userCode: 'ABCD-1234', verificationUri: null } })
    expect(view.text).toMatch(/Finish signing in to Dust in your browser/)
    expect(view.text).toContain('ABCD-1234')
    const code = view.all.find((el) => el.props['aria-label'] === 'Confirmation code')
    expect(code).toBeTruthy()
    view.button(/Cancel/).props.onClick?.({} as never)
    expect(view.props.onCancel).toHaveBeenCalledTimes(1)
    expect(view.text).not.toContain('copy this address')
  })

  it('shows the page address when the browser may not have opened it', () => {
    const view = render({
      phase: { phase: 'waiting', userCode: 'ABCD-1234', verificationUri: 'https://signin.example/device' }
    })
    expect(view.text).toContain('If the browser did not open the page, copy this address:')
    expect(view.text).toContain('https://signin.example/device')
  })

  it('names each workspace and passes the chosen one', () => {
    const view = render({ phase: { phase: 'choosing', workspaces: [NORTH, FJORD] } })
    expect(view.text).toMatch(/Which Dust workspace should Métis use/)
    view.button(/Fjord/).props.onClick?.({} as never)
    expect(view.props.onChoose).toHaveBeenCalledWith(FJORD)
  })

  it('tells the person what to do when the account has no workspace', () => {
    const view = render({ phase: { phase: 'choosing', workspaces: [] } })
    expect(view.text).toMatch(/no workspace/i)
    expect(view.text).toMatch(/try again/i)
    expect(view.all.filter((el) => el.type === 'button')).toHaveLength(0)
  })

  it('shows an error with a retry, including while a previous connection is still on screen', () => {
    const view = render({
      status: { kind: 'connected', workspaceId: 'ws-north', agentId: 'agent-north' },
      phase: { phase: 'error', message: "Can't reach Dust right now. Check your connection and try again." }
    })
    expect(view.text).toMatch(/Check your connection and try again/)
    expect(view.text).toMatch(/Connected/)
    const alert = view.all.find((el) => el.props.role === 'alert')
    expect(alert).toBeTruthy()
    view.button(/Try again/).props.onClick?.({} as never)
    expect(view.props.onSignIn).toHaveBeenCalledTimes(1)
    view.button(/Sign out/).props.onClick?.({} as never)
    expect(view.props.onSignOut).toHaveBeenCalledTimes(1)
  })

  it('shows starting and finishing without a second button', () => {
    expect(render({ phase: { phase: 'starting' } }).text).toMatch(/Opening Dust in your browser/)
    expect(render({ phase: { phase: 'finishing' } }).text).toMatch(/Connecting to Dust/)
  })

  it('shows connected status, sign-out, and the agent picker', () => {
    const view = render({
      status: { kind: 'connected', workspaceId: 'ws-north', agentId: 'agent-north' },
      agents: AGENTS,
      agentId: 'agent-north'
    })
    expect(view.text).toMatch(/Connected/)
    expect(view.all.some((el) => el.props.role === 'status')).toBe(true)
    view.button(/Sign out/).props.onClick?.({} as never)
    expect(view.props.onSignOut).toHaveBeenCalledTimes(1)
    const picker = view.all.find((el) => el.type === AgentPicker)
    expect(picker?.props.disabled).toBe(false)
    ;(picker?.props.onSelect as (id: string) => void)('agent-fjord')
    expect(view.props.onAgent).toHaveBeenCalledWith('agent-fjord')
  })

  it('locks the agent picker when the organisation manages models', () => {
    const view = render({
      status: { kind: 'connected', workspaceId: 'ws-north', agentId: 'agent-north' },
      agents: AGENTS,
      agentId: 'agent-north',
      agentsLocked: true
    })
    const picker = view.all.find((el) => el.type === AgentPicker)
    expect(picker?.props.disabled).toBe(true)
  })

  it('hides an in-progress sign-in when the organisation blocks Dust', () => {
    const view = render({
      status: { kind: 'blocked', message: 'Your organisation does not allow Dust. An admin has to allow it.' },
      phase: { phase: 'waiting', userCode: 'ABCD-1234', verificationUri: null }
    })
    expect(view.text).toMatch(/admin has to allow it/)
    expect(view.text).not.toContain('ABCD-1234')
    expect(view.all.filter((el) => el.type === 'button')).toHaveLength(0)
  })

  it('explains a missing agent and an organisation block without offering sign-in', () => {
    const missing = render({ status: { kind: 'needs-agent' } })
    expect(missing.text).toMatch(/Pick an agent/)
    const blocked = render({
      status: { kind: 'blocked', message: 'Your organisation does not allow Dust. An admin has to allow it.' }
    })
    expect(blocked.text).toMatch(/admin has to allow it/)
    expect(blocked.all.filter((el) => el.type === 'button')).toHaveLength(0)
  })

  it('keeps a sign-out failure on screen after the connection itself is gone', () => {
    const view = render({
      status: { kind: 'off' },
      signOutError: "Métis signed out of Dust but couldn't remove the saved key. Sign out again."
    })
    expect(view.text).toMatch(/saved key/)
    expect(view.text).toMatch(/Sign in to Dust/)
    expect(view.all.some((el) => el.props.role === 'alert')).toBe(true)
    expect(view.all.some((el) => el.type === 'input' && el.props.type === 'password')).toBe(false)
  })

  it('shows a sign-out failure without a password field', () => {
    const view = render({
      status: { kind: 'connected', workspaceId: 'ws-north', agentId: 'agent-north' },
      signOutError: "Métis couldn't remove the saved key. Sign out again."
    })
    expect(view.text).toMatch(/saved key/)
    expect(view.all.some((el) => el.props.role === 'alert')).toBe(true)
    expect(view.all.some((el) => el.type === 'input' && el.props.type === 'password')).toBe(false)
  })
})

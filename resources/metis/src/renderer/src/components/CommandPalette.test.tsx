import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  INITIAL_COMMAND_PALETTE_STATE,
  reduceCommandPalette,
  type CommandItem,
  type CommandPaletteEvent,
  type CommandPaletteState
} from '../lib/command-palette'
import { mountComponent, textOf, type Mounted } from '../test-helpers/hook-runtime'
import { CommandPalette, type CommandPaletteProps } from './CommandPalette'
import { CompanyPrepPanel } from './CompanyPrepPanel'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

let mounted: Mounted<CommandPaletteProps> | null = null

beforeEach(() => {
  mounted = null
})

afterEach(() => {
  mounted?.unmount()
  vi.unstubAllGlobals()
})

function makeCommands() {
  const onListen = vi.fn()
  const onSettings = vi.fn()
  const onDemo = vi.fn()
  const commands: CommandItem[] = [
    {
      id: 'start-listening',
      label: 'Start listening',
      group: 'Meetings',
      shortcut: 'CommandOrControl+L',
      icon: 'mic',
      run: onListen
    },
    {
      id: 'try-coach',
      label: 'Try Live Coach',
      group: 'Coach',
      keywords: ['demo', 'preview'],
      icon: 'coach',
      run: onDemo
    },
    {
      id: 'open-settings',
      label: 'Open settings',
      group: 'Settings',
      shortcut: 'CommandOrControl+,',
      icon: 'settings',
      run: onSettings
    }
  ]
  return { commands, onListen, onSettings, onDemo }
}

describe('CommandPalette', () => {
  it('renders nothing when closed and renders accessible dialog when open', () => {
    const { commands } = makeCommands()
    const dispatch = vi.fn()
    mounted = mountComponent(CommandPalette, {
      state: INITIAL_COMMAND_PALETTE_STATE,
      dispatch,
      commands
    })
    expect(mounted.tree()).toBeNull()

    mounted.update({ state: { phase: 'open', mode: 'commands', query: '', activeIndex: 0 } })
    const dialog = mounted.one((e) => e.props.role === 'dialog', 'dialog')
    expect(dialog.props['aria-modal']).toBe('true')
    expect(dialog.props['aria-label']).toBe('Command palette')
    expect(mounted.text()).toContain('Start listening')
    expect(mounted.text()).toContain('Try Live Coach')
    expect(mounted.text()).toContain('Open settings')
  })

  it('promotes Prep brief for "<Company>" on prep/brief prefix and on zero-match standalone company name', () => {
    const { commands } = makeCommands()
    const dispatch = vi.fn()
    mounted = mountComponent(CommandPalette, {
      state: { phase: 'open', mode: 'commands', query: 'prep Airbus', activeIndex: 0 },
      dispatch,
      commands
    })

    const options = mounted.all().filter((e) => e.props.role === 'option')
    expect(textOf(options[0])).toContain('Prep brief for "Airbus"')

    const dialog = mounted.one((e) => e.props.role === 'dialog', 'dialog')
    dialog.props.onKeyDown({ key: 'Enter', preventDefault: vi.fn() })
    expect(dispatch).toHaveBeenCalledWith({ type: 'enter-prep', company: 'Airbus' })

    // Zero command matches + standalone company query promotes Prep row too
    dispatch.mockClear()
    mounted.update({ state: { phase: 'open', mode: 'commands', query: 'TotalEnergies', activeIndex: 0 } })
    const fallbackOptions = mounted.all().filter((e) => e.props.role === 'option')
    expect(fallbackOptions).toHaveLength(1)
    expect(textOf(fallbackOptions[0])).toContain('Prep brief for "TotalEnergies"')

    mounted
      .one((e) => e.props.role === 'dialog', 'dialog')
      .props.onKeyDown({ key: 'Enter', preventDefault: vi.fn() })
    expect(dispatch).toHaveBeenCalledWith({ type: 'enter-prep', company: 'TotalEnergies' })
  })

  it('handles ArrowDown, ArrowUp, Enter, and Escape keyboard navigation cleanly', () => {
    const { commands, onDemo } = makeCommands()
    let state: CommandPaletteState = { phase: 'open', mode: 'commands', query: '', activeIndex: 0 }
    const dispatch = vi.fn((event: CommandPaletteEvent) => {
      state = reduceCommandPalette(state, event)
      mounted?.update({ state })
    })

    mounted = mountComponent(CommandPalette, { state, dispatch, commands })
    const sendKey = (key: string) =>
      mounted!
        .one((e) => e.props.role === 'dialog', 'dialog')
        .props.onKeyDown({ key, preventDefault: vi.fn() })

    sendKey('ArrowDown')
    expect(state).toEqual({ phase: 'open', mode: 'commands', query: '', activeIndex: 1 })
    sendKey('Enter')
    expect(onDemo).toHaveBeenCalledTimes(1)

    sendKey('ArrowUp')
    expect(state).toEqual({ phase: 'open', mode: 'commands', query: '', activeIndex: 0 })

    sendKey('Escape')
    expect(state).toEqual({ phase: 'closed' })
  })

  it('renders CompanyPrepPanel in prep mode with initialCompany and onBack', () => {
    const { commands } = makeCommands()
    const dispatch = vi.fn()
    mounted = mountComponent(CommandPalette, {
      state: { phase: 'open', mode: 'prep', company: 'Stripe' },
      dispatch,
      commands
    })
    const prepPanel = mounted.one((e) => e.type === CompanyPrepPanel, 'CompanyPrepPanel')
    expect(prepPanel.props.initialCompany).toBe('Stripe')
    prepPanel.props.onBack()
    expect(dispatch).toHaveBeenCalledWith({ type: 'back-to-commands' })
  })

  it('renders renderCoachDemo slot in coach-demo mode and supports returning to commands', () => {
    const { commands } = makeCommands()
    const dispatch = vi.fn()
    const renderCoachDemo = vi.fn(() => <div data-demo-slot>Interactive Coach Demo</div>)
    mounted = mountComponent(CommandPalette, {
      state: { phase: 'open', mode: 'coach-demo' },
      dispatch,
      commands,
      renderCoachDemo
    })
    expect(renderCoachDemo).toHaveBeenCalledTimes(1)
    expect(mounted.text()).toContain('Interactive Coach Demo')

    const backBtn = mounted
      .all()
      .filter((e) => e.type === 'button')
      .find((e) => e.props['aria-label'] === 'Back to commands')
    expect(backBtn).toBeDefined()
    backBtn!.props.onClick()
    expect(dispatch).toHaveBeenCalledWith({ type: 'back-to-commands' })
  })
})

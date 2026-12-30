import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { AgentStatus } from '../../components/AgentStatus'
import { mountComponent, textOf } from '../../test-helpers/hook-runtime'
import { IntelligenceTab, OperatorMcpServersSection } from './IntelligenceTab'
import { TimeSavedSettings } from './TimeSavedSettings'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

function makeSettings(): PublicSettings {
  return {
    managedKeys: [],
    graphifyEnabled: false,
    graphifyAutoRebuild: false,
    graphifyBackend: 'auto',
    publishBrainPages: false,
    encryptTranscripts: false,
    brainConsolidation: { enabled: false, maxPassesPerDay: 2, preferLocal: false },
    usageStats: { meetingsSummarized: 0, conversationMinutes: 0, firstMeetingAt: 0 },
    timeSaved: { writeupRatio: 0.25, floorMin: 5, capMin: 45 },
    meetingsFolder: '',
    resolvedMeetingsFolder: '',
    brainConnections: { dust: false, obsidian: false, notion: false, localFolders: [] }
  } as unknown as PublicSettings
}

function createFakeDocument(initiallyHidden: boolean) {
  let hidden = initiallyHidden
  const listeners = new Map<string, Set<() => void>>()
  const doc = {
    get hidden() {
      return hidden
    },
    addEventListener(event: string, fn: () => void) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event)?.add(fn)
    },
    removeEventListener(event: string, fn: () => void) {
      listeners.get(event)?.delete(fn)
    }
  }
  const setHidden = (next: boolean): void => {
    hidden = next
    for (const fn of listeners.get('visibilitychange') ?? []) fn()
  }
  return { doc, setHidden }
}

describe('IntelligenceTab & OperatorMcpServersSection hardening', () => {
  let mounted: Array<{ unmount: () => void }> = []

  beforeEach(() => {
    vi.useFakeTimers()
    mounted = []
  })

  afterEach(() => {
    for (const view of mounted) view.unmount()
    mounted = []
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('recovers from a rejected recallList() without staying stuck on the searching spinner', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      const recallList = vi.fn(() => Promise.reject(new Error('Not signed in.')))
      const operatorStatus = vi.fn(() => Promise.reject(new Error('offline')))
      const brainStructure = vi.fn(() => Promise.resolve({ state: 'idle', progress: '' }))
      vi.stubGlobal('window', {
        setInterval,
        clearInterval,
        toto: {
          recallList,
          operatorStatus,
          brainStructure,
          graphifyStatus: vi.fn(() => Promise.resolve({ installed: false })),
          brainConnectionsStatus: vi.fn(() => Promise.resolve({ dust: false, obsidian: false, notion: false })),
          timeSavedRead: vi.fn(() => Promise.resolve({ savedMinutes: 0, totalMeetings: 0 }))
        }
      })

      const view = mountComponent(IntelligenceTab, { settings: makeSettings(), patch: () => undefined })
      mounted.push(view)
      for (let i = 0; i < 6; i++) await Promise.resolve()

      const searchingOrbs = view.all().filter((el) => el.type === AgentStatus && el.props.kind === 'searching')
      expect(searchingOrbs).toHaveLength(0)
      expect(textOf(view.tree())).not.toContain('No meetings saved yet.')
      expect(textOf(view.tree())).toContain('Your meetings could not be read.')
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('asks for an unread meeting list again when the window comes back', async () => {
    const { doc, setHidden } = createFakeDocument(false)
    const recallList = vi
      .fn((): Promise<unknown[]> => Promise.resolve([]))
      .mockImplementationOnce(() => Promise.reject(new Error('History could not be read.')))
    vi.stubGlobal('document', doc)
    vi.stubGlobal('window', { setInterval, clearInterval, toto: { recallList } })

    const view = mountComponent(IntelligenceTab, { settings: makeSettings(), patch: () => undefined })
    mounted.push(view)
    for (let i = 0; i < 6; i++) await Promise.resolve()
    expect(textOf(view.tree())).toContain('Métis tries again when you come back to this window.')

    setHidden(true)
    setHidden(false)
    for (let i = 0; i < 6; i++) await Promise.resolve()
    expect(recallList).toHaveBeenCalledTimes(2)
    expect(textOf(view.tree())).toContain('No meetings saved yet.')
    expect(textOf(view.tree())).not.toContain('could not be read')
  })

  it('asks again on a focus too, because the window of the app never says it was hidden', async () => {
    const recallList = vi
      .fn((): Promise<unknown[]> => Promise.resolve([]))
      .mockImplementationOnce(() => Promise.reject(new Error('History could not be read.')))
    const focus = new Set<() => void>()
    vi.stubGlobal('document', createFakeDocument(false).doc)
    vi.stubGlobal('window', {
      setInterval,
      clearInterval,
      addEventListener: (event: string, fn: () => void) => void (event === 'focus' && focus.add(fn)),
      removeEventListener: (_event: string, fn: () => void) => void focus.delete(fn),
      toto: { recallList }
    })

    const view = mountComponent(IntelligenceTab, { settings: makeSettings(), patch: () => undefined })
    mounted.push(view)
    for (let i = 0; i < 6; i++) await Promise.resolve()
    for (const fn of [...focus]) fn()
    for (let i = 0; i < 6; i++) await Promise.resolve()
    expect(recallList).toHaveBeenCalledTimes(2)
    expect(textOf(view.tree())).toContain('No meetings saved yet.')
    // An answered list is not asked for again.
    for (const fn of [...focus]) fn()
    expect(recallList).toHaveBeenCalledTimes(2)
  })

  it('pauses brainStructure and operatorStatus polling while document.hidden is true and resumes on visible', async () => {
    const { doc, setHidden } = createFakeDocument(true)
    const brainStructure = vi.fn(() => Promise.resolve({ state: 'idle', progress: '' }))
    const operatorStatus = vi.fn(() => Promise.resolve({ mcpServers: [] }))
    vi.stubGlobal('document', doc)
    vi.stubGlobal('window', {
      setInterval,
      clearInterval,
      toto: {
        recallList: vi.fn(() => Promise.resolve([])),
        operatorStatus,
        brainStructure,
        graphifyStatus: vi.fn(() => Promise.resolve({ installed: false })),
        brainConnectionsStatus: vi.fn(() => Promise.resolve({ dust: false, obsidian: false, notion: false })),
        timeSavedRead: vi.fn(() => Promise.resolve({ savedMinutes: 0, totalMeetings: 0 }))
      }
    })

    const tab = mountComponent(IntelligenceTab, { settings: makeSettings(), patch: () => undefined })
    const mcp = mountComponent(OperatorMcpServersSection, {})
    mounted.push(tab, mcp)
    await Promise.resolve()

    const initialBrainCalls = brainStructure.mock.calls.length
    const initialMcpCalls = operatorStatus.mock.calls.length

    // Advance 32 seconds while hidden: neither poller should fire background ticks
    vi.advanceTimersByTime(32_000)
    await Promise.resolve()
    expect(brainStructure.mock.calls.length).toBe(initialBrainCalls)
    expect(operatorStatus.mock.calls.length).toBe(initialMcpCalls)

    // Becoming visible triggers an immediate refresh
    setHidden(false)
    await Promise.resolve()
    expect(brainStructure.mock.calls.length).toBeGreaterThan(initialBrainCalls)
    expect(operatorStatus.mock.calls.length).toBeGreaterThan(initialMcpCalls)
  })
})

/** Every element in a component's own output, without rendering its children. */
function elementsOf(node: unknown): Array<{ props: Record<string, unknown> }> {
  if (Array.isArray(node)) return node.flatMap(elementsOf)
  if (!node || typeof node !== 'object' || !('props' in node)) return []
  const element = node as { props: Record<string, unknown> }
  return [element, ...elementsOf(element.props.children)]
}

describe('Time saved: the minimum stays at or below the maximum', () => {
  const sliders = (floorMin: number, capMin: number) => {
    const sent: Array<Partial<PublicSettings>> = []
    const settings = {
      ...makeSettings(),
      usageStats: { meetingsSummarized: 1, conversationMinutes: 40, firstMeetingAt: 1 },
      timeSaved: { writeupRatio: 0.2, floorMin, capMin }
    } as PublicSettings
    const all = elementsOf(TimeSavedSettings({ settings, patch: (p) => void sent.push(p) }))
    const row = (label: string) => all.find((e) => e.props.label === label)!.props
    return {
      sent,
      minimum: row('Minimum credited per meeting') as { value: number; onChange: (v: number) => void },
      maximum: row('Maximum credited per meeting') as { value: number; onChange: (v: number) => void },
      says: all.some((e) => String(e.props.children).includes('The minimum stays at or below the maximum.'))
    }
  }

  it('moves the other slider along', () => {
    const up = sliders(5, 5)
    up.minimum.onChange(30)
    expect(up.sent.at(-1)?.timeSaved).toMatchObject({ floorMin: 30, capMin: 30 })
    const down = sliders(30, 45)
    down.maximum.onChange(5)
    expect(down.sent.at(-1)?.timeSaved).toMatchObject({ floorMin: 5, capMin: 5 })
    expect(down.says).toBe(true)
  })

  it('shows the maximum that is counted for a pair saved the wrong way round', () => {
    expect(sliders(30, 5).maximum.value).toBe(30)
  })
})

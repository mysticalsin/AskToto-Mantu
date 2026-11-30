import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { AgentStatus } from '../../components/AgentStatus'
import { mountComponent, textOf } from '../../test-helpers/hook-runtime'
import { IntelligenceTab, OperatorMcpServersSection } from './IntelligenceTab'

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
      await Promise.resolve()
      await Promise.resolve()

      const searchingOrbs = view.all().filter((el) => el.type === AgentStatus && el.props.kind === 'searching')
      expect(searchingOrbs).toHaveLength(0)
      expect(textOf(view.tree())).toContain('No meetings saved yet.')
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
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

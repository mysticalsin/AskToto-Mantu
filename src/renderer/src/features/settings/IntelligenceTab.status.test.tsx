/**
 * MF-32: a rejected graph status must show an error and Retry, not the loading orb.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GraphStatus, PublicSettings } from '@shared/ipc'
import { AgentStatus } from '../../components/AgentStatus'
import { deferred, mountComponent, textOf, type El } from '../../test-helpers/hook-runtime'
import { GraphSection } from './IntelligenceTab'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const graphifyStatus = vi.fn()
const graphifyRebuild = vi.fn()
const STATUS_ERROR = 'Could not read the graph status.'
let open: Array<{ unmount: () => void }> = []

function settings(over: Partial<PublicSettings> = {}): PublicSettings {
  return {
    managedKeys: [],
    graphifyEnabled: true,
    graphifyAutoRebuild: false,
    graphifyBackend: 'auto',
    ...over
  } as unknown as PublicSettings
}

function readyStatus(over: Partial<GraphStatus> = {}): GraphStatus {
  return {
    enabled: true,
    installed: true,
    backend: 'claude',
    building: false,
    hasGraph: true,
    nodes: 4,
    edges: 7,
    ...over
  }
}

function mountGraph(over: Partial<PublicSettings> = {}): ReturnType<typeof mountComponent> {
  const view = mountComponent(GraphSection, { settings: settings(over), patch: () => undefined })
  open.push(view)
  return view
}

function loadingOrbs(mounted: ReturnType<typeof mountComponent>): El[] {
  return mounted.all().filter((el) => el.type === AgentStatus && el.props.kind === 'loading')
}

function buttonNamed(mounted: ReturnType<typeof mountComponent>, label: string): El | undefined {
  return mounted.all().find((el) => el.type === 'button' && textOf(el).trim() === label)
}

function retoggle(mounted: ReturnType<typeof mountComponent>): void {
  mounted.update({ settings: settings({ graphifyEnabled: false }) })
  mounted.update({ settings: settings({ graphifyEnabled: true }) })
}

beforeEach(() => {
  graphifyStatus.mockReset()
  graphifyRebuild.mockReset()
  vi.stubGlobal('window', { toto: { graphifyStatus, graphifyRebuild } })
})
afterEach(() => {
  for (const view of open) view.unmount()
  open = []
  vi.unstubAllGlobals()
})

describe('Intelligence graph status', () => {
  it('shows an error and Retry when graphifyStatus rejects, and no loader', async () => {
    graphifyStatus.mockRejectedValue(new Error('graphify-status-down'))
    const mounted = mountGraph()
    await mounted.settle()
    const alert = mounted.all().find((el) => el.props.role === 'alert')
    expect(textOf(alert).trim()).toBe(STATUS_ERROR)
    expect(mounted.text()).not.toContain('graphify-status-down')
    expect(buttonNamed(mounted, 'Retry')?.props.type).toBe('button')
    expect(loadingOrbs(mounted)).toEqual([])
  })

  it('Retry after a success fills the tab and removes the error', async () => {
    graphifyStatus.mockRejectedValueOnce(new Error('graphify-status-down')).mockResolvedValueOnce(readyStatus())
    const mounted = mountGraph()
    await mounted.settle()
    const retry = buttonNamed(mounted, 'Retry')
    expect(retry).toBeDefined()
    retry?.props.onClick()
    await mounted.settle()
    expect(mounted.text()).toContain('4 nodes · 7 links')
    expect(mounted.text()).not.toContain(STATUS_ERROR)
    expect(buttonNamed(mounted, 'Retry')).toBeUndefined()
    expect(loadingOrbs(mounted)).toEqual([])
  })

  it('shows the loader while the first read is still pending, then the graph', async () => {
    const pending = deferred<GraphStatus>()
    graphifyStatus.mockReturnValue(pending.promise)
    const mounted = mountGraph()
    expect(loadingOrbs(mounted)).toHaveLength(1)
    expect(mounted.text()).not.toContain(STATUS_ERROR)
    expect(buttonNamed(mounted, 'Retry')).toBeUndefined()
    pending.resolve(readyStatus())
    await mounted.settle()
    expect(mounted.text()).toContain('4 nodes · 7 links')
    expect(loadingOrbs(mounted)).toEqual([])
    expect(mounted.text()).not.toContain(STATUS_ERROR)
  })

  it('uses the fixed line when the rejection is not an Error', async () => {
    graphifyStatus.mockRejectedValue('status-read-failed')
    const mounted = mountGraph()
    await mounted.settle()
    expect(mounted.text()).toContain(STATUS_ERROR)
    expect(mounted.text()).not.toContain('status-read-failed')
    expect(loadingOrbs(mounted)).toEqual([])
    expect(buttonNamed(mounted, 'Retry')).toBeDefined()
  })

  it('keeps the error and hides the loader when Retry rejects again', async () => {
    graphifyStatus.mockRejectedValue(new Error('still-down'))
    const mounted = mountGraph()
    await mounted.settle()
    buttonNamed(mounted, 'Retry')?.props.onClick()
    await mounted.settle()
    expect(mounted.text()).toContain(STATUS_ERROR)
    expect(mounted.text()).not.toContain('still-down')
    expect(loadingOrbs(mounted)).toEqual([])
    expect(buttonNamed(mounted, 'Retry')?.props.type).toBe('button')
  })

  it('keeps the error on screen while Retry is still waiting', async () => {
    const retrying = deferred<GraphStatus>()
    let calls = 0
    graphifyStatus.mockImplementation(() => {
      calls += 1
      if (calls === 1) return Promise.reject(new Error('down'))
      return retrying.promise
    })
    const mounted = mountGraph()
    await mounted.settle()
    buttonNamed(mounted, 'Retry')?.props.onClick()
    await mounted.settle()
    expect(mounted.text()).toContain(STATUS_ERROR)
    expect(loadingOrbs(mounted)).toEqual([])
    retrying.resolve(readyStatus())
    await mounted.settle()
    expect(mounted.text()).toContain('4 nodes · 7 links')
    expect(mounted.text()).not.toContain(STATUS_ERROR)
  })

  it('shows the error when a later read fails after a graph was shown', async () => {
    let calls = 0
    graphifyStatus.mockImplementation(() => {
      calls += 1
      if (calls === 1) return Promise.resolve(readyStatus())
      return Promise.reject(new Error('later-down'))
    })
    const mounted = mountGraph()
    await mounted.settle()
    expect(mounted.text()).toContain('4 nodes · 7 links')
    retoggle(mounted)
    await mounted.settle()
    expect(mounted.text()).toContain(STATUS_ERROR)
    expect(mounted.text()).not.toContain('later-down')
    expect(mounted.text()).not.toContain('4 nodes')
    expect(loadingOrbs(mounted)).toEqual([])
  })

  it('ignores a stale rejection after a newer status arrives', async () => {
    const first = deferred<GraphStatus>()
    let calls = 0
    graphifyStatus.mockImplementation(() => {
      calls += 1
      if (calls === 1) return first.promise
      return Promise.resolve(readyStatus())
    })
    const mounted = mountGraph()
    retoggle(mounted)
    await mounted.settle()
    expect(mounted.text()).toContain('4 nodes · 7 links')
    first.reject(new Error('late'))
    await mounted.settle()
    expect(mounted.text()).toContain('4 nodes · 7 links')
    expect(mounted.text()).not.toContain(STATUS_ERROR)
    expect(loadingOrbs(mounted)).toEqual([])
  })

  it('ignores a stale success after a newer read fails', async () => {
    const first = deferred<GraphStatus>()
    let calls = 0
    graphifyStatus.mockImplementation(() => {
      calls += 1
      if (calls === 1) return first.promise
      return Promise.reject(new Error('newer-down'))
    })
    const mounted = mountGraph()
    retoggle(mounted)
    await mounted.settle()
    expect(mounted.text()).toContain(STATUS_ERROR)
    expect(loadingOrbs(mounted)).toEqual([])
    first.resolve(readyStatus())
    await mounted.settle()
    expect(mounted.text()).toContain(STATUS_ERROR)
    expect(mounted.text()).not.toContain('4 nodes')
  })

  it('a successful rebuild clears the status error', async () => {
    let calls = 0
    graphifyStatus.mockImplementation(() => {
      calls += 1
      if (calls === 1) return Promise.resolve(readyStatus())
      return Promise.reject(new Error('later-down'))
    })
    graphifyRebuild.mockResolvedValue(readyStatus({ nodes: 9, edges: 3 }))
    const mounted = mountGraph()
    await mounted.settle()
    retoggle(mounted)
    await mounted.settle()
    expect(mounted.text()).toContain(STATUS_ERROR)
    const rebuild = buttonNamed(mounted, 'Rebuild now')
    expect(rebuild?.props.disabled).toBe(false)
    rebuild?.props.onClick()
    await mounted.settle()
    expect(mounted.text()).toContain('9 nodes · 3 links')
    expect(mounted.text()).not.toContain(STATUS_ERROR)
    expect(loadingOrbs(mounted)).toEqual([])
  })

  it('a late status rejection does not undo a rebuild that already landed', async () => {
    const late = deferred<GraphStatus>()
    let calls = 0
    graphifyStatus.mockImplementation(() => {
      calls += 1
      if (calls === 1) return Promise.resolve(readyStatus())
      return late.promise
    })
    graphifyRebuild.mockResolvedValue(readyStatus({ nodes: 9, edges: 3 }))
    const mounted = mountGraph()
    await mounted.settle()
    retoggle(mounted)
    const rebuild = buttonNamed(mounted, 'Rebuild now')
    expect(rebuild?.props.disabled).toBe(false)
    rebuild?.props.onClick()
    await mounted.settle()
    expect(mounted.text()).toContain('9 nodes · 3 links')
    late.reject(new Error('late'))
    await mounted.settle()
    expect(mounted.text()).toContain('9 nodes · 3 links')
    expect(mounted.text()).not.toContain(STATUS_ERROR)
    expect(loadingOrbs(mounted)).toEqual([])
  })

  it('shows a graph tool error from a successful read, not the status-read line', async () => {
    graphifyStatus.mockResolvedValue(
      readyStatus({ hasGraph: false, nodes: undefined, edges: undefined, error: 'Graph tool refused the folder.' })
    )
    const mounted = mountGraph()
    await mounted.settle()
    expect(mounted.text()).toContain('Graph tool refused the folder.')
    expect(mounted.text()).not.toContain(STATUS_ERROR)
    expect(buttonNamed(mounted, 'Retry')).toBeUndefined()
    expect(loadingOrbs(mounted)).toEqual([])
  })

  it('says a failed rebuild left the older graph on screen', async () => {
    graphifyStatus.mockResolvedValue(readyStatus())
    graphifyRebuild.mockResolvedValue(readyStatus({ error: 'Graph tool refused the folder.' }))
    const mounted = mountGraph()
    await mounted.settle()
    buttonNamed(mounted, 'Rebuild now')?.props.onClick()
    await mounted.settle()
    expect(mounted.text()).toContain('4 nodes · 7 links')
    expect(mounted.text()).toContain('The last rebuild failed, so the graph shown is the older one.')
    expect(mounted.text()).toContain('Graph tool refused the folder.')
  })

  it('says what stands in the way and offers no rebuild while the settings allow no graph', async () => {
    const blocked = { encryptTranscripts: true, publishBrainPages: false }
    graphifyStatus.mockResolvedValue(readyStatus({ hasGraph: false, nodes: undefined, edges: undefined }))
    const mounted = mountGraph(blocked)
    await mounted.settle()
    expect(mounted.text()).toContain('Turn on "Publish meeting intelligence"')
    expect(mounted.text()).not.toContain('Select Rebuild now')
    expect(buttonNamed(mounted, 'Rebuild now')?.props.disabled).toBe(true)

    mounted.update({ settings: settings({ ...blocked, managedKeys: ['publishBrainPages'] }) })
    await mounted.settle()
    expect(mounted.text()).toContain('Your organization turned "Publish meeting intelligence" off.')

    mounted.update({ settings: settings({ ...blocked, publishBrainPages: true }) })
    await mounted.settle()
    expect(mounted.text()).toContain('No graph yet. Select Rebuild now to create one.')
    expect(buttonNamed(mounted, 'Rebuild now')?.props.disabled).toBe(false)
  })

  it('asks again when publishing is switched, because the graph is then built from another folder', async () => {
    const none = { hasGraph: false, nodes: undefined, edges: undefined }
    graphifyStatus
      .mockResolvedValueOnce(readyStatus({ ...none, error: 'Graph tool refused the folder.' }))
      .mockResolvedValue(readyStatus(none))
    const mounted = mountGraph({ publishBrainPages: false })
    await mounted.settle()
    expect(mounted.text()).toContain('Graph tool refused the folder.')
    mounted.update({ settings: settings({ publishBrainPages: true }) })
    await mounted.settle()
    expect(graphifyStatus).toHaveBeenCalledTimes(2)
    expect(mounted.text()).not.toContain('Graph tool refused the folder.')
  })
})

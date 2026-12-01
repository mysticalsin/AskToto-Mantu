import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import type { BrainStructureView } from '@shared/brain-structure'
import { deferred, mountComponent, textOf, type El } from '../../test-helpers/hook-runtime'
import { layoutRemember, layoutSnapshot } from './brain-layout-status'
import { IntelligenceTab } from './IntelligenceTab'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const initialLayout = { line: 'Organized', ok: true, busy: false }
const organized: BrainStructureView = { ok: true, line: 'Organized', items: [], progress: '' }
const reorganizing: BrainStructureView = {
  ok: true,
  line: 'Reorganizing the brain.',
  items: [],
  progress: 'Reorganizing the brain.'
}

type Mounted = ReturnType<typeof mountComponent>
const open: Mounted[] = []

function settings(): PublicSettings {
  return PublicSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    hasApiKey: false,
    providerReady: false,
    visionReady: false,
    hasKeys: {},
    hasEncryption: true,
    resolvedMeetingsFolder: ''
  })
}

function buttonNamed(mounted: Mounted, label: string): El {
  return mounted.one((el) => el.type === 'button' && textOf(el).trim() === label, label)
}

function liveText(mounted: Mounted): string {
  return textOf(mounted.one((el) => el.props['aria-live'] === 'polite', 'brain status')).trim()
}

function installWindow(
  brainStructure: (req: { op: string }) => Promise<BrainStructureView>,
  timer?: { tick?: () => void }
): void {
  vi.stubGlobal('window', {
    setInterval: (fn: () => void, ms?: number) => {
      if (timer) {
        timer.tick = fn
        return 1
      }
      return globalThis.setInterval(fn, ms)
    },
    clearInterval: (id: ReturnType<typeof setInterval>) => {
      if (!timer) globalThis.clearInterval(id)
    },
    toto: {
      brainStructure,
      recallList: () => Promise.resolve([])
    }
  })
}

beforeEach(() => {
  layoutRemember(initialLayout)
})

afterEach(() => {
  for (const view of open) view.unmount()
  open.length = 0
  layoutRemember(initialLayout)
  vi.unstubAllGlobals()
})

describe('Intelligence layout latch survives leaving Settings', () => {
  it('keeps a running reorganize busy after remount and refuses the other action', async () => {
    const calls: string[] = []
    const job = deferred<BrainStructureView>()
    let running = false
    installWindow((req) => {
      calls.push(req.op)
      if (req.op === 'status') return Promise.resolve(running ? reorganizing : organized)
      if (req.op === 'reorganize') {
        running = true
        return job.promise
      }
      return Promise.resolve({
        ok: false,
        line: 'Could not restore the previous layout.',
        items: [],
        progress: '',
        error: 'busy'
      })
    })
    const first = mountComponent(IntelligenceTab, { settings: settings(), patch: () => undefined })
    open.push(first)
    await first.settle()
    expect(liveText(first)).toBe('Organized')
    expect(buttonNamed(first, 'Reorganize').props.disabled).toBe(false)

    buttonNamed(first, 'Reorganize').props.onClick()
    await first.settle()
    expect(liveText(first)).toBe('Reorganizing the brain.')
    expect(buttonNamed(first, 'Reorganize').props.disabled).toBe(true)
    expect(layoutSnapshot()).toEqual({ line: 'Reorganizing the brain.', ok: true, busy: true })

    first.unmount()
    open.length = 0
    const again = mountComponent(IntelligenceTab, { settings: settings(), patch: () => undefined })
    open.push(again)
    expect(liveText(again)).toBe('Reorganizing the brain.')
    expect(buttonNamed(again, 'Reorganize').props.disabled).toBe(true)
    expect(buttonNamed(again, 'Restore previous layout').props.disabled).toBe(true)
    expect(again.text()).not.toContain('Restoring the previous layout.')

    await again.settle()
    expect(liveText(again)).toBe('Reorganizing the brain.')
    expect(buttonNamed(again, 'Reorganize').props.disabled).toBe(true)
    buttonNamed(again, 'Restore previous layout').props.onClick()
    buttonNamed(again, 'Reorganize').props.onClick()
    await again.settle()
    expect(again.text()).not.toContain('Restore the previous layout?')
    expect(again.text()).not.toContain('Restoring the previous layout.')
    expect(liveText(again)).toBe('Reorganizing the brain.')
    expect(calls.filter((op) => op === 'reorganize')).toEqual(['reorganize'])
    expect(calls.filter((op) => op === 'restore')).toEqual([])

    running = false
    job.resolve(organized)
    await again.settle()
    const returned = mountComponent(IntelligenceTab, { settings: settings(), patch: () => undefined })
    open.push(returned)
    expect(liveText(returned)).toBe('Organized')
    expect(buttonNamed(returned, 'Reorganize').props.disabled).toBe(false)
    expect(layoutSnapshot().busy).toBe(false)
    expect(layoutSnapshot().line).toBe('Organized')
  })

  it('keeps a busy line when the status read fails and shows the failure once idle', async () => {
    const reads: Array<'reject' | 'progress' | 'blank'> = ['reject', 'progress', 'blank', 'reject']
    installWindow((req) => {
      if (req.op !== 'status') {
        return Promise.resolve({
          ok: false,
          line: 'Could not restore the previous layout.',
          items: [],
          progress: '',
          error: 'busy'
        })
      }
      const next = reads.shift() ?? 'blank'
      if (next === 'reject') return Promise.reject(new Error('status-down'))
      if (next === 'progress') return Promise.resolve({ ...reorganizing, progress: '  Reorganizing the brain.  ' })
      return Promise.resolve({ ...organized, progress: '   ' })
    })
    layoutRemember({ line: 'Reorganizing the brain.', ok: true, busy: true })
    const busy = mountComponent(IntelligenceTab, { settings: settings(), patch: () => undefined })
    open.push(busy)
    await busy.settle()
    expect(liveText(busy)).toBe('Reorganizing the brain.')
    expect(busy.text()).not.toContain('Could not read the brain status.')
    expect(busy.text()).not.toContain('status-down')
    expect(buttonNamed(busy, 'Reorganize').props.disabled).toBe(true)
    expect(layoutSnapshot().busy).toBe(true)

    busy.unmount()
    open.length = 0
    layoutRemember(initialLayout)
    const progressed = mountComponent(IntelligenceTab, { settings: settings(), patch: () => undefined })
    open.push(progressed)
    await progressed.settle()
    expect(liveText(progressed)).toBe('Reorganizing the brain.')
    expect(buttonNamed(progressed, 'Reorganize').props.disabled).toBe(true)
    expect(layoutSnapshot()).toEqual({ line: 'Reorganizing the brain.', ok: true, busy: true })

    progressed.unmount()
    open.length = 0
    const idle = mountComponent(IntelligenceTab, { settings: settings(), patch: () => undefined })
    open.push(idle)
    await idle.settle()
    expect(liveText(idle)).toBe('Organized')
    expect(buttonNamed(idle, 'Reorganize').props.disabled).toBe(false)
    expect(layoutSnapshot().busy).toBe(false)

    idle.unmount()
    open.length = 0
    const failed = mountComponent(IntelligenceTab, { settings: settings(), patch: () => undefined })
    open.push(failed)
    await failed.settle()
    expect(liveText(failed)).toBe('Could not read the brain status.')
    expect(failed.text()).not.toContain('status-down')
    expect(String(failed.one((el) => el.props['aria-live'] === 'polite', 'brain status').props.className)).toContain(
      'var(--color-danger)'
    )
    expect(buttonNamed(failed, 'Reorganize').props.disabled).toBe(false)
    expect(layoutSnapshot()).toEqual({
      line: 'Could not read the brain status.',
      ok: false,
      busy: false
    })
  })

  it('does not let an in-flight progress poll replace a settled reorganize', async () => {
    const job = deferred<BrainStructureView>()
    const again = deferred<BrainStructureView>()
    const held: Array<ReturnType<typeof deferred<BrainStructureView>>> = []
    let polls = 0
    let started = 0
    const timer: { tick?: () => void } = {}
    installWindow((req) => {
      if (req.op === 'status') {
        polls += 1
        if (polls === 1) return Promise.resolve(organized)
        const pending = deferred<BrainStructureView>()
        held.push(pending)
        return pending.promise
      }
      if (req.op === 'reorganize') {
        started += 1
        return started === 1 ? job.promise : again.promise
      }
      return Promise.resolve({
        ok: false,
        line: 'Could not restore the previous layout.',
        items: [],
        progress: '',
        error: 'busy'
      })
    }, timer)
    const mounted = mountComponent(IntelligenceTab, { settings: settings(), patch: () => undefined })
    open.push(mounted)
    await mounted.settle()
    buttonNamed(mounted, 'Reorganize').props.onClick()
    await mounted.settle()
    expect(liveText(mounted)).toBe('Reorganizing the brain.')
    timer.tick?.()
    await Promise.resolve()
    job.reject(new Error('disk failed'))
    await Promise.resolve()
    expect(held).toHaveLength(1)
    held[0]?.resolve(reorganizing)
    await mounted.settle()
    expect(liveText(mounted)).toBe('Could not reorganize the brain. The layout may be incomplete.')
    expect(mounted.text()).not.toContain('disk failed')
    expect(buttonNamed(mounted, 'Reorganize').props.disabled).toBe(false)
    expect(layoutSnapshot()).toEqual({
      line: 'Could not reorganize the brain. The layout may be incomplete.',
      ok: false,
      busy: false
    })
    buttonNamed(mounted, 'Reorganize').props.onClick()
    await mounted.settle()
    expect(liveText(mounted)).toBe('Reorganizing the brain.')
    expect(layoutSnapshot().busy).toBe(true)
    expect(started).toBe(2)
    timer.tick?.()
    await Promise.resolve()
    expect(held).toHaveLength(2)
    again.resolve(organized)
    await Promise.resolve()
    held[1]?.resolve(reorganizing)
    await mounted.settle()
    expect(liveText(mounted)).toBe('Organized')
    expect(mounted.text()).not.toContain('disk failed')
    expect(buttonNamed(mounted, 'Reorganize').props.disabled).toBe(false)
    expect(layoutSnapshot()).toEqual({ line: 'Organized', ok: true, busy: false })
  })

  it('remounts a settled restore failure in the danger colour with the actions available', () => {
    layoutRemember({ line: 'Could not restore the previous layout.', ok: false, busy: false })
    installWindow(() => new Promise<BrainStructureView>(() => undefined))
    const mounted = mountComponent(IntelligenceTab, { settings: settings(), patch: () => undefined })
    open.push(mounted)
    const live = mounted.one((el) => el.props['aria-live'] === 'polite', 'brain status')
    expect(textOf(live).trim()).toBe('Could not restore the previous layout.')
    expect(String(live.props.className)).toContain('var(--color-danger)')
    expect(buttonNamed(mounted, 'Reorganize').props.disabled).toBe(false)
    expect(buttonNamed(mounted, 'Restore previous layout').props.disabled).toBe(false)
    expect(mounted.text()).not.toContain('Organized')
  })
})

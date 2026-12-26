import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CaptureRightRow } from '@shared/capture-rights'
import { mountComponent, type Mounted } from '../test-helpers/hook-runtime'

/**
 * Pins F9: Listen's rights fix never runs the audible self-test during a meeting, never mounts the hook on
 * Windows, stays quiet when meeting audio was already granted, and stays quiet after a live grant too.
 * The only copy is "Turn on Meeting audio" while the grant is still off. onReady still fires once per edge.
 */
const flags = vi.hoisted(() => ({ windows: false }))
const hook = vi.hoisted(() => ({
  useCaptureRights: vi.fn(),
  viewProps: null as null | {
    meetingLive?: boolean
    hideLabel?: boolean
    row?: { buttonLabel?: string | null }
  }
}))

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)
vi.mock('../lib/keys', () => ({
  get isWindows() {
    return flags.windows
  }
}))
vi.mock('./CaptureRightRow', () => ({
  useCaptureRights: hook.useCaptureRights,
  CaptureRightRowView: (props: {
    meetingLive?: boolean
    hideLabel?: boolean
    row?: { buttonLabel?: string | null }
  }) => {
    hook.viewProps = props
    return props.row?.buttonLabel || null
  }
}))

import { ListenRightsFix } from './ListenRightsFix'
import { OnboardingCaptureRight } from './OnboardingCaptureRight'

function rightsRow(over: Partial<CaptureRightRow> = {}): CaptureRightRow {
  return {
    kind: 'meetingAudio',
    label: 'Meeting audio',
    status: 'needs-ok',
    statusText: 'Needs your OK',
    fix: 'ask',
    buttonLabel: 'Allow',
    hint: null,
    ...over
  }
}

function bag(rows: CaptureRightRow[]) {
  return { rows, busyKind: null as string | null, fix: vi.fn(), helpFor: () => null }
}

function expandTree(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map((child) => expandTree(child))
  if (!isValidElement(node)) return node
  const el = node as ReactElement<{ children?: ReactNode }>
  if (typeof el.type === 'function') return expandTree((el.type as (props: unknown) => ReactNode)(el.props))
  if (el.props.children === undefined || el.props.children === null) return el
  return { ...el, props: { ...el.props, children: expandTree(el.props.children) } }
}

function mountListen(props: { onReady?: () => void } = {}): Mounted<Record<string, never>> {
  function Harness(): ReactNode {
    return expandTree(createElement(ListenRightsFix, props))
  }
  return mountComponent(Harness as () => unknown, {})
}

beforeEach(() => {
  flags.windows = false
  hook.useCaptureRights.mockReset()
  hook.useCaptureRights.mockReturnValue(bag([]))
  hook.viewProps = null
})

describe('ListenRightsFix', () => {
  it('uses the rights hook once, with autoTest off (no tone during a meeting)', () => {
    mountListen()
    expect(hook.useCaptureRights).toHaveBeenCalledTimes(1)
    expect(hook.useCaptureRights).toHaveBeenCalledWith({ autoTest: false })
  })

  it('never mounts the rights hook on Windows (loopback needs no grant, and nothing may play)', () => {
    flags.windows = true
    const mounted = mountListen()
    expect(mounted.text()).toBe('')
    expect(mounted.text()).not.toContain('Meeting audio is on')
    expect(mounted.text()).not.toContain('Turn on Meeting audio')
    expect(hook.useCaptureRights).not.toHaveBeenCalled()
  })

  it('returns null when the row is already OS-granted on mount', async () => {
    const onReady = vi.fn()
    hook.useCaptureRights.mockReturnValue(
      bag([rightsRow({ status: 'ready', statusText: 'Ready', fix: 'none', buttonLabel: null })])
    )
    const ready = mountListen({ onReady })
    expect(ready.text()).toBe('')
    expect(onReady).not.toHaveBeenCalled()
    hook.useCaptureRights.mockReturnValue(bag([rightsRow({ fix: 'test', buttonLabel: 'Test meeting audio' })]))
    const testing = mountListen({ onReady })
    expect(testing.text()).toBe('')
    expect(testing.text()).not.toContain('Meeting audio is on.')
    expect(onReady).not.toHaveBeenCalled()
    const state = bag([])
    hook.useCaptureRights.mockReturnValue(state)
    const polled = mountListen({ onReady })
    expect(polled.text()).toBe('')
    state.rows = [rightsRow({ status: 'ready', statusText: 'Ready', fix: 'none', buttonLabel: null })]
    polled.update({})
    await polled.settle()
    expect(polled.text()).toBe('')
    expect(onReady).not.toHaveBeenCalled()
  })

  it('passes a live meeting through to the row', () => {
    hook.useCaptureRights.mockReturnValue({
      ...bag([rightsRow({ fix: 'ask', buttonLabel: 'Allow' })]),
      meetingLive: true
    })
    mountListen()
    expect(hook.viewProps?.meetingLive).toBe(true)
  })

  it('shows Turn on Meeting audio while off and nothing after a live grant', async () => {
    const onReady = vi.fn()
    const state = bag([rightsRow()])
    hook.useCaptureRights.mockReturnValue(state)
    const mounted = mountListen({ onReady })
    expect(mounted.text()).toBe('Turn on Meeting audio')
    expect(hook.viewProps?.hideLabel).toBe(true)
    expect(mounted.all().some((el) => el.props.role === 'status')).toBe(false)
    expect(mounted.all().some((el) => el.props['data-listen-rights-fix'] !== undefined)).toBe(true)
    expect(onReady).not.toHaveBeenCalled()
    state.rows = [rightsRow({ status: 'ready', statusText: 'Ready', fix: 'none', buttonLabel: null })]
    mounted.update({})
    await mounted.settle()
    expect(mounted.text()).toBe('')
    expect(mounted.all().some((el) => el.props.role === 'status')).toBe(false)
    expect(mounted.all().some((el) => el.props['data-listen-rights-fix'] !== undefined)).toBe(false)
    expect(onReady).toHaveBeenCalledTimes(1)
    mounted.update({})
    await mounted.settle()
    expect(mounted.text()).toBe('')
    expect(onReady).toHaveBeenCalledTimes(1)
  })

  it('shows the same one line for the Settings step, then nothing once granted', async () => {
    const onReady = vi.fn()
    const state = bag([rightsRow({ fix: 'open-settings', buttonLabel: 'Open System Settings' })])
    hook.useCaptureRights.mockReturnValue(state)
    const mounted = mountListen({ onReady })
    expect(mounted.text()).toBe('Turn on Meeting audio')
    expect(mounted.text()).not.toContain('Open System Settings')
    expect(mounted.text()).not.toContain('Meeting audio is on')
    state.rows = [rightsRow({ status: 'ready', statusText: 'Ready', fix: 'none', buttonLabel: null })]
    mounted.update({})
    await mounted.settle()
    expect(mounted.text()).toBe('')
    expect(onReady).toHaveBeenCalledTimes(1)
  })

  it('shows nothing when a live grant leaves only the self-test', async () => {
    const onReady = vi.fn()
    const state = bag([rightsRow()])
    hook.useCaptureRights.mockReturnValue(state)
    const mounted = mountListen({ onReady })
    expect(mounted.text()).toBe('Turn on Meeting audio')
    state.rows = [rightsRow({ status: 'needs-ok', fix: 'test', buttonLabel: 'Test meeting audio' })]
    mounted.update({})
    await mounted.settle()
    expect(mounted.text()).toBe('')
    expect(mounted.text()).not.toContain('Meeting audio is on')
    expect(mounted.text()).not.toContain('Test meeting audio')
    expect(onReady).toHaveBeenCalledTimes(1)
  })

  it('keeps Reopen wording while off and shows nothing once that grant lands', async () => {
    const onReady = vi.fn()
    const state = bag([rightsRow({ fix: 'reopen', buttonLabel: 'Reopen now' })])
    hook.useCaptureRights.mockReturnValue(state)
    const mounted = mountListen({ onReady })
    expect(mounted.text()).toBe('Reopen now')
    expect(mounted.text()).not.toContain('Meeting audio is on')
    state.rows = [rightsRow({ status: 'ready', statusText: 'Ready', fix: 'none', buttonLabel: null })]
    mounted.update({})
    await mounted.settle()
    expect(mounted.text()).toBe('')
    expect(onReady).toHaveBeenCalledTimes(1)
  })

  it('brings the off line back if the grant is lost, then stays silent on the next grant', async () => {
    const onReady = vi.fn()
    const state = bag([rightsRow()])
    hook.useCaptureRights.mockReturnValue(state)
    const mounted = mountListen({ onReady })
    state.rows = [rightsRow({ status: 'ready', statusText: 'Ready', fix: 'none', buttonLabel: null })]
    mounted.update({})
    await mounted.settle()
    expect(mounted.text()).toBe('')
    expect(onReady).toHaveBeenCalledTimes(1)
    state.rows = [rightsRow({ fix: 'ask', buttonLabel: 'Allow' })]
    mounted.update({})
    await mounted.settle()
    expect(mounted.text()).toBe('Turn on Meeting audio')
    expect(onReady).toHaveBeenCalledTimes(1)
    state.rows = [rightsRow({ status: 'ready', statusText: 'Ready', fix: 'none', buttonLabel: null })]
    mounted.update({})
    await mounted.settle()
    expect(mounted.text()).toBe('')
    expect(onReady).toHaveBeenCalledTimes(2)
  })

  it('renders nothing after a grant when onReady is omitted', async () => {
    const state = bag([rightsRow()])
    hook.useCaptureRights.mockReturnValue(state)
    const mounted = mountListen()
    expect(mounted.text()).toBe('Turn on Meeting audio')
    state.rows = [rightsRow({ status: 'ready', statusText: 'Ready', fix: 'none', buttonLabel: null })]
    mounted.update({})
    await mounted.settle()
    expect(mounted.text()).toBe('')
    expect(mounted.all()).toEqual([])
  })

  it('stays silent when a ready row still carries a stale ask label', async () => {
    const onReady = vi.fn()
    const state = bag([rightsRow()])
    hook.useCaptureRights.mockReturnValue(state)
    const mounted = mountListen({ onReady })
    state.rows = [rightsRow({ status: 'ready', statusText: 'Ready', fix: 'ask', buttonLabel: 'Allow' })]
    mounted.update({})
    await mounted.settle()
    expect(mounted.text()).toBe('')
    expect(mounted.text()).not.toContain('Turn on Meeting audio')
    expect(mounted.text()).not.toContain('Meeting audio is on')
    expect(onReady).toHaveBeenCalledTimes(1)
  })

  it('shows Repair while off and nothing when the ready text is the old sentence', async () => {
    const onReady = vi.fn()
    const state = bag([rightsRow({ fix: 'repair', buttonLabel: 'Repair', hint: 'Check the setting' })])
    hook.useCaptureRights.mockReturnValue(state)
    const mounted = mountListen({ onReady })
    expect(mounted.text()).toBe('Repair')
    expect(mounted.text()).not.toContain('Meeting audio is on')
    state.rows = [
      rightsRow({ status: 'ready', statusText: 'Meeting audio is on.', fix: 'none', buttonLabel: null, hint: null })
    ]
    mounted.update({})
    await mounted.settle()
    expect(mounted.text()).toBe('')
    expect(mounted.all().some((el) => el.props.role === 'status')).toBe(false)
    expect(onReady).toHaveBeenCalledTimes(1)
  })

  it('stays silent when screen and meeting audio become ready in one update', async () => {
    const onReady = vi.fn()
    const state = bag([
      rightsRow({ kind: 'screen', label: 'Screen' }),
      rightsRow({ statusText: 'Needs your OK' })
    ])
    hook.useCaptureRights.mockReturnValue(state)
    const mounted = mountListen({ onReady })
    expect(mounted.text()).toBe('Turn on Meeting audio')
    state.rows = [
      rightsRow({
        kind: 'screen',
        label: 'Screen',
        status: 'ready',
        statusText: 'Ready',
        fix: 'none',
        buttonLabel: null
      }),
      rightsRow({ status: 'ready', statusText: 'Meeting audio is on.', fix: 'none', buttonLabel: null })
    ]
    mounted.update({})
    await mounted.settle()
    expect(mounted.text()).toBe('')
    expect(mounted.text()).not.toContain('Meeting audio is on')
    expect(onReady).toHaveBeenCalledTimes(1)
  })

  it('follows an in-place grant on the same row object without a status line', () => {
    const onReady = vi.fn()
    const row = rightsRow({ statusText: 'Needs your OK' })
    const state = bag([row])
    hook.useCaptureRights.mockReturnValue(state)
    const mounted = mountListen({ onReady })
    expect(mounted.text()).toBe('Turn on Meeting audio')
    row.status = 'ready'
    row.statusText = 'Meeting audio is on.'
    row.fix = 'none'
    row.buttonLabel = null
    mounted.update({})
    expect(mounted.text()).toBe('')
    expect(mounted.all().some((el) => el.props.role === 'status')).toBe(false)
    expect(onReady).toHaveBeenCalledTimes(1)
    row.status = 'needs-ok'
    row.statusText = 'Needs your OK'
    row.fix = 'ask'
    row.buttonLabel = 'Allow'
    mounted.update({})
    expect(mounted.text()).toBe('Turn on Meeting audio')
    expect(onReady).toHaveBeenCalledTimes(1)
  })

  it('hides the line while busy, and a later onReady is not called again', async () => {
    const first = vi.fn()
    const second = vi.fn()
    const props: { onReady?: () => void } = { onReady: first }
    const state = bag([rightsRow()])
    state.busyKind = 'meetingAudio'
    hook.useCaptureRights.mockReturnValue(state)
    const mounted = mountListen(props)
    expect(mounted.text()).toBe('Turn on Meeting audio')
    expect(hook.viewProps?.hideLabel).toBe(true)
    state.rows = [rightsRow({ status: 'ready', statusText: 'Ready', fix: 'none', buttonLabel: null })]
    state.busyKind = 'meetingAudio'
    mounted.update({})
    await mounted.settle()
    expect(mounted.text()).toBe('')
    expect(mounted.text()).not.toContain('Working')
    expect(mounted.text()).not.toContain('Meeting audio is on')
    expect(first).toHaveBeenCalledTimes(1)
    props.onReady = second
    mounted.update({})
    await mounted.settle()
    expect(mounted.text()).toBe('')
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
  })

  it('stays on the ask while a screen row is blocked, then shows nothing when it clears', async () => {
    const onReady = vi.fn()
    const state = bag([
      rightsRow({
        kind: 'screen',
        label: 'Screen',
        status: 'blocked',
        statusText: 'Blocked by your organisation',
        fix: 'ask',
        buttonLabel: 'Allow'
      }),
      rightsRow()
    ])
    hook.useCaptureRights.mockReturnValue(state)
    const mounted = mountListen({ onReady })
    expect(mounted.text()).toBe('Turn on Meeting audio')
    expect(mounted.text()).not.toContain('Meeting audio is on')
    expect(onReady).not.toHaveBeenCalled()
    state.rows = [
      rightsRow({
        kind: 'screen',
        label: 'Screen',
        status: 'ready',
        statusText: 'Ready',
        fix: 'none',
        buttonLabel: null
      }),
      rightsRow({ status: 'ready', statusText: 'Ready', fix: 'test', buttonLabel: 'Test meeting audio' })
    ]
    mounted.update({})
    await mounted.settle()
    expect(mounted.text()).toBe('')
    expect(mounted.text()).not.toContain('Test meeting audio')
    expect(mounted.text()).not.toContain('Meeting audio is on')
    expect(onReady).toHaveBeenCalledTimes(1)
  })

  it('renders nothing when the grant listener throws', () => {
    const onReady = vi.fn(() => {
      throw new Error('listener failed')
    })
    const state = bag([rightsRow()])
    hook.useCaptureRights.mockReturnValue(state)
    const mounted = mountListen({ onReady })
    expect(mounted.text()).toBe('Turn on Meeting audio')
    state.rows = [rightsRow({ status: 'ready', statusText: 'Ready', fix: 'none', buttonLabel: null })]
    expect(() => mounted.update({})).toThrow('listener failed')
    expect(mounted.text()).toBe('')
    expect(mounted.text()).not.toContain('Meeting audio is on')
    expect(onReady).toHaveBeenCalledTimes(1)
  })
})

describe('OnboardingCaptureRight', () => {
  it('is the one place that runs the self-tests, and it resumes setup after a reopen', () => {
    mountComponent(OnboardingCaptureRight, { onStatus: () => undefined })
    expect(hook.useCaptureRights).toHaveBeenCalledTimes(1)
    expect(hook.useCaptureRights).toHaveBeenCalledWith({ resumeOnboarding: true, autoTest: true })
  })
})

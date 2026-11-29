import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CaptureRightRow } from '@shared/capture-rights'
import { mountComponent, type Mounted } from '../test-helpers/hook-runtime'

/**
 * Pins F9: Listen's rights fix never runs the audible self-test during a meeting, never mounts the hook on
 * Windows, stays quiet when meeting audio was already granted on mount, and announces a live grant once.
 */
const flags = vi.hoisted(() => ({ windows: false, linux: false }))
const hook = vi.hoisted(() => ({
  useCaptureRights: vi.fn(),
  viewProps: null as null | { meetingLive?: boolean }
}))

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)
vi.mock('../lib/keys', () => ({
  get isWindows() {
    return flags.windows
  },
  get isLinux() {
    return flags.linux
  }
}))
vi.mock('./CaptureRightRow', () => ({
  useCaptureRights: hook.useCaptureRights,
  CaptureRightRowView: (props: { meetingLive?: boolean }) => {
    hook.viewProps = props
    return null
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
  flags.linux = false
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
    expect(hook.useCaptureRights).not.toHaveBeenCalled()
  })

  it('never mounts the rights hook on Linux (there is no Mac grant to ask for)', () => {
    flags.linux = true
    const mounted = mountListen()
    expect(mounted.text()).toBe('')
    expect(hook.useCaptureRights).not.toHaveBeenCalled()
  })

  it('returns null when the row is already OS-granted on mount', () => {
    const onReady = vi.fn()
    hook.useCaptureRights.mockReturnValue(
      bag([rightsRow({ status: 'ready', statusText: 'Ready', fix: 'none', buttonLabel: null })])
    )
    const ready = mountListen({ onReady })
    expect(ready.text()).toBe('')
    expect(onReady).not.toHaveBeenCalled()
    hook.useCaptureRights.mockReturnValue(bag([rightsRow({ fix: 'test', buttonLabel: 'Test meeting audio' })]))
    const testing = mountListen({ onReady })
    expect(testing.text()).not.toContain('Meeting audio is on.')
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

  it('renders "Meeting audio is on." and fires onReady once after a live grant', async () => {
    const onReady = vi.fn()
    const state = bag([rightsRow()])
    hook.useCaptureRights.mockReturnValue(state)
    const mounted = mountListen({ onReady })
    expect(mounted.text()).not.toContain('Meeting audio is on.')
    expect(mounted.all().some((el) => el.props['data-listen-rights-fix'] !== undefined)).toBe(true)
    state.rows = [rightsRow({ status: 'ready', statusText: 'Ready', fix: 'none', buttonLabel: null })]
    mounted.update({})
    await mounted.settle()
    expect(mounted.text()).toContain('Meeting audio is on.')
    expect(onReady).toHaveBeenCalledTimes(1)
    mounted.update({})
    await mounted.settle()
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

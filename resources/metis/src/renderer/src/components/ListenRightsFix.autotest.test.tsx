import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Pins F9 blocker 5 without reading any source file: Listen's rights fix never runs the audible self-test (the tone)
 * during a meeting and never mounts the rights hook on Windows; only onboarding runs the self-tests.
 */
const hook = vi.hoisted(() => ({ useCaptureRights: vi.fn() }))
vi.mock('./CaptureRightRow', () => ({
  useCaptureRights: hook.useCaptureRights,
  CaptureRightRowView: () => null
}))

beforeEach(() => {
  hook.useCaptureRights.mockReset()
  hook.useCaptureRights.mockReturnValue({ rows: [], busyKind: null, fix: vi.fn(), helpFor: () => null })
  vi.resetModules()
})

const mac = () => vi.doMock('../lib/keys', () => ({ isWindows: false }))
const windows = () => vi.doMock('../lib/keys', () => ({ isWindows: true }))

describe('ListenRightsFix', () => {
  it('uses the rights hook once, with autoTest off (no tone during a meeting)', async () => {
    mac()
    const { ListenRightsFix } = await import('./ListenRightsFix')
    renderToStaticMarkup(<ListenRightsFix />)
    expect(hook.useCaptureRights).toHaveBeenCalledTimes(1)
    expect(hook.useCaptureRights).toHaveBeenCalledWith({ autoTest: false })
  })

  it('never mounts the rights hook on Windows (loopback needs no grant, and nothing may play)', async () => {
    windows()
    const { ListenRightsFix } = await import('./ListenRightsFix')
    expect(renderToStaticMarkup(<ListenRightsFix />)).toBe('')
    expect(hook.useCaptureRights).not.toHaveBeenCalled()
  })
})

describe('OnboardingCaptureRight', () => {
  it('is the one place that runs the self-tests, and it resumes setup after a reopen', async () => {
    mac()
    const { OnboardingCaptureRight } = await import('./OnboardingCaptureRight')
    renderToStaticMarkup(<OnboardingCaptureRight onStatus={() => undefined} />)
    expect(hook.useCaptureRights).toHaveBeenCalledTimes(1)
    expect(hook.useCaptureRights).toHaveBeenCalledWith({ resumeOnboarding: true, autoTest: true })
  })
})

import { describe, expect, it, vi } from 'vitest'
import type { PlatformPermissions, ScreenDiagnosisState } from '@shared/screen-permission'
import { createCaptureRights, isBlankFrame, type CaptureRightsDeps } from './capture-rights'

const SEC = 'x-apple.systempreferences:com.apple.preference.security?'

function diag(state: ScreenDiagnosisState): NonNullable<PlatformPermissions['screenDiagnosis']> {
  return { state, reasons: [], action: 'none', duplicates: [], grantedFor: null, repairFailed: false }
}

/** BGRA frame of w*h pixels from a per-pixel colour function. */
function frame(w: number, h: number, px: (i: number) => [number, number, number]): Buffer {
  const b = Buffer.alloc(w * h * 4)
  for (let i = 0; i < w * h; i++) {
    const [r, g, bl] = px(i)
    b[i * 4] = bl
    b[i * 4 + 1] = g
    b[i * 4 + 2] = r
    b[i * 4 + 3] = 255
  }
  return b
}
const thumb = (bitmap: Buffer, w = 8, h = 8) => ({
  thumbnail: { isEmpty: () => false, getSize: () => ({ width: w, height: h }), toBitmap: () => bitmap }
})

function setup(over: Partial<CaptureRightsDeps> & { perms?: Partial<PlatformPermissions>; media?: Record<string, string> } = {}) {
  const media = { microphone: 'not-determined', screen: 'not-determined', ...(over.media ?? {}) }
  const deps = {
    platform: 'darwin',
    systemVersion: '14.4',
    systemPreferences: {
      getMediaAccessStatus: vi.fn((k: string) => media[k as 'microphone' | 'screen']),
      askForMediaAccess: vi.fn(async () => true)
    },
    desktopCapturer: { getSources: vi.fn(async () => [] as unknown[]) },
    shell: { openExternal: vi.fn(async () => undefined) },
    probeScreen: vi.fn(async () => true),
    readPerms: () =>
      ({
        microphone: 'unknown',
        screenRecording: 'unknown',
        screenDiagnosis: diag('not-asked'),
        ...(over.perms ?? {})
      }) as PlatformPermissions,
    audit: vi.fn(),
    ...over
  } as unknown as CaptureRightsDeps & {
    systemPreferences: { getMediaAccessStatus: ReturnType<typeof vi.fn>; askForMediaAccess: ReturnType<typeof vi.fn> }
    desktopCapturer: { getSources: ReturnType<typeof vi.fn> }
    shell: { openExternal: ReturnType<typeof vi.fn> }
    probeScreen: ReturnType<typeof vi.fn>
    audit: ReturnType<typeof vi.fn>
  }
  return { deps, rights: createCaptureRights(deps) }
}

describe('ask on macOS', () => {
  it('microphone never asked: raises the system prompt and opens nothing', async () => {
    const { deps, rights } = setup()
    expect(await rights.ask('microphone')).toEqual({ outcome: 'prompted' })
    expect(deps.systemPreferences.askForMediaAccess).toHaveBeenCalledWith('microphone')
    expect(deps.shell.openExternal).not.toHaveBeenCalled()
  })

  it('microphone denied: opens the exact pane, no second prompt', async () => {
    const { deps, rights } = setup({ media: { microphone: 'denied' } })
    expect(await rights.ask('microphone')).toEqual({ outcome: 'opened-settings' })
    expect(deps.shell.openExternal).toHaveBeenCalledWith(`${SEC}Privacy_Microphone`)
    expect(deps.systemPreferences.askForMediaAccess).not.toHaveBeenCalled()
  })

  it('microphone with a status macOS cannot name (unknown): opens the pane instead of doing nothing', async () => {
    const { deps, rights } = setup({ media: { microphone: 'unknown' } })
    expect(await rights.ask('microphone')).toEqual({ outcome: 'opened-settings' })
    expect(deps.shell.openExternal).toHaveBeenCalledWith(`${SEC}Privacy_Microphone`)
    expect(deps.systemPreferences.askForMediaAccess).not.toHaveBeenCalled()
  })

  it('microphone restricted: nothing to open, reported as blocked', async () => {
    const { deps, rights } = setup({ media: { microphone: 'restricted' } })
    expect(await rights.ask('microphone')).toEqual({ outcome: 'blocked' })
    expect(deps.shell.openExternal).not.toHaveBeenCalled()
    expect(deps.systemPreferences.askForMediaAccess).not.toHaveBeenCalled()
  })

  it('screen never asked: the capture probe raises the prompt, the pane stays closed', async () => {
    const { deps, rights } = setup({ perms: { screenDiagnosis: diag('not-asked') } })
    expect(await rights.ask('screen')).toEqual({ outcome: 'prompted' })
    expect(deps.probeScreen).toHaveBeenCalledTimes(1)
    expect(deps.shell.openExternal).not.toHaveBeenCalled()
  })

  it('screen denied: makes the registering request once, then opens Privacy_ScreenCapture', async () => {
    const { deps, rights } = setup({ perms: { screenDiagnosis: diag('denied') } })
    expect(await rights.ask('screen')).toEqual({ outcome: 'opened-settings' })
    expect(deps.shell.openExternal).toHaveBeenCalledWith(`${SEC}Privacy_ScreenCapture`)
    expect(deps.probeScreen).toHaveBeenCalledTimes(1)
  })

  it('screen restricted: blocked, nothing opens', async () => {
    const { deps, rights } = setup({ perms: { screenDiagnosis: diag('restricted') } })
    expect(await rights.ask('screen')).toEqual({ outcome: 'blocked' })
    expect(deps.shell.openExternal).not.toHaveBeenCalled()
  })

  it('meeting audio follows the screen right until screen is on', async () => {
    const { deps, rights } = setup({ perms: { screenDiagnosis: diag('not-asked') } })
    expect(await rights.ask('meetingAudio')).toEqual({ outcome: 'prompted' })
    expect(deps.probeScreen).toHaveBeenCalledTimes(1)
    const denied = setup({ perms: { screenDiagnosis: diag('denied') } })
    await denied.rights.ask('meetingAudio')
    expect(denied.deps.shell.openExternal).toHaveBeenCalledWith(`${SEC}Privacy_ScreenCapture`)
  })

  it('meeting audio with screen already on: the audio-capture pane on 14.4+, the screen pane before', async () => {
    const on = { perms: { screenRecording: 'granted', screenDiagnosis: diag('granted') } as Partial<PlatformPermissions> }
    const a = setup({ ...on, systemVersion: '14.4' })
    expect(await a.rights.ask('meetingAudio')).toEqual({ outcome: 'opened-settings' })
    expect(a.deps.shell.openExternal).toHaveBeenCalledWith(`${SEC}Privacy_AudioCapture`)
    const b = setup({ ...on, systemVersion: '13.6' })
    await b.rights.ask('meetingAudio')
    expect(b.deps.shell.openExternal).toHaveBeenCalledWith(`${SEC}Privacy_ScreenCapture`)
  })

  it('accessibility only opens the pane, it never raises a prompt', async () => {
    const { deps, rights } = setup()
    expect(await rights.ask('accessibility')).toEqual({ outcome: 'opened-settings' })
    expect(deps.shell.openExternal).toHaveBeenCalledWith(`${SEC}Privacy_Accessibility`)
  })

  it('rejects an unknown kind without opening anything', async () => {
    const { deps, rights } = setup()
    expect(await rights.ask('camera' as never)).toEqual({ outcome: 'none' })
    expect(deps.shell.openExternal).not.toHaveBeenCalled()
  })
})

describe('ask on Windows', () => {
  const win = (extra: Parameters<typeof setup>[0] = {}) => setup({ platform: 'win32', systemVersion: '10.0.22631', ...extra })

  it('microphone denied opens the privacy page; never asked leaves the prompt to the renderer capture', async () => {
    const denied = win({ media: { microphone: 'denied' } })
    expect(await denied.rights.ask('microphone')).toEqual({ outcome: 'opened-settings' })
    expect(denied.deps.shell.openExternal).toHaveBeenCalledWith('ms-settings:privacy-microphone')
    const fresh = win({ media: { microphone: 'not-determined' } })
    expect(await fresh.rights.ask('microphone')).toEqual({ outcome: 'renderer-prompt' })
    expect(fresh.deps.shell.openExternal).not.toHaveBeenCalled()
    expect(fresh.deps.systemPreferences.askForMediaAccess).not.toHaveBeenCalled()
  })

  it('meeting audio needs no permission: nothing opens, no admin step', async () => {
    const { deps, rights } = win()
    expect(await rights.ask('meetingAudio')).toEqual({ outcome: 'none' })
    expect(deps.shell.openExternal).not.toHaveBeenCalled()
  })

  it('screen refused by Windows opens the graphics-capture page', async () => {
    const { deps, rights } = win({ perms: { screenRecording: 'denied', screenDiagnosis: undefined } })
    expect(await rights.ask('screen')).toEqual({ outcome: 'opened-settings' })
    expect(deps.shell.openExternal).toHaveBeenCalledWith('ms-settings:privacy-graphicscaptureprogrammatic')
  })

  it('accessibility does not exist on Windows', async () => {
    const { deps, rights } = win()
    expect(await rights.ask('accessibility')).toEqual({ outcome: 'none' })
    expect(deps.shell.openExternal).not.toHaveBeenCalled()
  })
})

describe('audit', () => {
  it('records each ask as permission.ask with the right and the outcome only', async () => {
    const { deps, rights } = setup({ media: { microphone: 'denied' } })
    await rights.ask('microphone')
    expect(deps.audit).toHaveBeenCalledWith('permission.ask', { kind: 'microphone', outcome: 'opened-settings' })
  })
})

describe('testScreen', () => {
  const varied = frame(8, 8, (i) => [(i * 37) % 255, (i * 91) % 255, (i * 13) % 255])

  it('passes when the frame has content', async () => {
    const { deps, rights } = setup()
    deps.desktopCapturer.getSources.mockResolvedValue([thumb(varied)])
    expect(await rights.testScreen()).toEqual({ state: 'passed' })
  })

  it('a fully black frame fails (macOS hands back black without a working grant)', async () => {
    const { deps, rights } = setup()
    deps.desktopCapturer.getSources.mockResolvedValue([thumb(frame(8, 8, () => [0, 0, 0]))])
    expect(await rights.testScreen()).toEqual({ state: 'failed' })
  })

  it('a single flat colour fails as blank', async () => {
    const { deps, rights } = setup()
    deps.desktopCapturer.getSources.mockResolvedValue([thumb(frame(8, 8, () => [200, 200, 200]))])
    expect(await rights.testScreen()).toEqual({ state: 'failed' })
  })

  it('no sources, an empty thumbnail, or a refused capture is blocked, not failed', async () => {
    const none = setup()
    expect(await none.rights.testScreen()).toEqual({ state: 'blocked', reason: 'unavailable' })
    const empty = setup()
    empty.deps.desktopCapturer.getSources.mockResolvedValue([
      { thumbnail: { isEmpty: () => true, getSize: () => ({ width: 0, height: 0 }), toBitmap: () => Buffer.alloc(0) } }
    ])
    expect(await empty.rights.testScreen()).toEqual({ state: 'blocked', reason: 'permission' })
    const thrown = setup()
    thrown.deps.desktopCapturer.getSources.mockRejectedValue(new Error('Failed to get sources.'))
    expect(await thrown.rights.testScreen()).toEqual({ state: 'blocked', reason: 'permission' })
  })

  it('grabs one small frame, and audits only the verdict, never pixels', async () => {
    const { deps, rights } = setup()
    deps.desktopCapturer.getSources.mockResolvedValue([thumb(varied)])
    await rights.testScreen()
    const opts = deps.desktopCapturer.getSources.mock.calls[0][0]
    expect(opts.types).toEqual(['screen'])
    expect(opts.thumbnailSize.width).toBeLessThanOrEqual(256)
    expect(deps.audit).toHaveBeenCalledWith('permission.test', { kind: 'screen', state: 'passed' })
    expect(JSON.stringify(deps.audit.mock.calls)).not.toMatch(/bitmap|dataUrl|png/i)
  })
})

describe('isBlankFrame', () => {
  it('is true for all-black, all-one-colour or empty frames, false for real content', () => {
    expect(isBlankFrame(frame(4, 4, () => [0, 0, 0]))).toBe(true)
    expect(isBlankFrame(frame(4, 4, () => [9, 9, 9]))).toBe(true)
    expect(isBlankFrame(Buffer.alloc(0))).toBe(true)
    expect(isBlankFrame(frame(4, 4, (i) => (i === 5 ? [255, 255, 255] : [0, 0, 0])))).toBe(false)
  })
})

describe('R6: the app is registered with macOS before its pane is opened', () => {
  it('a denied screen right makes the real capture request first, then opens the pane because it is still refused', async () => {
    const order: string[] = []
    const { deps, rights } = setup({ perms: { screenRecording: 'denied', screenDiagnosis: diag('denied') } })
    deps.probeScreen.mockImplementation(async () => (order.push('probe'), true))
    deps.shell.openExternal.mockImplementation(async () => void order.push('open'))
    expect(await rights.ask('screen')).toEqual({ outcome: 'opened-settings' })
    expect(order).toEqual(['probe', 'open'])
  })

  it('opens nothing when the request itself turned the right on, and says a prompt was raised', async () => {
    let calls = 0
    const { deps, rights } = setup({
      readPerms: () =>
        ({ microphone: 'granted', screenRecording: 'granted', screenDiagnosis: diag(calls++ === 0 ? 'denied' : 'needs-relaunch') }) as PlatformPermissions
    })
    expect(await rights.ask('meetingAudio')).toEqual({ outcome: 'prompted' })
    expect(deps.probeScreen).toHaveBeenCalledTimes(1)
    expect(deps.shell.openExternal).not.toHaveBeenCalled()
  })

  it('requests only once: the next ask goes straight to the pane', async () => {
    const { deps, rights } = setup({ perms: { screenRecording: 'denied', screenDiagnosis: diag('denied') } })
    await rights.ask('screen')
    await rights.ask('screen')
    expect(deps.probeScreen).toHaveBeenCalledTimes(1)
    expect(deps.shell.openExternal).toHaveBeenCalledTimes(2)
  })
})

describe('F9: System Settings pane fallbacks (macOS 27)', () => {
  it('tries the next address when the exact one is refused, and reports none only when all are', async () => {
    const refuse = vi.fn(async (url: string) => {
      if (!url.endsWith('Privacy_ScreenCapture') || url.includes('settings.PrivacySecurity')) return undefined
      throw new Error('unknown anchor')
    })
    const t = setup({ systemVersion: '27.2', perms: { screenDiagnosis: diag('denied') }, shell: { openExternal: refuse } })
    // denied after the one real request: the pane opens, falling back to the next address
    expect((await t.rights.ask('screen')).outcome).toBe('opened-settings')
    expect(t.deps.probeScreen).toHaveBeenCalledTimes(1)
    expect(refuse.mock.calls.map((c) => c[0])).toEqual([
      `${SEC}Privacy_ScreenCapture`,
      'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_ScreenCapture'
    ])
    const dead = setup({
      systemVersion: '27.2',
      perms: { screenDiagnosis: diag('denied') },
      shell: { openExternal: vi.fn(async () => Promise.reject(new Error('no'))) }
    })
    expect((await dead.rights.ask('screen')).outcome).toBe('none')
  })
})

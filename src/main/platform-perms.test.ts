import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { desktopCapturer, systemPreferences } from 'electron'
import {
  clearScreenProbe,
  getNativeSpeechPermissions,
  getPlatformPermissions,
  noteScreenCaptureOutcome,
  permissionAskTargets,
  probeScreenCapture,
  setScreenDiagnosisProvider,
  windowsScreenStatus
} from './platform-perms'

vi.mock('electron', () => ({
  systemPreferences: { getMediaAccessStatus: vi.fn() },
  desktopCapturer: { getSources: vi.fn() }
}))

const REAL_PLATFORM = process.platform

/** process.platform is configurable in Node — flip it for the duration of a platform-specific test. */
function setPlatform(p: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: p, configurable: true })
}

beforeEach(() => {
  clearScreenProbe()
})

afterEach(() => {
  setPlatform(REAL_PLATFORM)
  vi.mocked(systemPreferences.getMediaAccessStatus).mockReset()
  vi.mocked(desktopCapturer.getSources).mockReset()
  clearScreenProbe()
  setScreenDiagnosisProvider(null)
})

describe('getNativeSpeechPermissions — current native authority without diagnosis or probe fallback', () => {
  it('reads macOS microphone and screen revocation on every call', () => {
    setPlatform('darwin')
    let status: 'granted' | 'denied' = 'granted'
    vi.mocked(systemPreferences.getMediaAccessStatus).mockImplementation(() => status)
    expect(getNativeSpeechPermissions()).toEqual({ microphone: 'granted', screenRecording: 'granted' })
    status = 'denied'
    expect(getNativeSpeechPermissions()).toEqual({ microphone: 'denied', screenRecording: 'denied' })
    expect(vi.mocked(systemPreferences.getMediaAccessStatus).mock.calls).toEqual([
      ['microphone'],
      ['screen'],
      ['microphone'],
      ['screen']
    ])
  })

  it('reads Windows microphone revocation without querying unsupported screen status', () => {
    setPlatform('win32')
    vi.mocked(systemPreferences.getMediaAccessStatus).mockReturnValueOnce('granted').mockReturnValueOnce('denied')
    expect(getNativeSpeechPermissions()).toEqual({ microphone: 'granted', screenRecording: 'unknown' })
    expect(getNativeSpeechPermissions()).toEqual({ microphone: 'denied', screenRecording: 'unknown' })
    expect(vi.mocked(systemPreferences.getMediaAccessStatus).mock.calls).toEqual([['microphone'], ['microphone']])
  })

  it('does not elevate unknown macOS native status from an earlier successful probe', async () => {
    setPlatform('darwin')
    vi.mocked(desktopCapturer.getSources).mockResolvedValue([{ id: 'screen:0' }] as never)
    await probeScreenCapture()
    vi.mocked(desktopCapturer.getSources).mockClear()
    vi.mocked(systemPreferences.getMediaAccessStatus).mockReturnValue('not-determined')
    expect(getNativeSpeechPermissions()).toEqual({ microphone: 'unknown', screenRecording: 'unknown' })
    expect(desktopCapturer.getSources).not.toHaveBeenCalled()
    // The existing readiness API retains its deliberate probe fallback.
    expect(getPlatformPermissions().screenRecording).toBe('granted')
  })

  it('never consults the diagnosis provider or performs a capture probe', () => {
    setPlatform('darwin')
    const diagnosis = vi.fn(() => {
      throw new Error('Unexpected settings-backed diagnosis read')
    })
    setScreenDiagnosisProvider(diagnosis)
    vi.mocked(systemPreferences.getMediaAccessStatus).mockReturnValue('granted')
    expect(getNativeSpeechPermissions()).toEqual({ microphone: 'granted', screenRecording: 'granted' })
    expect(diagnosis).not.toHaveBeenCalled()
    expect(desktopCapturer.getSources).not.toHaveBeenCalled()
  })

  it('treats a failed native query as unknown without leaking its error or skipping the other query', () => {
    setPlatform('darwin')
    vi.mocked(systemPreferences.getMediaAccessStatus).mockImplementation((kind) => {
      if (kind === 'microphone') throw new Error('Private native permission detail')
      return 'granted'
    })
    expect(getNativeSpeechPermissions()).toEqual({ microphone: 'unknown', screenRecording: 'granted' })
    expect(vi.mocked(systemPreferences.getMediaAccessStatus).mock.calls).toEqual([['microphone'], ['screen']])
  })

  it('reports Linux not-required without invoking native permission APIs or diagnosis', () => {
    setPlatform('linux')
    const diagnosis = vi.fn(() => {
      throw new Error('Unexpected settings-backed diagnosis read')
    })
    setScreenDiagnosisProvider(diagnosis)
    expect(getNativeSpeechPermissions()).toEqual({ microphone: 'not-required', screenRecording: 'not-required' })
    expect(systemPreferences.getMediaAccessStatus).not.toHaveBeenCalled()
    expect(desktopCapturer.getSources).not.toHaveBeenCalled()
    expect(diagnosis).not.toHaveBeenCalled()
  })
})

describe('getPlatformPermissions — Windows microphone', () => {
  // systemPreferences.getMediaAccessStatus('microphone') is supported on win32 as well as darwin
  // (electron.d.ts marks it `@platform win32,darwin`) — Windows should report a real status instead
  // of the old hardcoded 'unknown'.
  it('reports granted when the OS says granted', () => {
    setPlatform('win32')
    vi.mocked(systemPreferences.getMediaAccessStatus).mockReturnValue('granted')
    expect(getPlatformPermissions().microphone).toBe('granted')
  })

  it('reports denied when the OS says denied', () => {
    setPlatform('win32')
    vi.mocked(systemPreferences.getMediaAccessStatus).mockReturnValue('denied')
    expect(getPlatformPermissions().microphone).toBe('denied')
  })

  it('reports unknown while the OS has not decided (not-determined)', () => {
    setPlatform('win32')
    vi.mocked(systemPreferences.getMediaAccessStatus).mockReturnValue('not-determined')
    expect(getPlatformPermissions().microphone).toBe('unknown')
  })
})

// MQA-002 (docs/qa/BUG-LEDGER.md): Windows screen-recording readiness was hardcoded 'unknown', so the
// setup checklist could never tell a Windows user whether screenshots would work — the first failed
// capture mid-meeting was the discovery mechanism. Status is now backed by a real capture probe.
describe('Windows screen-capture readiness is probe-backed, not hardcoded (MQA-002)', () => {
  it('stays unknown until an actual capture has been attempted — never optimistically granted', () => {
    setPlatform('win32')
    vi.mocked(systemPreferences.getMediaAccessStatus).mockReturnValue('granted')
    expect(getPlatformPermissions().screenRecording).toBe('unknown')
  })

  it('reports granted once a probe returns at least one source', async () => {
    setPlatform('win32')
    vi.mocked(systemPreferences.getMediaAccessStatus).mockReturnValue('granted')
    vi.mocked(desktopCapturer.getSources).mockResolvedValue([{ id: 'screen:0' }] as never)

    await expect(probeScreenCapture()).resolves.toBe(true)
    expect(getPlatformPermissions().screenRecording).toBe('granted')
  })

  it('reports denied when the probe comes back empty (capture blocked by policy)', async () => {
    setPlatform('win32')
    vi.mocked(systemPreferences.getMediaAccessStatus).mockReturnValue('granted')
    vi.mocked(desktopCapturer.getSources).mockResolvedValue([] as never)

    await expect(probeScreenCapture()).resolves.toBe(false)
    expect(getPlatformPermissions().screenRecording).toBe('denied')
  })

  it('treats a throwing probe as denied rather than propagating — readiness must never crash boot', async () => {
    setPlatform('win32')
    vi.mocked(systemPreferences.getMediaAccessStatus).mockReturnValue('granted')
    vi.mocked(desktopCapturer.getSources).mockRejectedValue(new Error('access denied'))

    await expect(probeScreenCapture()).resolves.toBe(false)
    expect(getPlatformPermissions().screenRecording).toBe('denied')
  })
})

describe('getPlatformPermissions — macOS screen recording (MQA-002)', () => {
  it('trusts TCC over probe evidence when TCC has committed', async () => {
    setPlatform('darwin')
    vi.mocked(desktopCapturer.getSources).mockResolvedValue([{ id: 'screen:0' }] as never)
    await probeScreenCapture() // probe says granted…
    vi.mocked(systemPreferences.getMediaAccessStatus).mockReturnValue('denied') // …but TCC says no

    expect(getPlatformPermissions().screenRecording).toBe('denied')
  })

  it('falls back to probe evidence only while TCC is non-committal (not-determined)', async () => {
    setPlatform('darwin')
    vi.mocked(desktopCapturer.getSources).mockResolvedValue([{ id: 'screen:0' }] as never)
    await probeScreenCapture()
    vi.mocked(systemPreferences.getMediaAccessStatus).mockReturnValue('not-determined')

    expect(getPlatformPermissions().screenRecording).toBe('granted')
  })

  it('is unknown on macOS when TCC is undecided and nothing has been probed', () => {
    setPlatform('darwin')
    vi.mocked(systemPreferences.getMediaAccessStatus).mockReturnValue('not-determined')
    expect(getPlatformPermissions().screenRecording).toBe('unknown')
  })
})

// MQA-110 (docs/qa/BUG-LEDGER.md): the boot probe is a point-in-time snapshot. A Windows user who revokes
// the screen-capture permission mid-session would otherwise leave the checklist reporting a stale
// 'granted' for the life of the process — the MQA-002 bug re-created for the revoke-after-grant case.
// Every real capture is itself a probe, so its outcome must fold back into the readiness cache.
describe('screen readiness re-validates from real capture outcomes (MQA-110)', () => {
  it('a failed capture downgrades a previously-granted status to denied on Windows', async () => {
    setPlatform('win32')
    vi.mocked(systemPreferences.getMediaAccessStatus).mockReturnValue('granted')
    vi.mocked(desktopCapturer.getSources).mockResolvedValue([{ id: 'screen:0' }] as never)
    await probeScreenCapture()
    expect(getPlatformPermissions().screenRecording).toBe('granted')

    noteScreenCaptureOutcome(false) // the OS just refused a real capture (permission revoked)
    expect(getPlatformPermissions().screenRecording).toBe('denied')
  })

  it('a successful capture upgrades a stale status back to granted', () => {
    setPlatform('win32')
    vi.mocked(systemPreferences.getMediaAccessStatus).mockReturnValue('granted')
    noteScreenCaptureOutcome(false)
    expect(getPlatformPermissions().screenRecording).toBe('denied')
    noteScreenCaptureOutcome(true)
    expect(getPlatformPermissions().screenRecording).toBe('granted')
  })

  it('is a no-op off Windows — macOS reads TCC live and must not be overridden by a capture outcome', () => {
    setPlatform('darwin')
    vi.mocked(systemPreferences.getMediaAccessStatus).mockReturnValue('granted')
    noteScreenCaptureOutcome(false) // must NOT flip macOS to denied
    expect(getPlatformPermissions().screenRecording).toBe('granted')
  })
})

describe('non-desktop platforms', () => {
  it('reports not-required rather than pretending a permission model exists', () => {
    setPlatform('linux')
    expect(getPlatformPermissions()).toEqual({ microphone: 'not-required', screenRecording: 'not-required' })
  })
})

// M2-0429: every permissions:get / requestUpfront answer carries the Screen Recording diagnosis, so the UI
// can tell "never asked" from "on in System Settings but held by another build".
describe('screen diagnosis provider', () => {
  afterEach(() => setScreenDiagnosisProvider(null))

  it('adds the registered diagnosis and identity to the snapshot, and leaves the raw statuses alone', () => {
    setPlatform('darwin')
    vi.mocked(systemPreferences.getMediaAccessStatus).mockReturnValue('denied')
    const screenDiagnosis = {
      state: 'not-effective' as const,
      reasons: ['identity-changed' as const],
      action: 'repair' as const,
      duplicates: [],
      grantedFor: { version: '1.9.6', cdhash: 'b'.repeat(40) },
      repairFailed: false
    }
    const identity = { version: '1.9.7', cdhash: 'a'.repeat(40), teamId: '', adhoc: true }
    setScreenDiagnosisProvider(() => ({ screenDiagnosis, identity }))
    expect(getPlatformPermissions()).toEqual({
      microphone: 'denied',
      screenRecording: 'denied',
      accessibility: 'unknown',
      screenDiagnosis,
      identity
    })
  })

  it('windowsScreenStatus reads the probe verdict without consulting the provider', () => {
    const provider = vi.fn(() => ({}))
    setScreenDiagnosisProvider(provider)
    expect(windowsScreenStatus()).toBe('unknown')
    setPlatform('win32')
    noteScreenCaptureOutcome(true)
    expect(windowsScreenStatus()).toBe('granted')
    expect(provider).not.toHaveBeenCalled()
  })
})

describe('C26 (HIG) — one setup row raises only its own OS prompt', () => {
  it('the microphone Continue asks only for the microphone, the screen Continue only for screen recording', () => {
    expect(permissionAskTargets('microphone')).toEqual({ microphone: true, screenRecording: false })
    expect(permissionAskTargets('screenRecording')).toEqual({ microphone: false, screenRecording: true })
  })

  it('a no-argument call asks for nothing (D1-12: one prompt per row, never both at once)', () => {
    expect(permissionAskTargets(undefined)).toEqual({ microphone: false, screenRecording: false })
    expect(permissionAskTargets()).toEqual({ microphone: false, screenRecording: false })
  })

  it('an unrecognised argument raises no prompt at all', () => {
    for (const raw of ['camera', 'accessibility', '', 0, null, {}, ['microphone']]) {
      expect(permissionAskTargets(raw)).toEqual({ microphone: false, screenRecording: false })
    }
  })
})

describe('D1-5 — a macOS-restricted permission reads as denied, not unknown', () => {
  it('maps restricted microphone and screen to denied on every status path', () => {
    setPlatform('darwin')
    vi.mocked(systemPreferences.getMediaAccessStatus).mockReturnValue('restricted')
    expect(getPlatformPermissions()).toMatchObject({ microphone: 'denied', screenRecording: 'denied' })
    expect(getNativeSpeechPermissions()).toEqual({ microphone: 'denied', screenRecording: 'denied' })
  })

  it('not-determined still reads as unknown (the row may ask), and restricted never reads as granted', () => {
    setPlatform('darwin')
    vi.mocked(systemPreferences.getMediaAccessStatus).mockReturnValue('not-determined')
    expect(getPlatformPermissions()).toMatchObject({ microphone: 'unknown', screenRecording: 'unknown' })
    vi.mocked(systemPreferences.getMediaAccessStatus).mockReturnValue('restricted')
    expect(getPlatformPermissions().microphone).not.toBe('granted')
  })

  it('Windows microphone shares the mapping', () => {
    setPlatform('win32')
    vi.mocked(systemPreferences.getMediaAccessStatus).mockReturnValue('restricted')
    expect(getPlatformPermissions().microphone).toBe('denied')
  })
})

describe('microphoneRestricted: a profile or parental control reads as managed, not as a missing OK', () => {
  it('flags a restricted microphone on macOS and Windows, and not a plain denial', () => {
    for (const p of ['darwin', 'win32'] as const) {
      setPlatform(p)
      vi.mocked(systemPreferences.getMediaAccessStatus).mockImplementation((k: string) =>
        k === 'microphone' ? 'restricted' : 'granted'
      )
      expect(getPlatformPermissions()).toMatchObject({ microphone: 'denied', microphoneRestricted: true })
      vi.mocked(systemPreferences.getMediaAccessStatus).mockImplementation(() => 'denied')
      expect(getPlatformPermissions().microphoneRestricted).toBeFalsy()
    }
  })
})

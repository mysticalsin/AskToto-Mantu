import { describe, expect, it, vi } from 'vitest'
import type { PlatformPermissions, ScreenDiagnosisState } from '@shared/screen-permission'
import {
  isListenRightsNotice,
  isMeetingAudioNote,
  LISTEN_RIGHTS_MSG,
  listenPreflight,
  RIGHTS_START_TTL_MS,
  rememberRights,
  runPendingStart,
  startUnlessRightsOff,
  type RightsEntry
} from './listen-preflight'
import { missingSideNote } from './listen-notes'
import { runListenToggle, type StartWatchdog } from './listen-toggle'

// The macOS rule is under test; a Windows runner would otherwise always start.
vi.mock('./keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./keys')>()),
  // These cases are the Mac grant. A Linux runner would otherwise skip it.
  isWindows: false,
  isLinux: false
}))

const perms = (state: ScreenDiagnosisState): PlatformPermissions => ({
  microphone: 'granted',
  screenRecording: state === 'granted' ? 'granted' : 'denied',
  screenDiagnosis: { state, reasons: [], action: 'none', duplicates: [], grantedFor: null, repairFailed: false }
})
const pre = (source: string, state: ScreenDiagnosisState, windows = false) =>
  listenPreflight({ source, windows, getPermissions: async () => perms(state) })

describe('Listen preflight (the capture-rights source of truth)', () => {
  it('rights denied or not turned on: an actionable state, never a microphone-only start', async () => {
    for (const state of ['not-asked', 'denied', 'needs-relaunch', 'not-effective', 'restricted'] as const) {
      expect(await pre('both', state)).toBe('fix')
      expect(await pre('system', state)).toBe('fix')
    }
  })
  it('granted: Listen starts with system audio, no banner', async () => {
    expect(await pre('both', 'granted')).toBe('start')
    expect(await pre('system', 'granted')).toBe('start')
  })
  it('a microphone-only source never needs the right; Windows loopback needs no grant', async () => {
    expect(await pre('mic', 'denied')).toBe('start')
    expect(await pre('both', 'denied', true)).toBe('start')
  })
  it('Linux has no Screen Recording grant, so Listen starts', async () => {
    expect(
      await listenPreflight({
        source: 'both',
        windows: false,
        linux: true,
        getPermissions: async () => perms('denied')
      })
    ).toBe('start')
  })
  it('an unreadable answer starts Listen (the real capture decides), as before', async () => {
    const result = await listenPreflight({
      source: 'both',
      windows: false,
      getPermissions: async () => {
        throw new Error('ipc')
      }
    })
    expect(result).toBe('start')
  })
  it('recognises its own message and the meeting-audio notes, not microphone ones', () => {
    expect(isListenRightsNotice(LISTEN_RIGHTS_MSG)).toBe(true)
    expect(isListenRightsNotice('Saving your meeting...')).toBe(false)
    expect(
      isMeetingAudioNote('System audio needs Screen Recording permission. Listening to microphone only; grant it')
    ).toBe(true)
    expect(isMeetingAudioNote("Couldn't start the microphone.")).toBe(false)
  })

  it('the short mic-only sentence keeps Turn on Meeting audio even though it names the microphone', () => {
    const note = 'Meeting audio is off. Listening to your microphone only.'
    expect(isMeetingAudioNote(note)).toBe(true)
    // Copilot shows Open Microphone settings only when this predicate is false and the mic regex hits.
    expect(/start the microphone|microphone|mic access/i.test(note)).toBe(true)
    expect(isMeetingAudioNote('Meeting audio is off.')).toBe(false)
    expect(isMeetingAudioNote(LISTEN_RIGHTS_MSG)).toBe(false)
    expect(isMeetingAudioNote(`${note} `)).toBe(false)
    expect(isMeetingAudioNote(note.toUpperCase())).toBe(false)
    expect(isMeetingAudioNote('')).toBe(false)
    expect(isMeetingAudioNote('  ')).toBe(false)
  })

  it('a missing microphone is not a meeting-audio note, even though the line mentions system audio', () => {
    expect(isMeetingAudioNote('Microphone unavailable. Listening to system audio only.')).toBe(false)
  })

  it('classifies the note missingSideNote returns, so Turn on Meeting audio matches the banner', () => {
    const macDenied = missingSideNote('both', true, false, true, false)
    const macOpen = missingSideNote('both', true, false, false, false)
    expect(macDenied).toBe('Meeting audio is off. Listening to your microphone only.')
    expect(macOpen).toBe(macDenied)
    expect(macDenied).not.toMatch(/System Settings|Screen Recording|default output device/)
    expect(isMeetingAudioNote(macDenied ?? '')).toBe(true)
    expect(missingSideNote('both', true, false, true, true)).toBeNull()
    expect(missingSideNote('both', true, false, false, true)).toBeNull()
    const mic = missingSideNote('both', false, true, false, true)
    expect(mic).toBe('Microphone unavailable. Listening to system audio only.')
    expect(isMeetingAudioNote(mic ?? '')).toBe(false)
  })
})

describe('the Listen toggle with a preflight', () => {
  const watchdog = (): StartWatchdog => ({ arm: vi.fn(), disarm: vi.fn(), dispose: vi.fn() })
  const run = async (result: 'start' | 'fix') => {
    const actions = {
      startListen: vi.fn(),
      endReview: vi.fn(),
      notify: vi.fn(),
      watchdog: watchdog(),
      preflight: async () => result
    }
    runListenToggle({ listening: false, stopInProgress: false }, actions)
    await Promise.resolve()
    await Promise.resolve()
    return actions
  }
  it('fix: says meeting audio is off, once, and does not start', async () => {
    const a = await run('fix')
    expect(a.notify).toHaveBeenCalledWith(LISTEN_RIGHTS_MSG)
    expect(a.startListen).not.toHaveBeenCalled()
  })
  it('start: starts exactly as before, no notice', async () => {
    const a = await run('start')
    expect(a.startListen).toHaveBeenCalledTimes(1)
    expect(a.notify).not.toHaveBeenCalled()
  })
  it('without a preflight the start is still synchronous', () => {
    const startListen = vi.fn()
    runListenToggle(
      { listening: false, stopInProgress: false },
      { startListen, endReview: vi.fn(), notify: vi.fn(), watchdog: watchdog() }
    )
    expect(startListen).toHaveBeenCalledTimes(1)
  })
})

describe('every Listen entry point goes through the rights preflight', () => {
  const run = async (state: ScreenDiagnosisState) => {
    const start = vi.fn()
    const notify = vi.fn()
    const w = globalThis as unknown as { window?: unknown }
    const prev = w.window
    w.window = { toto: { getPermissions: async () => perms(state) } }
    startUnlessRightsOff('both', notify, start)
    await new Promise((r) => setTimeout(r, 0))
    w.window = prev
    return { start, notify }
  }

  it('rights off: no start (so never mic-only), one rights message', async () => {
    const { start, notify } = await run('denied')
    expect(start).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith(LISTEN_RIGHTS_MSG)
  })

  it('rights on: the start runs, no message', async () => {
    const { start, notify } = await run('granted')
    expect(start).toHaveBeenCalledTimes(1)
    expect(notify).not.toHaveBeenCalled()
  })
})

describe('the refused entry point resumes when meeting audio turns Ready', () => {
  const handlers = () => ({ listen: vi.fn(), 'new-meeting': vi.fn(), resume: vi.fn() })
  const refused = (entry: RightsEntry) => {
    const ref = { current: null as RightsEntry | null }
    const shown = vi.fn()
    rememberRights(ref, entry, shown)(LISTEN_RIGHTS_MSG)
    return { ref, shown }
  }

  it('remembers who was refused, and shows the message either way', () => {
    const { ref, shown } = refused('resume')
    expect(ref.current).toBe('resume')
    expect(shown).toHaveBeenCalledWith(LISTEN_RIGHTS_MSG)
  })

  it('ignores any other message, so an unrelated notice never rewrites the memory', () => {
    const ref = { current: 'resume' as RightsEntry | null }
    const shown = vi.fn()
    rememberRights(ref, 'listen', shown)('Saving your meeting...')
    expect(ref.current).toBe('resume')
    expect(shown).toHaveBeenCalledWith('Saving your meeting...')
  })

  it('Ready runs the refused entry point once and nothing else', () => {
    for (const entry of ['listen', 'new-meeting', 'resume'] as const) {
      const { ref } = refused(entry)
      const h = handlers()
      runPendingStart(ref, h, false)
      expect(h[entry]).toHaveBeenCalledTimes(1)
      for (const other of (['listen', 'new-meeting', 'resume'] as const).filter((e) => e !== entry)) {
        expect(h[other]).not.toHaveBeenCalled()
      }
      expect(ref.current).toBeNull() // spent
      runPendingStart(ref, h, false)
      // no memory left: the plain Listen button, as before
      expect(h.listen).toHaveBeenCalledTimes(entry === 'listen' ? 2 : 1)
    }
  })

  it('never starts when Listen is already running, and still spends the memory', () => {
    const { ref } = refused('new-meeting')
    const h = handlers()
    runPendingStart(ref, h, true)
    expect(h['new-meeting']).not.toHaveBeenCalled()
    expect(h.listen).not.toHaveBeenCalled()
    expect(ref.current).toBeNull()
  })

  it('the second refusal replaces the first', () => {
    const ref = { current: null as RightsEntry | null }
    rememberRights(ref, 'resume', vi.fn())(LISTEN_RIGHTS_MSG)
    rememberRights(ref, 'new-meeting', vi.fn())(LISTEN_RIGHTS_MSG)
    const h = handlers()
    runPendingStart(ref, h, false)
    expect(h['new-meeting']).toHaveBeenCalledTimes(1)
    expect(h.resume).not.toHaveBeenCalled()
  })

  it('a remembered start expires after ten minutes: a late grant starts nothing', () => {
    const ref: { current: RightsEntry | null; at?: number } = { current: null }
    const t0 = 1_000_000
    rememberRights(ref, 'resume', vi.fn(), () => t0)(LISTEN_RIGHTS_MSG)
    const fresh = handlers()
    runPendingStart(ref, fresh, false, () => t0 + RIGHTS_START_TTL_MS - 1)
    expect(fresh.resume).toHaveBeenCalledTimes(1)
    rememberRights(ref, 'resume', vi.fn(), () => t0)(LISTEN_RIGHTS_MSG)
    const stale = handlers()
    runPendingStart(ref, stale, false, () => t0 + RIGHTS_START_TTL_MS + 1)
    expect(stale.resume).not.toHaveBeenCalled()
    expect(stale.listen).not.toHaveBeenCalled()
    expect(ref.current).toBeNull()
  })
})

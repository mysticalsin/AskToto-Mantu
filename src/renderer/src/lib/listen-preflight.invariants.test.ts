import { describe, expect, it } from 'vitest'
import { BaseSettingsSchema } from '@shared/ipc'
import { listenPreflight, type ListenPreflightResult } from './listen-preflight'

type Permissions = Awaited<ReturnType<Parameters<typeof listenPreflight>[0]['getPermissions']>>

const SCREEN_STATES = ['granted', 'denied', 'not-asked', 'needs-relaunch', 'not-effective', 'restricted'] as const
const SOURCES = ['mic', 'system', 'both', '']

function permissions(state: (typeof SCREEN_STATES)[number] | null): Permissions {
  const screenRecording = state === 'granted' ? 'granted' : 'denied'
  return {
    microphone: 'granted',
    screenRecording,
    screenDiagnosis: state
      ? { state, reasons: [], action: 'none', duplicates: [], grantedFor: null, repairFailed: false }
      : undefined
  } as Permissions
}

function expected(source: string, windows: boolean, state: (typeof SCREEN_STATES)[number]): ListenPreflightResult {
  if (windows || source === 'mic') return 'start'
  return state === 'granted' ? 'start' : 'fix'
}

describe('listen preflight invariants', () => {
  it('bug class macOS both: missing screen recording does not start, checked to bound 6', async () => {
    for (const source of SOURCES) {
      for (const windows of [false, true]) {
        for (const state of SCREEN_STATES) {
          const result = await listenPreflight({
            source,
            windows,
            getPermissions: async () => permissions(state)
          })
          const label = `${source || 'empty'} win=${windows} ${state}`
          expect(result, label).toBe(expected(source, windows, state))
        }
      }
    }
    const unreadable = await listenPreflight({
      source: 'both',
      windows: false,
      getPermissions: async () => {
        throw new Error('unread')
      }
    })
    expect(unreadable).toBe('start')
    const missing = await listenPreflight({
      source: 'both',
      windows: false,
      getPermissions: async () => permissions(null)
    })
    expect(missing).toBe('fix')
    const grantedFlag = await listenPreflight({
      source: 'both',
      windows: false,
      getPermissions: async () => ({ microphone: 'granted', screenRecording: 'granted' }) as Permissions
    })
    expect(grantedFlag).toBe('start')
    const source = BaseSettingsSchema.shape.audioSource.parse(undefined)
    expect(source).toBe('both')
    const defaultBoth = await listenPreflight({
      source,
      windows: false,
      getPermissions: async () => permissions('denied')
    })
    expect(defaultBoth).toBe('fix')
    const diagnosisWins = await listenPreflight({
      source: 'both',
      windows: false,
      getPermissions: async () =>
        ({
          microphone: 'granted',
          screenRecording: 'granted',
          screenDiagnosis: {
            state: 'denied',
            reasons: [],
            action: 'none',
            duplicates: [],
            grantedFor: null,
            repairFailed: false
          }
        }) as Permissions
    })
    expect(diagnosisWins).toBe('fix')
  })
})

/**
 * Skip Microsoft sign-in for now: the wall can be left without a browser round trip, the choice
 * reloads as `skipped`, and every account surface says "Sign in to enable" without calling Microsoft.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, SettingsSchema, type AuthStatus, type PublicSettings } from '@shared/ipc'
import { AgendaView } from './AgendaView'
import { SignInWall } from './SignInWall'
import { UpcomingSection } from './UpcomingSection'
import { M365ConnectSection } from '../features/settings/M365ConnectSection'
import { CalendarTab } from '../features/settings/CalendarTab'
import { watchPeekSources, type PeekBridges } from './peek/PeekContent'
import { mountComponent, textOf, type El } from '../test-helpers/hook-runtime'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const PRIVACY = 'Only your Mantu Microsoft account can sign in. Transcription runs on your device.'
const ENABLE = 'Sign in to enable'
const SKIP = 'Skip for now'
const SETTINGS_ENTRY = 'Sign in with Microsoft'

const SKIPPED_AUTH: AuthStatus = {
  configured: true,
  signedIn: false,
  enforced: true,
  domain: 'example.com',
  orgLock: false
}

function button(root: ReturnType<typeof mountComponent>, label: string): El {
  return root.one((el) => el.type === 'button' && textOf(el.props.children).includes(label), label)
}

describe('Microsoft auth persists as skipped', () => {
  it('keeps skipped across a settings reload', () => {
    const saved = SettingsSchema.parse({ ...DEFAULT_SETTINGS, microsoftAuth: 'skipped' } as never)
    const reloaded = SettingsSchema.parse(saved)
    expect((reloaded as { microsoftAuth?: string }).microsoftAuth).toBe('skipped')
  })
})

describe('Sign in wall Skip for now', () => {
  it('keeps the privacy line and a mandatory name', () => {
    const onSignIn = vi.fn(async () => ({ ok: false as const, error: 'blocked' }))
    const onSkip = vi.fn()
    const wall = mountComponent(SignInWall, { status: SKIPPED_AUTH, onSignIn, onSkip } as never)
    expect(wall.text()).toContain(PRIVACY)
    const name = wall.one((el) => el.type === 'input' && el.props['aria-label'] === 'Name', 'name field')
    expect(name.props.required).toBe(true)
    expect(button(wall, SKIP).props.disabled).toBe(true)
    expect(onSignIn).not.toHaveBeenCalled()
  })

  it('hides Skip when the organization lock is on', () => {
    const onSkip = vi.fn()
    const wall = mountComponent(SignInWall, {
      status: { ...SKIPPED_AUTH, orgLock: true },
      onSignIn: async () => ({ ok: false as const, error: 'blocked' }),
      onSkip
    } as never)
    expect(wall.text()).not.toContain(SKIP)
    wall.one((el) => el.type === 'button' && el.props['aria-label'] === 'Close onboarding', 'close').props.onClick()
    expect(onSkip).not.toHaveBeenCalled()
  })

  it('Skip for now does not call Microsoft and continues once a name is present', () => {
    const onSignIn = vi.fn(async () => ({ ok: false as const, error: 'blocked' }))
    const onSkip = vi.fn()
    const wall = mountComponent(SignInWall, { status: SKIPPED_AUTH, onSignIn, onSkip } as never)
    const name = wall.one((el) => el.type === 'input' && el.props['aria-label'] === 'Name', 'name field')
    name.props.onChange({ target: { value: 'Ada' } })
    return wall.settle().then(() => {
      button(wall, SKIP).props.onClick()
      expect(onSignIn).not.toHaveBeenCalled()
      expect(onSkip).toHaveBeenCalledWith('Ada')
    })
  })
})

describe('account features while skipped', () => {
  const calls: string[] = []

  beforeEach(() => {
    calls.length = 0
    const toto = {
      getSettings: vi.fn(async () => ({ ...DEFAULT_SETTINGS, microsoftAuth: 'skipped' as const })),
      authStatus: vi.fn(async () => SKIPPED_AUTH),
      calendarToday: vi.fn(async () => {
        calls.push('calendarToday')
        return { ok: false, error: 'Sign in with your Mantu account first.' }
      }),
      signIn: vi.fn(async () => {
        calls.push('signIn')
        return { ok: false, error: 'blocked' }
      }),
      signOut: vi.fn(async () => undefined),
      settingsOsState: vi.fn(async () => null),
      m365: {
        status: vi.fn(async () => {
          calls.push('m365.status')
          return { ok: true, view: { status: 'not_connected', grantedScopes: [] } }
        }),
        connect: vi.fn(async () => {
          calls.push('m365.connect')
          return { ok: true, view: { status: 'not_connected', grantedScopes: [] } }
        }),
        disconnect: vi.fn(async () => ({ ok: true, view: { status: 'not_connected', grantedScopes: [] } })),
        adminConsentUrl: vi.fn(async () => ({ ok: false, error: 'unavailable' }))
      },
      outlookWriteStatus: vi.fn(async () => {
        calls.push('outlookWriteStatus')
        return { signedIn: false, canDraft: false, canEvent: false }
      })
    }
    const listeners = new Map<string, Set<() => void>>()
    vi.stubGlobal('window', {
      toto,
      addEventListener: (type: string, fn: () => void) => {
        const set = listeners.get(type) ?? new Set()
        set.add(fn)
        listeners.set(type, set)
      },
      removeEventListener: (type: string, fn: () => void) => listeners.get(type)?.delete(fn)
    })
    vi.stubGlobal('document', {
      visibilityState: 'visible',
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('Agenda shows Sign in to enable and does not call calendar', async () => {
    const view = mountComponent(AgendaView, {})
    await view.settle()
    expect(view.text()).toContain(ENABLE)
    expect(calls).not.toContain('calendarToday')
  })

  it('Upcoming shows Sign in to enable and does not call calendar', async () => {
    const view = mountComponent(UpcomingSection, {})
    await view.settle()
    expect(view.text()).toContain(ENABLE)
    expect(calls).not.toContain('calendarToday')
  })

  it('Microsoft 365 shows Sign in to enable and does not call Graph', async () => {
    const view = mountComponent(M365ConnectSection, {})
    await view.settle()
    expect(view.text()).toContain(ENABLE)
    expect(calls).not.toContain('m365.status')
    expect(calls).not.toContain('m365.connect')
  })

  it('Settings offers Sign in with Microsoft and does not start sign-in on its own', async () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      microsoftAuth: 'skipped' as const,
      hasApiKey: false,
      providerReady: false,
      visionReady: false,
      hasKeys: {},
      hasEncryption: false,
      resolvedMeetingsFolder: '',
      managedKeys: [] as string[]
    }
    const tab = mountComponent(CalendarTab, {
      settings: settings as PublicSettings,
      patch: async () => settings as PublicSettings
    })
    await tab.settle()
    expect(tab.text()).toContain(SETTINGS_ENTRY)
    expect(calls).not.toContain('signIn')
    expect(calls).not.toContain('calendarToday')
  })

  it('the peek does not ask Microsoft for a calendar while skipped', () => {
    const calendarToday = vi.fn(async () => {
      calls.push('calendarToday')
      return { ok: true, events: [] }
    })
    const stop = watchPeekSources({ calendarToday, microsoftAuth: 'skipped' } as PeekBridges, () => undefined)
    expect(calendarToday).not.toHaveBeenCalled()
    stop()
  })
})

describe('main does not call Microsoft while skipped', () => {
  const read = (path: string): string => readFileSync(join(__dirname, path), 'utf8')

  it('Graph token acquisition returns before any silent Microsoft call', () => {
    const src = read('../../../main/auth.ts')
    const fn = src.slice(src.indexOf('export async function getGraphTokenOutcome'))
    const guard = fn.indexOf("microsoftAuth === 'skipped'")
    const network = fn.indexOf('acquireTokenSilent')
    expect(guard).toBeGreaterThan(-1)
    expect(network).toBeGreaterThan(-1)
    expect(guard).toBeLessThan(network)
  })

  it('calendar, Outlook, Teams backfill and Microsoft 365 stop before the network', () => {
    const main = read('../../../main/index.ts')
    const calendar = main.slice(main.indexOf('IPC.calendarToday'), main.indexOf('IPC.calendarToday') + 700)
    expect(calendar.indexOf("microsoftAuth === 'skipped'")).toBeGreaterThan(-1)
    expect(calendar.indexOf("microsoftAuth === 'skipped'")).toBeLessThan(calendar.indexOf('return calendarToday'))

    const outlook = main.slice(main.indexOf('IPC.outlookWriteStatus'), main.indexOf('IPC.outlookWriteStatus') + 500)
    expect(outlook.indexOf("microsoftAuth === 'skipped'")).toBeGreaterThan(-1)
    expect(outlook.indexOf("microsoftAuth === 'skipped'")).toBeLessThan(outlook.indexOf('return outlookWriteStatus()'))

    const teams = main.slice(main.indexOf('async function backfillSpeakerNames'))
    const teamsFn = teams.slice(0, teams.indexOf('\nasync function ') > 0 ? teams.indexOf('\nasync function ') : 1800)
    expect(teamsFn.indexOf("microsoftAuth === 'skipped'")).toBeGreaterThan(-1)
    expect(teamsFn.indexOf("microsoftAuth === 'skipped'")).toBeLessThan(
      teamsFn.indexOf('fetchTeamsTranscriptForMeeting')
    )

    const m365 = read('../../../main/features/m365/m365-account.ts')
    const status = m365.slice(m365.indexOf('async status()'))
    expect(status.indexOf("microsoftAuth === 'skipped'")).toBeGreaterThan(-1)
    expect(status.indexOf("microsoftAuth === 'skipped'")).toBeLessThan(status.indexOf('client.silent'))
  })

  it('Review shows Sign in to enable and does not ask Outlook while skipped', () => {
    const review = read('./Review.tsx')
    const call = review.indexOf('outlookWriteStatus()')
    const guard = review.lastIndexOf("microsoftAuth === 'skipped'", call)
    expect(review).toContain(ENABLE)
    expect(guard).toBeGreaterThan(-1)
    expect(guard).toBeLessThan(call)
  })

  it('the sign-in wall does not block onboarding after Skip for now', () => {
    const app = read('../App.tsx')
    expect(app).toContain('appSignInBlocked')
    expect(app).not.toContain('authNotReady ||')
  })
})

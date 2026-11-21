import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { SPEAKER_COPY } from '../../components/speaker/speaker-copy'
import { TextButton } from '../../components/ui'
import { ToggleRow } from '../../ui/Toggle'
import { mountComponent, type El } from '../../test-helpers/hook-runtime'
import { SpeakerVoicesList, SpeakerVoicesSection } from './SpeakerVoicesSection'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const PROFILES = [
  { name: 'Jane Doe', samples: 3 },
  { name: 'Alex Test', samples: 1 }
]
type Toto = Record<string, ReturnType<typeof vi.fn>>
let toto: Toto

beforeEach(() => {
  toto = {
    getSpeakerProfiles: vi.fn(async () => ({ ok: true, profiles: PROFILES })),
    deleteSpeakerProfile: vi.fn(async () => ({ ok: true, removed: 1 })),
    forgetAllSpeakerProfiles: vi.fn(async () => ({ ok: true, removed: 2 }))
  }
  vi.stubGlobal('window', { toto })
})
afterEach(() => vi.unstubAllGlobals())

const settings = (over: Partial<PublicSettings['speakerId']> = {}, managed: string[] = []): PublicSettings =>
  ({ speakerId: { enabled: true, saveVoiceprints: false, ...over }, managedKeys: managed }) as unknown as PublicSettings

const noop = (): void => undefined
const listProps = (over: Partial<Parameters<typeof SpeakerVoicesList>[0]> = {}) => ({
  voices: { kind: 'ready' as const, profiles: PROFILES },
  confirm: null,
  onAskDelete: vi.fn(),
  onAskForgetAll: vi.fn(),
  onCancel: vi.fn(),
  onDelete: vi.fn(),
  onForgetAll: vi.fn(),
  ...over
})
const button = (m: ReturnType<typeof mountComponent>, match: (e: El) => boolean, what: string): El => {
  const found = m.all().filter((e) => e.type === TextButton && match(e))
  expect(found, `expected exactly one ${what}`).toHaveLength(1)
  return found[0] as El
}

describe('the saved voices list', () => {
  it('renders one row per saved voice with its sample count and a Delete action', () => {
    const m = mountComponent(SpeakerVoicesList, listProps())
    expect(m.text()).toContain(SPEAKER_COPY.voicesTitle)
    expect(m.text()).toContain('Jane Doe')
    expect(m.text()).toContain('3 samples')
    expect(m.text()).toContain('Alex Test')
    expect(m.text()).toContain('1 sample')
    expect(m.text()).not.toContain('1 samples')
    expect(m.all().filter((e) => e.type === TextButton && e.props.children === 'Delete')).toHaveLength(2)
    expect(m.text()).toContain(SPEAKER_COPY.forgetAll)
  })

  it('shows the empty-state copy and no forget-all with no voices', () => {
    const m = mountComponent(SpeakerVoicesList, listProps({ voices: { kind: 'ready', profiles: [] } }))
    expect(m.text()).toContain(SPEAKER_COPY.emptyVoices)
    expect(m.text()).not.toContain(SPEAKER_COPY.forgetAll)
  })

  it('says so while loading and when the list is unavailable', () => {
    expect(mountComponent(SpeakerVoicesList, listProps({ voices: { kind: 'loading' } })).text()).toContain(
      SPEAKER_COPY.voicesLoading
    )
    expect(mountComponent(SpeakerVoicesList, listProps({ voices: { kind: 'unavailable' } })).text()).toContain(
      SPEAKER_COPY.voicesUnavailable
    )
  })

  it('Delete only asks; the delete runs from the confirm step', () => {
    const p = listProps()
    const asking = mountComponent(SpeakerVoicesList, p)
    button(asking, (e) => e.props.ariaLabel === 'Delete Jane Doe', 'Delete Jane Doe').props.onClick()
    expect(p.onAskDelete).toHaveBeenCalledWith('Jane Doe')
    expect(p.onDelete).not.toHaveBeenCalled()

    const confirming = mountComponent(SpeakerVoicesList, { ...p, confirm: { kind: 'one', name: 'Jane Doe' } })
    expect(confirming.text()).toContain(SPEAKER_COPY.deleteConfirm)
    button(confirming, (e) => e.props.children === SPEAKER_COPY.deleteConfirmYes, 'confirm').props.onClick()
    expect(p.onDelete).toHaveBeenCalledWith('Jane Doe')
    button(confirming, (e) => e.props.children === SPEAKER_COPY.cancel, 'cancel').props.onClick()
    expect(p.onCancel).toHaveBeenCalledOnce()
  })

  it('Forget all voices asks first, then deletes from the confirm step', () => {
    const p = listProps()
    const asking = mountComponent(SpeakerVoicesList, p)
    button(asking, (e) => e.props.children === SPEAKER_COPY.forgetAll, 'forget all').props.onClick()
    expect(p.onAskForgetAll).toHaveBeenCalledOnce()
    expect(p.onForgetAll).not.toHaveBeenCalled()

    const confirming = mountComponent(SpeakerVoicesList, { ...p, confirm: { kind: 'all' } })
    expect(confirming.text()).toContain(SPEAKER_COPY.forgetAllConfirm)
    button(confirming, (e) => e.props.children === SPEAKER_COPY.forgetAllConfirmYes, 'confirm all').props.onClick()
    expect(p.onForgetAll).toHaveBeenCalledOnce()
  })
})

describe('the Speakers settings section', () => {
  const list = (m: ReturnType<typeof mountComponent>): El => {
    const found = m.byType(SpeakerVoicesList)
    expect(found, 'expected the saved voices list').toHaveLength(1)
    return found[0] as El
  }

  it('loads the saved voices when it opens', async () => {
    const m = mountComponent(SpeakerVoicesSection, { settings: settings(), patch: noop })
    await m.settle()
    expect(toto.getSpeakerProfiles).toHaveBeenCalledOnce()
    expect(list(m).props.voices).toEqual({ kind: 'ready', profiles: PROFILES })
  })

  it('shows unavailable when the list cannot be read', async () => {
    toto.getSpeakerProfiles.mockResolvedValueOnce({ ok: false, reason: 'unavailable' })
    const m = mountComponent(SpeakerVoicesSection, { settings: settings(), patch: noop })
    await m.settle()
    expect(list(m).props.voices).toEqual({ kind: 'unavailable' })
    toto.getSpeakerProfiles.mockRejectedValueOnce(new Error('gone'))
    const again = mountComponent(SpeakerVoicesSection, { settings: settings(), patch: noop })
    await again.settle()
    expect(list(again).props.voices).toEqual({ kind: 'unavailable' })
  })

  it('deletes one voice by name only after the confirm step, then reloads the list', async () => {
    const m = mountComponent(SpeakerVoicesSection, { settings: settings(), patch: noop })
    await m.settle()
    list(m).props.onAskDelete('Jane Doe')
    await m.settle()
    expect(list(m).props.confirm).toEqual({ kind: 'one', name: 'Jane Doe' })
    expect(toto.deleteSpeakerProfile).not.toHaveBeenCalled()
    toto.getSpeakerProfiles.mockResolvedValueOnce({ ok: true, profiles: [PROFILES[1]] })
    list(m).props.onDelete('Jane Doe')
    await m.settle()
    expect(toto.deleteSpeakerProfile).toHaveBeenCalledWith('Jane Doe')
    expect(list(m).props.confirm).toBeNull()
    expect(list(m).props.voices).toEqual({ kind: 'ready', profiles: [PROFILES[1]] })
  })

  it('forgets every voice and shows the empty state afterwards', async () => {
    const m = mountComponent(SpeakerVoicesSection, { settings: settings(), patch: noop })
    await m.settle()
    list(m).props.onAskForgetAll()
    await m.settle()
    expect(list(m).props.confirm).toEqual({ kind: 'all' })
    toto.getSpeakerProfiles.mockResolvedValueOnce({ ok: true, profiles: [] })
    list(m).props.onForgetAll()
    await m.settle()
    expect(toto.forgetAllSpeakerProfiles).toHaveBeenCalledOnce()
    expect(list(m).props.voices).toEqual({ kind: 'ready', profiles: [] })
  })

  it('still reloads the list when a delete throws', async () => {
    toto.deleteSpeakerProfile.mockRejectedValueOnce(new Error('bridge gone'))
    const m = mountComponent(SpeakerVoicesSection, { settings: settings(), patch: noop })
    await m.settle()
    list(m).props.onDelete('Jane Doe')
    await m.settle()
    expect(toto.getSpeakerProfiles).toHaveBeenCalledTimes(2)
  })

  it('both toggles still write the same settings keys as before', async () => {
    const patch = vi.fn()
    const m = mountComponent(SpeakerVoicesSection, { settings: settings({ enabled: true }), patch })
    const [identification, saving] = m.byType(ToggleRow)
    expect(identification.props.label).toBe('Speaker identification (beta)')
    expect(saving.props.label).toBe('Save voiceprints')
    identification.props.onChange(false)
    expect(patch).toHaveBeenLastCalledWith({ speakerId: { enabled: false, saveVoiceprints: false } })
    saving.props.onChange(true)
    expect(patch).toHaveBeenLastCalledWith({ speakerId: { enabled: true, saveVoiceprints: true } })
  })

  it('the save switch says in plain words that it also saves other people and the user, and where the data stays', () => {
    const m = mountComponent(SpeakerVoicesSection, { settings: settings({ enabled: true }), patch: noop })
    const desc = String(m.byType(ToggleRow)[1].props.desc)
    expect(desc).toContain('other people')
    expect(desc).toContain('your own voice')
    expect(desc).toContain('this device')
  })

  it('hides the save switch while identification is off, and disables both when the organisation manages them', () => {
    const off = mountComponent(SpeakerVoicesSection, { settings: settings({ enabled: false }), patch: noop })
    expect(off.byType(ToggleRow)).toHaveLength(1)
    const managed = mountComponent(SpeakerVoicesSection, { settings: settings({}, ['speakerId']), patch: noop })
    expect(managed.byType(ToggleRow).every((row) => row.props.disabled === true)).toBe(true)
  })
})

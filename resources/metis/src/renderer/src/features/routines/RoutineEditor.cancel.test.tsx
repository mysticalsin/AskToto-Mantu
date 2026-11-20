/**
 * RoutineEditor flows that outlive the user's choice: Back while the routine is being created, the owner leaving
 * mid-request, and an IPC that rejects instead of answering.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ROUTINE_AVAILABILITY_COPY, type CompileResult, type RoutineView } from '@shared/routines'
import { deferred, mountComponent, type El, type Mounted } from '../../test-helpers/hook-runtime'
import { ConsentCard, RoutineEditor } from './RoutineEditor'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

type Compiled = Extract<CompileResult, { ok: true }>
const FAR_FUTURE = Date.now() + 3_600_000

function compiled(): Compiled {
  return {
    ok: true,
    proposalId: 'p_fixture',
    previewHash: 'h_fixture',
    expiresAt: FAR_FUTURE,
    preview: {
      assistantId: 'a_0123456789abcdef01234567',
      purpose: 'reminder',
      title: 'Morning brief',
      consentKind: 'recurring',
      schedule: { kind: 'recurring', cadence: 'weekdays', time: '09:00', timeZone: 'America/Sao_Paulo' },
      tools: [],
      copy: 'Every weekday 09:00',
      nextRuns: [FAR_FUTURE + 1]
    }
  }
}

const routine = { routineId: 'r_0123456789abcdef01234567', availability: { copy: ROUTINE_AVAILABILITY_COPY } }
const created = { ok: true, routine: routine as unknown as RoutineView, created: true } as const

function makeApi() {
  return { compile: vi.fn(), consent: vi.fn() }
}
type Api = ReturnType<typeof makeApi>

beforeEach(() => {
  vi.stubGlobal('window', {
    toto: {
      assistants: {
        list: vi.fn(async () => ({
          ok: true,
          assistants: [{ assistantId: 'a_0123456789abcdef01234567', name: 'Ops', archived: false }]
        }))
      }
    }
  })
})
afterEach(() => vi.unstubAllGlobals())

const field = (m: Mounted<never>, suffix: string): El =>
  m.one((e) => e.type === 'input' && String(e.props.id).endsWith(suffix), `input ${suffix}`)
const buttonText = (m: Mounted<never>, type: 'submit' | 'button', label: RegExp): El | undefined =>
  m.all().find((e) => e.type === 'button' && e.props.type === type && label.test(String(e.props.children)))

async function openEditor(api: Api, extra: { onCreated?: () => void } = {}) {
  const onCreated = extra.onCreated ?? vi.fn()
  const onClose = vi.fn()
  const m = mountComponent(RoutineEditor as never, { api, onCreated, onClose } as never) as Mounted<never>
  await m.settle()
  field(m, '-title').props.onChange({ target: { value: 'Morning brief' } })
  field(m, '-when').props.onChange({ target: { value: 'every weekday at 9am' } })
  await m.settle()
  return { m, onCreated, onClose }
}
const submitPreview = async (m: Mounted<never>): Promise<void> => {
  m.one((e) => e.type === 'form', 'form').props.onSubmit({ preventDefault: () => {} })
  await m.settle()
}
const consentCard = (m: Mounted<never>): El | undefined => m.byType(ConsentCard)[0]

describe('RoutineEditor Back while the routine is being created', () => {
  it('disables Back on the consent card while busy', () => {
    const card = mountComponent(
      ConsentCard as never,
      {
        compiled: compiled(),
        now: Date.now(),
        busy: true,
        onCreate: vi.fn(),
        onBack: vi.fn()
      } as never
    ) as Mounted<never>
    const back = buttonText(card, 'button', /Back/)
    expect(back).toBeDefined()
    expect(back?.props.disabled).toBe(true)
  })

  it('keeps the consent card on screen when Back is pressed mid-request, and does not rebuild the form', async () => {
    const api = makeApi()
    api.compile.mockResolvedValue(compiled())
    const consent = deferred<typeof created>()
    api.consent.mockReturnValue(consent.promise)
    const { m, onCreated } = await openEditor(api)
    await submitPreview(m)
    expect(consentCard(m)).toBeDefined()

    consentCard(m)!.props.onCreate()
    await m.settle()
    expect(consentCard(m)?.props.busy).toBe(true)
    consentCard(m)!.props.onBack()
    await m.settle()

    // The create request is already in flight in main; going back to the form would hide it from the owner.
    expect(consentCard(m)).toBeDefined()
    consent.resolve(created)
    await m.settle()
    expect(onCreated).toHaveBeenCalledTimes(1)
  })
})

describe('RoutineEditor when the owner has left', () => {
  it('does not report a creation that lands after the editor was unmounted', async () => {
    const api = makeApi()
    api.compile.mockResolvedValue(compiled())
    const consent = deferred<typeof created>()
    api.consent.mockReturnValue(consent.promise)
    const { m, onCreated } = await openEditor(api)
    await submitPreview(m)
    consentCard(m)!.props.onCreate()
    await m.settle()

    m.unmount()
    consent.resolve(created)
    await m.settle()

    expect(onCreated).not.toHaveBeenCalled()
  })
})

describe('RoutineEditor when the IPC rejects', () => {
  it('leaves the preview step with an error instead of staying on Previewing', async () => {
    const api = makeApi()
    api.compile.mockRejectedValue(new Error('ipc closed'))
    const { m } = await openEditor(api)
    await submitPreview(m)

    const preview = buttonText(m, 'submit', /Preview/)
    expect(preview?.props.children).toBe('Preview')
    expect(preview?.props.disabled).toBe(false)
    expect(m.text()).toContain('Routines are not available right now')
  })

  it('returns from Creating to the consent card with an error', async () => {
    const api = makeApi()
    api.compile.mockResolvedValue(compiled())
    api.consent.mockRejectedValue(new Error('ipc closed'))
    const { m, onCreated } = await openEditor(api)
    await submitPreview(m)
    consentCard(m)!.props.onCreate()
    await m.settle()

    expect(onCreated).not.toHaveBeenCalled()
    expect(consentCard(m)?.props.busy).toBe(false)
    expect(m.text()).toContain('Routines are not available right now')
  })
})

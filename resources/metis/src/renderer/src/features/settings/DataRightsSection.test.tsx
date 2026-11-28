/**
 * Erase in Settings. The suite runs in node with no DOM, so the section is driven through the hook runtime:
 * press the Erase button, then read the confirm sheet the section asked for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConfirmActionInput } from '../../lib/navigation-guard'
import { mountComponent, provideContext, resetContexts, textOf, type El } from '../../test-helpers/hook-runtime'
import { ConfirmContext } from '../../ui/confirm-context'
import { DataRightsSection } from './DataRightsSection'
import { refusalText, signedOutEraseAudit, signedOutEraseConfirmation } from './data-rights-copy'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const asked: ConfirmActionInput[] = []
let decide = true

const toto = {
  dataRights: {
    preview: vi.fn(async () => ({ ok: false as const, reason: 'signed-out' as const })),
    confirm: vi.fn(async () => ({ ok: false as const, reason: 'signed-out' as const })),
    exportData: vi.fn(async () => ({ ok: false as const, reason: 'signed-out' as const })),
    lastReceipt: vi.fn(async () => ({ ok: true as const, receipt: null }))
  },
  signIn: vi.fn(async () => ({ ok: true as const }))
}

beforeEach(() => {
  asked.length = 0
  decide = false
  toto.dataRights.preview.mockReset()
  toto.dataRights.preview.mockResolvedValue({ ok: false, reason: 'signed-out' })
  toto.dataRights.confirm.mockClear()
  toto.signIn.mockClear()
  provideContext(ConfirmContext, async (input: ConfirmActionInput) => {
    asked.push(input)
    return decide
  })
  vi.stubGlobal('window', { toto })
})

afterEach(() => {
  resetContexts()
  vi.unstubAllGlobals()
})

function pressErase(props: { savedMeetings?: number | null } = {}): ReturnType<typeof mountComponent> {
  const mounted = mountComponent(DataRightsSection, props)
  const button = mounted.one((element: El) => {
    const label = textOf(element)
    return element.type === 'button' && label.includes('Erase') && !label.includes('Erasing')
  }, 'Erase button')
  button.props.onClick()
  return mounted
}

function pressExport(): ReturnType<typeof mountComponent> {
  const mounted = mountComponent(DataRightsSection, {})
  const button = mounted.one((element: El) => element.type === 'button' && textOf(element).includes('Export'), 'Export')
  button.props.onClick()
  return mounted
}

describe('DataRightsSection export while signed out', () => {
  it('says sign in first and does not show the erase result', async () => {
    const mounted = pressExport()
    await mounted.settle()
    expect(asked).toEqual([])
    expect(mounted.text()).toContain('Sign in with Microsoft in Settings → Meetings first.')
    expect(mounted.text()).not.toContain('Nothing was erased.')
    expect(toto.dataRights.confirm).not.toHaveBeenCalled()
  })
})

describe('DataRightsSection erase while signed out', () => {
  it('an empty meeting list is not named on the signed-out sheet', async () => {
    const mounted = pressErase({ savedMeetings: 0 })
    await mounted.settle()
    expect(asked).toEqual([signedOutEraseConfirmation(0)])
    expect(asked[0]?.message).not.toContain('Meetings, notes')
    expect(mounted.text()).toContain(signedOutEraseAudit(0).summary)
    expect(mounted.text()).toContain('There is no saved meeting.')
    expect(toto.dataRights.confirm).not.toHaveBeenCalled()
  })

  it('asks with a non-destructive sheet, then reports the cancelled attempt in the past tense', async () => {
    const mounted = pressErase()
    await mounted.settle()
    const sheet = signedOutEraseConfirmation()
    expect(asked).toEqual([sheet])
    expect(sheet.destructive).toBeUndefined()
    expect(sheet.message).toContain('will be erased')
    expect(toto.dataRights.confirm).not.toHaveBeenCalled()
    expect(toto.signIn).not.toHaveBeenCalled()
    expect(mounted.text()).toContain(signedOutEraseAudit().summary)
    expect(mounted.text()).toContain('Nothing was erased.')
    expect(mounted.text()).not.toContain('will be erased')
  })

  it('Sign in on that sheet starts sign-in and does not leave the cancelled result', async () => {
    decide = true
    const mounted = pressErase()
    await mounted.settle()
    expect(toto.signIn).toHaveBeenCalledTimes(1)
    expect(toto.dataRights.confirm).not.toHaveBeenCalled()
    expect(mounted.text()).toContain('Signed in. Select Erase again.')
    expect(mounted.text()).not.toContain('Nothing was erased.')
    expect(mounted.text()).not.toContain('will be erased')
  })

  it('says what is missing when sign-in cannot start', async () => {
    decide = true
    toto.signIn.mockResolvedValue({ ok: true, configured: false })
    const mounted = pressErase()
    await mounted.settle()
    expect(toto.dataRights.confirm).not.toHaveBeenCalled()
    expect(mounted.text()).toContain('Add your organization\u2019s IDs in Settings → Meetings first.')
    expect(mounted.text()).not.toContain('Nothing was erased.')
  })

  it('shows the sign-in error instead of going quiet', async () => {
    decide = true
    toto.signIn.mockResolvedValue({ ok: false, error: 'A sign-in is already in progress.' })
    const mounted = pressErase()
    await mounted.settle()
    expect(mounted.text()).toContain('A sign-in is already in progress.')
    expect(toto.dataRights.confirm).not.toHaveBeenCalled()
  })

  it('any other refusal stays a plain message and does not open the sheet', async () => {
    toto.dataRights.preview.mockResolvedValue({ ok: false, reason: 'busy' })
    const mounted = pressErase()
    await mounted.settle()
    expect(asked).toEqual([])
    expect(mounted.text()).toContain(refusalText('busy'))
    expect(toto.dataRights.confirm).not.toHaveBeenCalled()
  })

  it('a signed-in erase asks with the destructive sheet before anything is erased', async () => {
    toto.dataRights.preview.mockResolvedValue({
      ok: true,
      proposalId: 'a'.repeat(32),
      previewHash: 'b'.repeat(64),
      expiresAt: 1,
      items: [{ store: 'meetings', label: 'Meetings', policy: 'delete', count: 2 }]
    })
    const mounted = pressErase()
    await mounted.settle()
    expect(asked).toHaveLength(1)
    expect(asked[0]?.destructive).toBe(true)
    expect(asked[0]?.title).toBe('Erase all my Métis data?')
    expect(toto.dataRights.confirm).not.toHaveBeenCalled()
    expect(mounted.text()).toContain('Cancelled. Nothing was erased.')
  })
})

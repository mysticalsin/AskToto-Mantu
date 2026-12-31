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
  toto.dataRights.exportData.mockReset()
  toto.dataRights.exportData.mockResolvedValue({ ok: false, reason: 'signed-out' })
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

function pressErase(): ReturnType<typeof mountComponent> {
  const mounted = mountComponent(DataRightsSection, {})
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
    expect(mounted.text()).toContain('Sign in first.')
    expect(mounted.text()).not.toContain('Nothing was erased.')
    expect(toto.dataRights.confirm).not.toHaveBeenCalled()
  })
})

describe('DataRightsSection export with something left out', () => {
  it('does not claim that what was left out is only not downloaded', async () => {
    toto.dataRights.exportData.mockResolvedValue({ ok: true, records: 2, skipped: 1 } as never)
    const mounted = pressExport()
    await mounted.settle()
    expect(mounted.text()).toContain('Exported 2 items. 1 could not be included. manifest.json in the export says why.')
  })
})

describe('DataRightsSection export when the dialog chain fails', () => {
  it('shows a clear error and leaves Export, never an endless Exporting label', async () => {
    toto.dataRights.exportData.mockRejectedValue(new Error('save dialog did not open'))
    const mounted = pressExport()
    await mounted.settle()
    const status = mounted.one((element: El) => element.props.role === 'status', 'status')
    expect(textOf(status)).toContain(refusalText('unavailable'))
    expect(mounted.text()).not.toContain('Exporting')
    const button = mounted.one((element: El) => {
      const label = textOf(element)
      return element.type === 'button' && label.includes('Export') && !label.includes('Erase')
    }, 'Export button')
    expect(button.props.disabled).toBe(false)
  })
})

describe('DataRightsSection erase when the preview throws', () => {
  it('shows a clear error and leaves Erase, never an endless Erasing label', async () => {
    toto.dataRights.preview.mockRejectedValue(new Error('preview failed'))
    const mounted = pressErase()
    await mounted.settle()
    const status = mounted.one((element: El) => element.props.role === 'status', 'status')
    expect(textOf(status)).toContain(refusalText('unavailable'))
    expect(mounted.text()).not.toContain('Erasing')
  })
})

describe('DataRightsSection export does not start twice', () => {
  it('a second click in the same turn does not open a second export', async () => {
    let resolveExport: (value: { ok: true; cancelled: true; records: 0; skipped: 0 }) => void = () => undefined
    toto.dataRights.exportData.mockReturnValue(
      new Promise((resolve) => {
        resolveExport = resolve
      })
    )
    const mounted = pressExport()
    const button = mounted.one((element: El) => {
      const label = textOf(element)
      return element.type === 'button' && label.includes('Export') && !label.includes('Erase')
    }, 'Export button')
    button.props.onClick()
    expect(toto.dataRights.exportData).toHaveBeenCalledTimes(1)
    resolveExport({ ok: true, cancelled: true, records: 0, skipped: 0 })
    await mounted.settle()
    expect(mounted.text()).toContain('Cancelled. Nothing was exported.')
    expect(mounted.text()).not.toContain('Exporting')
  })
})

describe('DataRightsSection erase while signed out with no organisation', () => {
  it('names no organisation, on the sheet or after it', async () => {
    toto.dataRights.preview.mockResolvedValue({ ok: false, reason: 'signed-out', organisation: false } as never)
    const mounted = pressErase()
    await mounted.settle()
    expect(asked[0]?.message).toContain('stay until you sign in')
    expect(`${asked[0]?.message} ${mounted.text()}`).not.toContain('organisation')
  })
})

describe('DataRightsSection erase while signed out', () => {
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
    expect(mounted.text()).not.toContain('Nothing was erased.')
    expect(mounted.text()).not.toContain('will be erased')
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

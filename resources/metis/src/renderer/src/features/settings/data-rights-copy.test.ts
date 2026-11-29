import { describe, expect, it } from 'vitest'
import { DATA_STORES } from '@shared/data-store-inventory'
import type { ErasureReceipt, PreviewResult } from '@shared/data-rights'
import {
  erasureConfirmation,
  exceptionText,
  receiptSummary,
  refusalText,
  signedOutEraseAudit,
  signedOutEraseConfirmation
} from './data-rights-copy'

const preview = (meetings?: number): Extract<PreviewResult, { ok: true }> => ({
  ok: true,
  proposalId: 'a'.repeat(32),
  previewHash: 'b'.repeat(64),
  expiresAt: 1,
  items: DATA_STORES.map((entry) => ({
    store: entry.id,
    label: entry.label,
    policy: entry.erase,
    ...(entry.id === 'meetings' && meetings !== undefined ? { count: meetings } : {})
  }))
})

describe('data rights copy (G82)', () => {
  it('the erase confirm card is destructive, counts meetings and warns about copies it cannot remove', () => {
    const card = erasureConfirmation(preview(3))
    expect(card.destructive).toBe(true)
    expect(card.message).toContain('3 saved meetings')
    expect(card.message).toContain('cloud or on other devices')
    expect(erasureConfirmation(preview(1)).message).toContain('1 saved meeting,')
    expect(erasureConfirmation(preview()).message).toContain('every saved meeting')
    const empty = erasureConfirmation(preview(0))
    expect(empty.message).toContain('There is no saved meeting.')
    expect(empty.message).not.toContain('0 saved meeting')
    expect(empty.message).not.toContain('every saved meeting')
  })

  it('every exception code an inventory row can carry has plain text', () => {
    for (const entry of DATA_STORES.filter((e) => e.reason)) {
      expect(exceptionText(entry.reason as string), entry.id).not.toBe('Not removed.')
    }
  })

  it('a cloud copy is not described as an OneDrive recycle bin', () => {
    const text = exceptionText('cloud-sync-recycle-bin')
    expect(text).toBe(
      'Copies kept by a cloud folder or your other devices are outside Métis. Delete those copies where they are kept.'
    )
    expect(text).not.toContain('OneDrive')
  })

  it('the owner-changed code has plain text', () => {
    expect(exceptionText('owner-changed')).not.toBe('Not removed.')
  })

  it('a receipt summary de-duplicates notes and says how many failed', () => {
    const receipt: ErasureReceipt = {
      receiptId: 'c'.repeat(32),
      startedAt: 1,
      finishedAt: 2,
      stores: [
        { store: 'meetings', outcome: 'erased', count: 2 },
        { store: 'assistants', outcome: 'failed' }
      ],
      exceptions: [
        { store: 'assistants', code: 'erase-failed' },
        { store: 'brain', code: 'erase-failed' }
      ],
      failed: 1
    }
    const summary = receiptSummary(receipt)
    expect(summary.headline).toBe('Erased 1 place; 1 could not be erased.')
    expect(summary.notes).toEqual(['Métis could not erase this part.'])
  })

  it('refusals are plain and carry no detail', () => {
    expect(refusalText('meeting-recording')).toContain('Stop the meeting')
    expect(refusalText('anything-else')).toBe("Couldn't do that. Try again.")
  })

  it('the signed-out sheet asks in the present, and the result after a cancelled attempt is past tense', () => {
    const sheet = signedOutEraseConfirmation()
    const result = signedOutEraseAudit().summary
    expect(sheet).toEqual({
      title: 'Sign in to erase?',
      message:
        "Nothing will be erased while you're signed out. Meetings, notes, memory, assistants and caches on this device stay until you sign in. Records your organisation keeps are handled by your organisation, not by this erase.",
      confirmLabel: 'Sign in'
    })
    expect(sheet.destructive).toBeUndefined()
    expect(sheet.message).not.toMatch(/was erased|were not removed/)
    expect(sheet.message).not.toContain('keeps, stay until you sign in')
    expect(result).toBe(
      'Nothing was erased. Meetings, notes, memory, assistants and caches on this device stayed. Records your organisation keeps are handled by your organisation, not by this erase.'
    )
    expect(result).not.toContain('keeps, stayed')
    expect(result).not.toBe(sheet.message)
    const emptySheet = signedOutEraseConfirmation(0)
    const emptyResult = signedOutEraseAudit(0).summary
    expect(emptySheet.message).toContain('There is no saved meeting.')
    expect(emptySheet.message).not.toContain('Meetings, notes')
    expect(emptyResult).toContain('There is no saved meeting.')
    expect(emptyResult).not.toContain('Meetings, notes')
    expect(emptyResult).not.toBe(emptySheet.message)
    expect(refusalText('signed-out')).toBe('Sign in with Microsoft in Settings → Meetings first.')
    expect(refusalText('signed-out')).not.toContain('Nothing was erased')
    expect(sheet.message + result).not.toContain('\u2014')
    expect(sheet.message + result).not.toContain('\u2013')
  })

  it('organisation records are external, and the signed-out copy does not promise this erase handles them', () => {
    const org = DATA_STORES.find((entry) => entry.id === 'operator-records')
    expect(org).toMatchObject({ erase: 'external', reason: 'operator-endpoint-missing' })
    const audit = signedOutEraseAudit()
    const line = audit.lines.find((item) => item.what === 'Records your organisation keeps')
    expect(line).toMatchObject({
      outcome: 'external',
      why: 'Your organisation handles these. This erase does not.'
    })
    expect(line?.why).not.toMatch(/sign in/i)
    const text = `${signedOutEraseConfirmation().message} ${audit.summary}`
    expect(text).toContain('handled by your organisation, not by this erase')
    expect(exceptionText(org?.reason ?? '')).toContain('organisation')
  })
})

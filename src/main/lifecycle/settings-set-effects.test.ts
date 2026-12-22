import { dialog } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { confirmEncryptWithPublishedWikiConsent, confirmPublishBrainPagesConsent } from './settings-set-effects'

vi.mock('electron', () => ({ dialog: { showMessageBox: vi.fn() } }))

/** The detail text the person is shown before answering. */
async function shownBy(confirm: typeof confirmPublishBrainPagesConsent): Promise<string> {
  const box = vi.spyOn(dialog, 'showMessageBox').mockResolvedValue({ response: 1, checkboxChecked: false })
  await confirm(null)
  const options = box.mock.calls[0]?.[0] as unknown as { detail: string }
  return options.detail
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('publish consent names everything that is published', () => {
  it.each([
    ['publish', confirmPublishBrainPagesConsent],
    ['encrypt', confirmEncryptWithPublishedWikiConsent]
  ] as const)('both plain-text folders and email addresses (%s)', async (_name, confirm) => {
    const detail = await shownBy(confirm)
    expect(detail).toContain('wiki/')
    expect(detail).toContain('Second-Brain')
    expect(detail).toContain('email addresses')
    expect(detail).toContain('confidential')
    expect(detail).not.toContain('\u2014')
  })
})

import { describe, expect, it } from 'vitest'
import { UPDATE_DEFERRED_COPY } from '@shared/update-lifecycle'
import { updateInstallOutcomeMessage } from './update-install-outcome'

describe('updateInstallOutcomeMessage', () => {
  it('says nothing when the relaunch has begun', () => {
    expect(updateInstallOutcomeMessage({ installed: true })).toBeNull()
  })

  it('names the wait when a meeting or task defers the install', () => {
    expect(updateInstallOutcomeMessage({ installed: false, deferred: ['meeting'] as never })).toBe(UPDATE_DEFERRED_COPY)
  })

  it('gives one sentence for every refusal reason', () => {
    for (const reason of ['not-ready', 'receipt-failed', 'install-failed', 'not-signed-in'] as const) {
      const message = updateInstallOutcomeMessage({ installed: false, reason })
      expect(message, reason).toMatch(/^[A-Z][^.]*\.$/)
      expect(message).not.toContain('—')
    }
    expect(updateInstallOutcomeMessage({ installed: false, reason: 'not-ready' })).not.toBe(
      updateInstallOutcomeMessage({ installed: false, reason: 'install-failed' })
    )
  })

  it('treats a missing answer as a failed install, never as silence', () => {
    expect(updateInstallOutcomeMessage(null)).toMatch(/^[A-Z][^.]*\.$/)
    expect(updateInstallOutcomeMessage(undefined)).not.toBeNull()
  })
})

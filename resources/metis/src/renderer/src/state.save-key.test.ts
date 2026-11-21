import { describe, expect, it } from 'vitest'
import { submitApiKey } from './lib/submit-api-key'

describe('submitApiKey', () => {
  it('throws the main-process refusal so the key form shows it instead of "saved"', async () => {
    const refused = async () => ({ ok: false, error: 'This app answers through your company account.', hasKeys: {} })
    await expect(submitApiKey(refused)).rejects.toThrow('company account')
  })

  it('throws a plain message when the refusal carries no text', async () => {
    await expect(submitApiKey(async () => ({ ok: false, hasKeys: {} }))).rejects.toThrow(/not saved/i)
  })

  it('resolves for a saved key, which carries no ok flag', async () => {
    await expect(submitApiKey(async () => ({ hasKeys: { dust: true } }))).resolves.toBeUndefined()
  })
})

import { describe, expect, it } from 'vitest'
import { apiKeyStorageCopy } from '@shared/encryption-at-rest-copy'
import { apiKeyAreaCopy } from './credential-store'

const SHORT =
  'Stored encrypted on this device and sent only to its provider. ' +
  'If a key does not show whose it is, Métis tries it with OpenAI, DeepSeek and Mistral.'

describe('API key area copy', () => {
  it('uses one short line and parks the other-software detail for Learn more', () => {
    const macFile = apiKeyStorageCopy('mac', true, false)
    const macKey = apiKeyStorageCopy('mac', true, true)
    const win = apiKeyStorageCopy('windows', true, true)
    const off = apiKeyStorageCopy('mac', false, false)
    expect(macFile).toMatch(/other software running as you could read it/)
    expect(macKey).toMatch(/other software running as you could still request it/)
    expect(apiKeyAreaCopy(macFile, true)).toEqual({ short: SHORT, detail: macFile })
    expect(apiKeyAreaCopy(macKey, true)).toEqual({ short: SHORT, detail: macKey })
    expect(apiKeyAreaCopy(win, true)).toEqual({ short: SHORT, detail: null })
    expect(apiKeyAreaCopy(off, false)).toEqual({ short: off, detail: null })
    expect(apiKeyAreaCopy('', true)).toEqual({ short: SHORT, detail: null })
    expect(apiKeyAreaCopy('   ', true)).toEqual({ short: SHORT, detail: null })
    expect(apiKeyAreaCopy('not a storage sentence', true)).toEqual({ short: SHORT, detail: null })
    expect(apiKeyAreaCopy(off, false).short).not.toMatch(/Stored encrypted/)
  })
})

import { describe, expect, it } from 'vitest'
import { DUST_CLI_KEYSTORE_CHAT, DUST_CLI_KEYSTORE_IMPORT } from './dust-cli-copy'

describe('Dust command-line refusal', () => {
  it('tells an import to use automatic setup or an API key, without naming the keystore', () => {
    expect(DUST_CLI_KEYSTORE_IMPORT).toContain('Set up Dust automatically')
    expect(DUST_CLI_KEYSTORE_IMPORT).toContain('API key')
    expect(DUST_CLI_KEYSTORE_IMPORT.toLowerCase()).not.toContain('keystore')
  })

  it('says an answer cannot use the command line, without naming the keystore', () => {
    expect(DUST_CLI_KEYSTORE_CHAT).toContain('command line')
    expect(DUST_CLI_KEYSTORE_CHAT.toLowerCase()).not.toContain('keystore')
  })
})

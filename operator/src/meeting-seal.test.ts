import { describe, expect, it } from 'vitest'
import { encryptVault } from './crypto'
import { packageSealAad, sealText, unsealText } from './meeting-seal'
import { TEST_VAULT_KEY } from './test-fixtures'

/** CAP41-S4: a sealed blob is bound to the row it was written for (AES-GCM additional data). */
describe('meeting seal row binding (AAD)', () => {
  const rowA = packageSealAad('meeting-key-a', 'ada@example.test', 'vault')
  const rowB = packageSealAad('meeting-key-a', 'bob@example.test', 'vault')

  it('unseals for the row it was sealed for', async () => {
    const sealed = await sealText('payload', TEST_VAULT_KEY, rowA)
    expect(await unsealText(sealed, TEST_VAULT_KEY, rowA)).toBe('payload')
  })

  it('refuses another row, another channel and another meeting', async () => {
    const sealed = await sealText('payload', TEST_VAULT_KEY, rowA)
    expect(await unsealText(sealed, TEST_VAULT_KEY, rowB)).toBeNull()
    expect(
      await unsealText(sealed, TEST_VAULT_KEY, packageSealAad('meeting-key-a', 'ada@example.test', 'email'))
    ).toBeNull()
    expect(
      await unsealText(sealed, TEST_VAULT_KEY, packageSealAad('meeting-key-b', 'ada@example.test', 'vault'))
    ).toBeNull()
  })

  it('refuses a bound blob when the caller names no row', async () => {
    const sealed = await sealText('payload', TEST_VAULT_KEY, rowA)
    expect(await unsealText(sealed, TEST_VAULT_KEY)).toBeNull()
  })

  it('AAD fields cannot be shifted across the separator', () => {
    expect(packageSealAad('a|b', 'c', 'vault')).not.toBe(packageSealAad('a', 'b|c', 'vault'))
  })

  it('still reads a blob sealed before row binding existed (migration), with or without a row named', async () => {
    const { cipher, iv } = await encryptVault('old', TEST_VAULT_KEY)
    const legacy = new TextEncoder().encode(`${iv}.${cipher}`)
    expect(await unsealText(legacy, TEST_VAULT_KEY)).toBe('old')
    expect(await unsealText(legacy, TEST_VAULT_KEY, rowA)).toBe('old')
  })
})

import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, shell: { openPath: vi.fn() } }))

import { orgOfAddress } from '../main/calendar'
import { isConsumerMailDomain } from './consumer-mail'

describe('a consumer mail domain is not a company, in any country', () => {
  it.each([
    'gmail.com',
    'outlook.fr',
    'hotmail.co.uk',
    'yahoo.com.br',
    'yahoo.co.jp',
    'live.ca',
    'msn.com',
    'aol.fr',
    'icloud.com',
    'proton.me',
    ' Hotmail.FR '
  ])('%s', (domain) => {
    expect(isConsumerMailDomain(domain)).toBe(true)
    expect(orgOfAddress(`someone@${domain.trim().toLowerCase()}`)).toBeNull()
  })

  it.each([
    'acme.com',
    'acme.co.uk',
    'outlook-consulting.fr',
    'live.events',
    'me.io',
    'yahoo.acme.com'
  ])('%s is left alone', (domain) => {
    expect(isConsumerMailDomain(domain)).toBe(false)
  })
})

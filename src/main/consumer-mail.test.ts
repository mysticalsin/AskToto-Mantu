import { describe, expect, it, vi } from 'vitest'

vi.mock('./auth', () => ({ getGraphToken: vi.fn(), getGraphTokenOutcome: vi.fn() }))
vi.mock('./logger', () => ({ auditLog: vi.fn() }))

import { orgOfAddress } from './calendar'
import { isConsumerMailDomain } from '@shared/consumer-mail'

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

describe('the company of an address under a two-part ending', () => {
  it.each([
    ['ann@acme.com.br', 'acme'],
    ['ann@mail.acme.co.uk', 'acme'],
    ['ann@acme.com.au', 'acme'],
    ['ann@acme.co', 'acme'],
    ['ann@mail.acme.com', 'acme'],
    ['ann@com.br', null]
  ])('%s', (address, org) => {
    expect(orgOfAddress(address)).toBe(org)
  })
})

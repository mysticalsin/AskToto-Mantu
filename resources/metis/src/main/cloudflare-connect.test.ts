import { describe, expect, it } from 'vitest'
import { cloudflareConnectTarget } from './cloudflare-connect'

describe('cloudflareConnectTarget', () => {
  it('is unavailable when no Operator URL is configured', () => {
    expect(cloudflareConnectTarget({}, {})).toEqual({
      ok: false,
      error: 'No Operator is configured, so Cloudflare login is unavailable.'
    })
  })

  it('is unavailable when the Operator address is explicitly cleared to empty', () => {
    expect(cloudflareConnectTarget({}, { METIS_OPERATOR_URL: '' })).toEqual({
      ok: false,
      error: 'No Operator is configured, so Cloudflare login is unavailable.'
    })
  })

  it('uses Settings operatorUrl when https', () => {
    expect(cloudflareConnectTarget({ operatorUrl: 'https://op.example.workers.dev/' }, {})).toEqual({
      ok: true,
      href: 'https://op.example.workers.dev/cloudflare/connect'
    })
  })

  it('refuses a non-https base', () => {
    expect(cloudflareConnectTarget({ operatorUrl: 'http://localhost:8787' }, {})).toEqual({
      ok: false,
      error: 'Operator URL must be https to open Cloudflare login.'
    })
  })

  it('uses the env https address when Settings is only whitespace', () => {
    expect(
      cloudflareConnectTarget({ operatorUrl: '   ' }, { METIS_OPERATOR_URL: 'https://env.example.test' })
    ).toEqual({
      ok: true,
      href: 'https://env.example.test/cloudflare/connect'
    })
  })

  it('names https when the only typed address is not https', () => {
    expect(cloudflareConnectTarget({ operatorUrl: '   ' }, { METIS_OPERATOR_URL: 'http://localhost:8787' })).toEqual({
      ok: false,
      error: 'Operator URL must be https to open Cloudflare login.'
    })
  })
})

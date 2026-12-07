import { describe, expect, it } from 'vitest'
import {
  looksLikeSecret,
  providerRefusedPayload,
  redactUpstreamSnippet,
  safeChips,
  tokenPatternForTests,
  upstreamDebugSnippet,
  UPSTREAM_SNIPPET_CAP
} from './redact'
import { syntheticSecretLikeText } from './test-fixtures'

describe('token-free events', () => {
  it('detects bearer, sk-, JWT, HMAC hex, and long base64', () => {
    expect(looksLikeSecret('Bearer abcdefghijklmnop')).toBe(true)
    expect(looksLikeSecret(syntheticSecretLikeText())).toBe(true)
    expect(looksLikeSecret('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0In0.signaturexx')).toBe(true)
    expect(looksLikeSecret('a'.repeat(64).replace(/a/g, 'ab').slice(0, 64))).toBe(true)
    expect(looksLikeSecret(['glpat', '-', 'AbCdEf0123456789abcd'].join(''))).toBe(true)
    expect(looksLikeSecret(['glpat', '-', 'AbCdEf0123456789abc'].join(''))).toBe(false)
    expect(looksLikeSecret('PRIVATE-TOKEN: notapattern123456')).toBe(true)
    expect(looksLikeSecret('PRIVATE-TOKEN: [redacted]')).toBe(false)
    expect(looksLikeSecret('private-token="[redacted]"')).toBe(false)
    expect(looksLikeSecret('{"PRIVATE-TOKEN":"notapattern123456"}')).toBe(true)
    expect(looksLikeSecret('{"private_token":"notapattern123456"}')).toBe(true)
    expect(looksLikeSecret('{"PRIVATE-TOKEN":"[redacted]"}')).toBe(false)
    expect(looksLikeSecret('{"private_token":"[redacted]"}')).toBe(false)
    expect(looksLikeSecret('interview')).toBe(false)
    expect(looksLikeSecret('darwin')).toBe(false)
    expect(looksLikeSecret('CA')).toBe(false)
  })

  it('drops secret chips and keeps safe metadata', () => {
    const chips = safeChips({
      mode: 'interview',
      os: 'darwin',
      authorization: 'Bearer abcdefghijklmnop',
      token: syntheticSecretLikeText(),
      cache: 'hit'
    })
    expect(chips.map((c) => c.key).sort()).toEqual(['cache', 'mode', 'os'])
    expect(JSON.stringify(chips)).not.toMatch(tokenPatternForTests())
  })
})

describe('connector token redaction', () => {
  it('redacts a glpat token and a PRIVATE-TOKEN value while keeping the header name', () => {
    const token = ['glpat', '-', 'AbCdEf0123456789abcd'].join('')
    expect(redactUpstreamSnippet(`GitLab rejected ${token}`)).toBe('GitLab rejected [redacted]')
    expect(redactUpstreamSnippet('PRIVATE-TOKEN: notapattern123456')).toBe('PRIVATE-TOKEN: [redacted]')
    expect(redactUpstreamSnippet('private-token="notapattern123456"')).toBe('private-token=[redacted]')
    expect(redactUpstreamSnippet('PRIVATE-TOKEN=[redacted]')).toBe('PRIVATE-TOKEN=[redacted]')
    expect(redactUpstreamSnippet('Private-Token: notapattern123456')).toBe('Private-Token: [redacted]')
    expect(redactUpstreamSnippet(`PRIVATE-TOKEN: ${token}`)).toBe('PRIVATE-TOKEN: [redacted]')
    expect(redactUpstreamSnippet(`PRIVATE-TOKEN: ${token}`)).not.toContain(token)
    expect(redactUpstreamSnippet(`GitLab rejected ${token} and ${token}`)).toBe(
      'GitLab rejected [redacted] and [redacted]'
    )
    expect(redactUpstreamSnippet('err PRIVATE-TOKEN: "notapattern123456')).toBe('err PRIVATE-TOKEN: [redacted]')
    const kept = redactUpstreamSnippet('note private-token="[redacted]" later')
    expect(kept).toContain('note')
    expect(kept).toContain('later')
    expect(kept).not.toContain('notapattern')
  })

  it('redacts JSON PRIVATE-TOKEN and private_token values while keeping the key', () => {
    const secret = 'notapattern123456'
    expect(redactUpstreamSnippet(`before {"PRIVATE-TOKEN":"${secret}"} after`)).toBe(
      'before {"PRIVATE-TOKEN":[redacted]} after'
    )
    expect(redactUpstreamSnippet(`before {"private_token":"${secret}"} after`)).toBe(
      'before {"private_token":[redacted]} after'
    )
    expect(redactUpstreamSnippet(`{ "private_token" : "${secret}" }`)).toBe('{ "private_token" : [redacted] }')
    expect(redactUpstreamSnippet(`{'PRIVATE-TOKEN':'${secret}'}`)).toBe("{'PRIVATE-TOKEN':[redacted]}")
    expect(redactUpstreamSnippet(`{"private_token":"aaaa1111","PRIVATE-TOKEN":"bbbb2222"}`)).toBe(
      '{"private_token":[redacted],"PRIVATE-TOKEN":[redacted]}'
    )
    const kept = redactUpstreamSnippet('note {"PRIVATE-TOKEN":"[redacted]"} later')
    expect(kept).toBe('note {"PRIVATE-TOKEN":"[redacted]"} later')
    const body = JSON.stringify({ message: `bad {"private_token":"${secret}"}` })
    const payload = providerRefusedPayload(401, body)
    expect(JSON.stringify(payload)).not.toContain(secret)
    expect(payload.upstreamSnippet).toContain('private_token')
    expect(upstreamDebugSnippet(`{"PRIVATE-TOKEN":"${secret}","status":"nope"}`)).not.toContain(secret)
    expect(upstreamDebugSnippet('mail maya@example.com about the plan')).toBe('mail maya@example.com about the plan')
    expect(redactUpstreamSnippet('PRIVATE-TOKEN: "one two three"')).toBe('PRIVATE-TOKEN: [redacted]')
    expect(redactUpstreamSnippet('{"private_token":"one two three"}')).toBe('{"private_token":[redacted]}')
    expect(redactUpstreamSnippet('{ "PRIVATE-TOKEN" : "alpha beta" }')).toBe('{ "PRIVATE-TOKEN" : [redacted] }')
    expect(redactUpstreamSnippet('{"private_token":"ab\\" cd"}')).toBe('{"private_token":[redacted]}')
    expect(looksLikeSecret('{"private_token":"one two three"}')).toBe(true)
    expect(looksLikeSecret('PRIVATE-TOKEN: "one two three"')).toBe(true)
  })
})

describe('redacted upstream snippets', () => {
  it('caps at 200, strips Authorization / tokens / known secrets, and omits prompts', () => {
    const secret = 'sk-cf-OPERATOR-VAULT-TEST-only-xx99'
    const long = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ')
    expect(redactUpstreamSnippet(long).length).toBe(UPSTREAM_SNIPPET_CAP)
    const mixed = `Gateway missing Authorization: Bearer ${secret} then more`
    const redacted = redactUpstreamSnippet(mixed, [secret])
    expect(redacted).not.toContain(secret)
    expect(redacted).not.toMatch(/Bearer /i)
    expect(redacted).toContain('Gateway missing')
    const payload = providerRefusedPayload(
      400,
      JSON.stringify({
        errors: [{ code: 7003, message: `No route Bearer ${secret}` }],
        messages: [{ role: 'user', content: 'full prompt that must not leak' }]
      }),
      [secret]
    )
    expect(payload.upstreamStatus).toBe(400)
    expect(payload.error).toContain('upstream 400')
    expect(payload.upstreamSnippet).toContain('7003')
    expect(JSON.stringify(payload)).not.toContain(secret)
    expect(JSON.stringify(payload)).not.toContain('full prompt that must not leak')
    expect(JSON.stringify(payload)).not.toMatch(tokenPatternForTests())
  })
})

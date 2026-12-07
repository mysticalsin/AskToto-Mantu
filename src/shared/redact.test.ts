import { describe, it, expect } from 'vitest'
import { redactSecrets } from './redact'
import { PROVIDERS } from './providers'

describe('redactSecrets', () => {
  const syntheticKey = (prefix: string, body = 'x'.repeat(40)): string => prefix + body

  it('redacts Luhn-valid credit cards (grouped or not)', () => {
    expect(redactSecrets('card 4242424242424242 expires')).toBe('card [redacted card] expires')
    expect(redactSecrets('4242 4242 4242 4242')).toBe('[redacted card]')
  })

  it('leaves non-Luhn digit runs and short numbers alone', () => {
    expect(redactSecrets('4242424242424241')).toBe('4242424242424241') // bad checksum
    expect(redactSecrets('order 1234567890')).toBe('order 1234567890') // too short to be a card
  })

  it('redacts SSNs but not phone numbers', () => {
    expect(redactSecrets('ssn 123-45-6789')).toBe('ssn [redacted SSN]')
    expect(redactSecrets('call 415-555-2671')).toBe('call 415-555-2671')
  })

  it('redacts GitLab personal access tokens and PRIVATE-TOKEN headers', () => {
    const token = ['glpat', '-', 'AbCdEf0123456789abcd'].join('')
    const short = ['glpat', '-', 'AbCdEf0123456789abc'].join('')
    expect(redactSecrets(`GitLab rejected ${token}`)).toBe('GitLab rejected [redacted key]')
    expect(redactSecrets(`PRIVATE-TOKEN: ${token}`)).not.toContain(token)
    expect(redactSecrets('PRIVATE-TOKEN: notapattern123456')).toBe('PRIVATE-TOKEN: [redacted]')
    expect(redactSecrets('private-token=notapattern123456')).toBe('PRIVATE-TOKEN=[redacted]')
    expect(redactSecrets('PRIVATE-TOKEN: "notapattern123456"')).toBe('PRIVATE-TOKEN: [redacted]')
    expect(redactSecrets("PRIVATE-TOKEN: 'notapattern123456'")).toBe('PRIVATE-TOKEN: [redacted]')
    expect(redactSecrets('Private-Token: notapattern123456')).toBe('PRIVATE-TOKEN: [redacted]')
    expect(redactSecrets('PRIVATE-TOKEN = notapattern123456')).toBe('PRIVATE-TOKEN = [redacted]')
    expect(redactSecrets('PRIVATE-TOKEN: "notapattern123456')).toBe('PRIVATE-TOKEN: [redacted]')
    expect(redactSecrets("PRIVATE-TOKEN: 'notapattern123456")).toBe('PRIVATE-TOKEN: [redacted]')
    expect(redactSecrets('PRIVATE-TOKEN: onevalue1234 and PRIVATE-TOKEN: twovalue5678')).toBe(
      'PRIVATE-TOKEN: [redacted] and PRIVATE-TOKEN: [redacted]'
    )
    const other = ['glpat', '-', 'ZyXwVu9876543210qwer'].join('')
    expect(redactSecrets(`${token} and ${other}`)).toBe('[redacted key] and [redacted key]')
    expect(redactSecrets(`kept ${short} visible`)).toBe(`kept ${short} visible`)
  })

  it('redacts JSON PRIVATE-TOKEN and private_token values and keeps the key', () => {
    const secret = 'notapattern123456'
    expect(redactSecrets(`before {"PRIVATE-TOKEN":"${secret}"} after`)).toBe(
      'before {"PRIVATE-TOKEN":[redacted]} after'
    )
    expect(redactSecrets(`before {"private_token":"${secret}"} after`)).toBe(
      'before {"private_token":[redacted]} after'
    )
    expect(redactSecrets(`{ "PRIVATE-TOKEN" : "${secret}" }`)).toBe('{ "PRIVATE-TOKEN" : [redacted] }')
    expect(redactSecrets(`{'private_token':'${secret}'}`)).toBe("{'private_token':[redacted]}")
    expect(redactSecrets(`{"private_token":"aaaa1111","PRIVATE-TOKEN":"bbbb2222"}`)).toBe(
      '{"private_token":[redacted],"PRIVATE-TOKEN":[redacted]}'
    )
    expect(redactSecrets(`[{"private_token":"${secret}"}]`)).toBe('[{"private_token":[redacted]}]')
    expect(redactSecrets('note {"PRIVATE-TOKEN":"[redacted]"} later')).toBe(
      'note {"PRIVATE-TOKEN":"[redacted]"} later'
    )
    expect(redactSecrets('note {"private_token":"[redacted]"} later')).toBe(
      'note {"private_token":"[redacted]"} later'
    )
    expect(redactSecrets('PRIVATE-TOKEN: "one two three"')).toBe('PRIVATE-TOKEN: [redacted]')
    expect(redactSecrets('{"private_token":"one two three"}')).toBe('{"private_token":[redacted]}')
    expect(redactSecrets('{ "PRIVATE-TOKEN" : "alpha beta" }')).toBe('{ "PRIVATE-TOKEN" : [redacted] }')
    expect(redactSecrets('{"private_token":"ab\\" cd"}')).toBe('{"private_token":[redacted]}')
  })

  it('redacts Authorization, Cookie, and URL userinfo without masking ordinary text', () => {
    const basic = 'dXNlcjpwYXNzMTIz'
    const bearer = 'abcdefghijk'
    const session = 'abcdef0123456789'
    expect(redactSecrets(`hdr Authorization: Basic ${basic} tail`)).toBe('hdr Authorization: [redacted] tail')
    expect(redactSecrets(`hdr Authorization: Bearer ${bearer} tail`)).toBe('hdr Authorization: [redacted] tail')
    expect(redactSecrets(`authorization=Basic ${basic}`)).toBe('authorization=[redacted]')
    expect(redactSecrets(`Authorization: "Bearer ${bearer}"`)).toBe('Authorization: [redacted]')
    expect(redactSecrets('Authorization: Basic needs a review')).toBe('Authorization: Basic needs a review')
    expect(redactSecrets('Bearer of the signed agreement')).toBe('Bearer of the signed agreement')
    expect(redactSecrets(`sent Cookie: session=${session}; theme=light done`)).toBe('sent Cookie: [redacted] done')
    expect(redactSecrets(`sent Set-Cookie: sid=${session}; Path=/; HttpOnly done`)).toBe(
      'sent Set-Cookie: [redacted]; HttpOnly done'
    )
    expect(redactSecrets(`SET-COOKIE: sid=${session}`)).toBe('SET-COOKIE: [redacted]')
    expect(redactSecrets('Cookie: a=bc')).toBe('Cookie: a=bc')
    expect(redactSecrets('Cookie recipe: flour and sugar.')).toBe('Cookie recipe: flour and sugar.')
    expect(redactSecrets('clone https://deployer:s3cret-token@git.example/repo.git now')).toBe(
      'clone https://[redacted]@git.example/repo.git now'
    )
    expect(redactSecrets('also https://user:p%40ss@git.example/a')).toBe('also https://[redacted]@git.example/a')
    const twoUrls = 'https://deployer:s3cret-token@git.example:8443/a and http://ci:tokentok@files.example/b'
    expect(redactSecrets(twoUrls)).toBe('https://[redacted]@git.example:8443/a and http://[redacted]@files.example/b')
    expect(redactSecrets('see http://files.example:8080/readme')).toBe('see http://files.example:8080/readme')
    expect(redactSecrets('mail maya@example.com about the plan')).toBe('mail maya@example.com about the plan')
  })

  it('redacts recognised API keys / tokens', () => {
    expect(redactSecrets(`key ${syntheticKey('sk-ant-')}`)).toContain('[redacted key]')
    expect(redactSecrets('ghp_0123456789abcdefghijABCDEFG')).toBe('[redacted key]')
    expect(redactSecrets('aws AKIAIOSFODNN7EXAMPLE here')).toBe('aws [redacted key] here')
    expect(redactSecrets('Authorization: Bearer abcdef0123456789ABCDEF')).toContain('[redacted key]')
  })

  // MQA-080 — the generic sk- class excluded '-', so a dashed prefix stopped the run before it could
  // reach 20 chars and every such key (including the sk-kimi- shape the kimi provider accepts) left
  // the device raw.
  it('redacts sk- keys with a dashed prefix (MQA-080)', () => {
    // A 16-char body (redact.ts's / the CI secret scan's own {16,} floor): the dashed prefix counts
    // toward the 20-char run, so this still redacts.
    expect(redactSecrets(`key ${syntheticKey('sk-kimi-', 'AbCdEf0123456789')}`)).toBe('key [redacted key]')
    expect(redactSecrets('sk-proj-AbCdEf0123456789xyzQWERTY')).toBe('[redacted key]')
    expect(redactSecrets(syntheticKey('sk-or-v1-', '0123456789abcdef0123'))).toBe('[redacted key]')
    expect(redactSecrets(syntheticKey('sk-ant-', 'abc123DEF456ghi789jkl0mn'))).toBe('[redacted key]')
    expect(redactSecrets('sk-0123456789abcdefghijklmno')).toBe('[redacted key]')
  })

  it('does not let the widened sk- class eat hyphenated prose (MQA-080)', () => {
    // 'sk' here is mid-word, so the word boundary — not the character class — is what holds the line.
    const chan = 'posted in #ask-me-anything-2026-planning yesterday'
    const tooShortSkLikeKey = 'sk-nope'
    expect(redactSecrets(chan)).toBe(chan)
    expect(redactSecrets(tooShortSkLikeKey)).toBe(tooShortSkLikeKey) // far too short to be a key
  })

  it('redacts PEM private-key blocks', () => {
    const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----'
    expect(redactSecrets(pem)).toBe('[redacted private key]')
  })

  it('redacts labeled secret assignments, keeping the label', () => {
    expect(redactSecrets('password: hunter2xyz')).toBe('password: [redacted]')
    expect(redactSecrets('api_key=ABCDEF123456')).toBe('api_key=[redacted]')
  })

  it('redacts SINGLE-quoted secret values too (audit fix MQA-128)', () => {
    // Regression: the value char-class excluded ' and the quote group only captured ", so a single-quoted
    // secret reached the cloud provider / crash log completely unredacted.
    expect(redactSecrets("password: 'hunter2xyz'")).toBe('password: [redacted]')
    expect(redactSecrets("client_secret='ABCDEF123456'")).toBe('client_secret=[redacted]')
  })

  it('masks JSON Authorization and Cookie values, including a quoted cookie that contains spaces', () => {
    const bearer = 'short123'
    const basic = 'dXNlcjpwYXNzMTIz'
    const session = 'abcdef0123456789'
    expect(redactSecrets('Cookie recipe: flour and sugar.')).toBe('Cookie recipe: flour and sugar.')
    expect(redactSecrets('Authorization: Basic needs a review')).toBe('Authorization: Basic needs a review')
    expect(redactSecrets('Bearer of the signed agreement')).toBe('Bearer of the signed agreement')
    expect(redactSecrets('mail maya@example.com about the plan')).toBe('mail maya@example.com about the plan')
    expect(redactSecrets(`{"Authorization":"Bearer ${bearer}"}`)).toBe('{"Authorization":[redacted]}')
    expect(redactSecrets(`{ "Authorization" : "Basic ${basic}" }`)).toBe('{ "Authorization" : [redacted] }')
    expect(redactSecrets(`{'authorization':'Bearer ${bearer}'}`)).toBe("{'authorization':[redacted]}")
    expect(redactSecrets(`{"Cookie":"sid=${session}"}`)).toBe('{"Cookie":[redacted]}')
    expect(redactSecrets(`{"Set-Cookie":"sid=${session}; theme=dark mode"}`)).toBe('{"Set-Cookie":[redacted]}')
    expect(redactSecrets(`{'set-cookie':'sid=${session} extra'}`)).toBe("{'set-cookie':[redacted]}")
    expect(redactSecrets(`Cookie: "sid=${session} extra"`)).toBe('Cookie: [redacted]')
    expect(redactSecrets(`Set-Cookie: "sid=${session}; theme=dark mode"`)).toBe('Set-Cookie: [redacted]')
    expect(redactSecrets('{"Authorization":"Bearer x"}')).toBe('{"Authorization":"Bearer x"}')
    expect(redactSecrets('{"Cookie":"a=bc"}')).toBe('{"Cookie":"a=bc"}')
    expect(redactSecrets('Cookie: "not a secret phrase"')).toBe('Cookie: "not a secret phrase"')
    expect(redactSecrets('note {"Authorization":"[redacted]"} later')).toBe('note {"Authorization":"[redacted]"} later')
    expect(redactSecrets('{"Cookie":"[redacted]"}')).toBe('{"Cookie":"[redacted]"}')
    expect(redactSecrets('{"Authorization":""}')).toBe('{"Authorization":""}')
    expect(redactSecrets('{"Cookie":""}')).toBe('{"Cookie":""}')
    const both = `{"Authorization":"Bearer ${bearer}","Cookie":"sid=${session} extra"}`
    expect(redactSecrets(both)).toBe('{"Authorization":[redacted],"Cookie":[redacted]}')
  })

  it('leaves ordinary meeting text untouched', () => {
    const t = 'We agreed to ship in Q3, owner is Maya, budget is 50000 euros.'
    expect(redactSecrets(t)).toBe(t)
    expect(redactSecrets('')).toBe('')
  })
})

// MQA-139 — the redactor claimed to cover "recognised API-key formats" but hand-listed them, and three
// formats this app ITSELF accepts had no rule: nvapi- (NVIDIA NIM, now the default provider), gsk_ (Groq)
// and xai- (Grok). Those keys reached logs and the cloud-send transcript path in the clear. The rules are
// derived from providers.ts now, and this suite is what keeps them honest.
describe('MQA-139: every provider key format this app accepts is redacted', () => {
  const declared = Object.values(PROVIDERS)
    .filter((p) => p.keyPattern.startsWith('^') && p.keyPattern.length > 1)
    .map((p) => ({ id: p.id, prefix: p.keyPattern.slice(1) }))

  it('covers every auto-detectable provider prefix, with none left unlisted', () => {
    expect(declared.length).toBeGreaterThanOrEqual(6)
    for (const { id, prefix } of declared) {
      const key = `${prefix}${'A1b2C3d4E5f6G7h8J9k0'}`
      const out = redactSecrets(`my key is ${key} ok`)
      expect(out, `${id} (${prefix}) leaked: ${out}`).not.toContain(key)
      expect(out, `${id} (${prefix}) not redacted`).toContain('[redacted')
    }
  })

  it('redacts the three formats that used to slip through, by name', () => {
    for (const key of ['nvapi-qVXnZRehdLk0ZmcjNgGYQPhl', 'gsk_A1b2C3d4E5f6G7h8J9k0L1m2', 'xai-A1b2C3d4E5f6G7h8J9k0']) {
      expect(redactSecrets(`token ${key} here`)).not.toContain(key)
    }
  })

  it('still leaves ordinary meeting text alone (the redactor stays conservative)', () => {
    const plain = 'We should ask nvidia about pricing, and gsk is a pharma company.'
    expect(redactSecrets(plain)).toBe(plain)
  })
})

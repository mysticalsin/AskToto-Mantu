import { describe, expect, it } from 'vitest'
import type { AiCliFound } from '@shared/ai-clis'
import { correctCliDetect, dustDetectSignedIn, scrubCliStatusText } from './cli-connect'

const row = (key: AiCliFound['key'], over: Partial<AiCliFound> = {}): AiCliFound => ({
  key,
  label: key,
  installed: true,
  signedIn: null,
  askProvider: key === 'claude-cli' || key === 'codex-cli' || key === 'gemini-cli' ? key : null,
  installHow: 'x',
  ...over
})

describe('scrubCliStatusText', () => {
  it('drops emails, org ids and tokens before any log line', () => {
    const raw = [
      '{"loggedIn":true,"email":"person@example.test","orgId":"org_123456789","accountUuid":"acct-99"}',
      'token sk-ant-should-not-leak',
      'Logged in'
    ].join('\n')
    const line = scrubCliStatusText(raw)
    expect(line).not.toContain('person@example.test')
    expect(line).not.toContain('org_123456789')
    expect(line).not.toContain('acct-99')
    expect(line).not.toContain('sk-ant-should-not-leak')
    expect(line).toContain('loggedIn')
    expect(line).toContain('Logged in')
  })

  it('leaves empty and malformed status readable and secret-free', () => {
    expect(scrubCliStatusText('')).toBe('')
    expect(scrubCliStatusText('{not json email person@example.test')).not.toContain('person@example.test')
    expect(scrubCliStatusText('Not logged in\n')).toContain('Not logged in')
  })
})

describe('correctCliDetect', () => {
  const base = [
    row('claude-cli', { signedIn: true }),
    row('codex-cli', { signedIn: false }),
    row('gemini-cli'),
    row('cursor-cli'),
    row('dust-cli', { installed: true, signedIn: null })
  ]

  it('gemini missing is not installed, and a login file is not usable while the adapter is off', async () => {
    const reads: string[] = []
    const missing = await correctCliDetect(base, {
      resolveBin: async (bin) => (bin === 'gemini' ? null : '/usr/local/bin/' + bin),
      loginFile: async (path) => {
        reads.push(path)
        return path.endsWith('/.gemini/oauth_creds.json')
      },
      dustSignedIn: async () => false
    })
    expect(missing.find((f) => f.key === 'gemini-cli')).toMatchObject({
      installed: false,
      signedIn: false,
      version: null
    })
    expect(reads.some((path) => path.includes('.gemini'))).toBe(false)

    const present = await correctCliDetect(base, {
      resolveBin: async () => '/opt/homebrew/bin/gemini',
      loginFile: async (path) => {
        expect(path.endsWith('/.gemini/oauth_creds.json') || path.endsWith('\\.gemini\\oauth_creds.json')).toBe(true)
        return true
      },
      dustSignedIn: async () => false
    })
    const gemini = present.find((f) => f.key === 'gemini-cli')
    expect(gemini).toMatchObject({ installed: true })
    expect(gemini?.signedIn).not.toBe(true)
    expect(gemini?.signedIn).toBeNull()

    const noFile = await correctCliDetect(base, {
      resolveBin: async () => '/opt/homebrew/bin/gemini',
      loginFile: async () => false,
      dustSignedIn: async () => false
    })
    expect(noFile.find((f) => f.key === 'gemini-cli')).toMatchObject({ installed: true, signedIn: false })

    const denied = await correctCliDetect([row('gemini-cli', { installed: true, signedIn: true })], {
      resolveBin: async () => '/opt/homebrew/bin/gemini',
      loginFile: async () => {
        throw new Error('denied')
      },
      dustSignedIn: async () => false
    })
    expect(denied[0]).toMatchObject({ installed: true, signedIn: false })
  })

  it('cursor with no status line uses a credential file and never asks for its contents', async () => {
    const found = await correctCliDetect([row('cursor-cli', { installed: true, signedIn: null })], {
      resolveBin: async () => '/Users/example-owner/.local/bin/cursor-agent',
      loginFile: async (path) => path.endsWith('.cursor/auth.json') || path.endsWith('.cursor\\auth.json'),
      dustSignedIn: async () => false
    })
    expect(found[0]).toMatchObject({ installed: true, signedIn: true })
    expect(JSON.stringify(found)).not.toMatch(/token|email|secret/i)
  })

  it('dust signed-in is a boolean with no token, and a forced keystore does not read', async () => {
    let reads = 0
    expect(await dustDetectSignedIn(true, async () => {
      reads += 1
      return true
    })).toBe(false)
    expect(reads).toBe(0)
    const found = await correctCliDetect([row('dust-cli')], {
      resolveBin: async () => '/Users/example-owner/.local/bin/dust',
      loginFile: async () => false,
      dustSignedIn: async () => true
    })
    expect(found[0]).toMatchObject({ installed: true, signedIn: true })
    expect(JSON.stringify(found)).not.toMatch(/sk-|access_token|@/)
  })

  it('a thrown lookup is not installed, and an empty path is not a login file', async () => {
    const found = await correctCliDetect([row('gemini-cli', { installed: true, signedIn: true })], {
      resolveBin: async () => {
        throw new Error('timeout')
      },
      loginFile: async () => {
        throw new Error('should not read')
      },
      dustSignedIn: async () => false
    })
    expect(found[0]).toMatchObject({ installed: false, signedIn: false })

    let reads = 0
    const empty = await correctCliDetect([row('gemini-cli', { installed: true, signedIn: true })], {
      resolveBin: async () => '  ',
      loginFile: async () => {
        reads += 1
        return true
      },
      dustSignedIn: async () => false
    })
    expect(empty[0]).toMatchObject({ installed: false, signedIn: false })
    expect(reads).toBe(0)
  })

  it('a cursor status that already says signed out is not flipped by a credential file', async () => {
    let reads = 0
    const found = await correctCliDetect([row('cursor-cli', { signedIn: false })], {
      resolveBin: async () => '/Users/example-owner/.local/bin/cursor-agent',
      loginFile: async () => {
        reads += 1
        return true
      },
      dustSignedIn: async () => false
    })
    expect(found[0]).toMatchObject({ installed: true, signedIn: false })
    expect(reads).toBe(0)
  })

  it('a dust reader that throws is not signed in, and two sweeps do not share a result', async () => {
    expect(
      await dustDetectSignedIn(false, async () => {
        throw new Error('denied')
      })
    ).toBe(false)
    const [gemini, dust] = await Promise.all([
      correctCliDetect([row('gemini-cli', { installed: true, signedIn: true })], {
        resolveBin: async () => null,
        loginFile: async () => true,
        dustSignedIn: async () => true
      }),
      correctCliDetect([row('dust-cli')], {
        resolveBin: async () => '/Users/example-owner/.local/bin/dust',
        loginFile: async () => false,
        dustSignedIn: async () => true
      })
    ])
    expect(gemini[0]).toMatchObject({ installed: false, signedIn: false })
    expect(dust[0]).toMatchObject({ installed: true, signedIn: true })
  })
})

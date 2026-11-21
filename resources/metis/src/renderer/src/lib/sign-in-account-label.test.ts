import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { signInAccountPhrase } from './sign-in-account-label'

describe('sign-in account phrase', () => {
  it('does not say your your organization when no domain is configured', () => {
    expect(signInAccountPhrase(null)).toBe('your organization Microsoft account')
    expect(signInAccountPhrase(undefined)).not.toMatch(/your your/)
    expect(signInAccountPhrase('mantu.com')).toBe('your @mantu.com Microsoft account')
    const wall = readFileSync(new URL('../components/SignInWall.tsx', import.meta.url), 'utf8')
    expect(wall).toContain('signInAccountPhrase')
    expect(wall).not.toContain('your your')
  })
})

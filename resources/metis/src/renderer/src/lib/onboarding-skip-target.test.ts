/**
 * METIS-MACV2-L2 / B14: Skip for now was a 66x17 control, disabled with no hint.
 * The temporary skip stays behind ALLOW_TEMP_SSO_SKIP, which is off for release.
 * This test admits skip explicitly to lock the target, the disabled hint, and the accessible name.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { SignInWall } from '../components/SignInWall'
import { mountComponent, textOf, type El } from '../test-helpers/hook-runtime'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const STATUS = { configured: true, signedIn: false, enforced: true, domain: 'example.com', orgLock: false }

function skipButton(wall: ReturnType<typeof mountComponent>): El {
  return wall.one(
    (el) => el.type === 'button' && (textOf(el.props.children).includes('Skip for now') || el.props['aria-label'] === 'Skip for now'),
    'Skip for now'
  )
}

describe('METIS-MACV2-L2 Skip for now target', () => {
  it('gives the disabled Skip control a 24px target, a linked hint, and an accessible name', () => {
    const wall = mountComponent(SignInWall, {
      status: STATUS,
      onSignIn: async () => ({ ok: false, configured: true }),
      allowSkip: true,
      onSkip: () => undefined
    } as never)
    const skip = skipButton(wall)
    expect(skip.props.disabled).toBe(true)
    expect(skip.props['aria-label']).toBe('Skip for now')
    const hintId = skip.props['aria-describedby']
    expect(typeof hintId).toBe('string')
    const hint = wall.one((el) => el.props.id === hintId, 'skip hint')
    expect(textOf(hint.props.children)).toContain('Enter your name to continue')
    const classes = String(skip.props.className)
    expect(classes).toMatch(/min-h-\[24px\]/)
    expect(classes).toMatch(/min-w-\[24px\]/)
    expect(classes).toMatch(/text-\[color:var\(--cl-foreground\)\]/)
    expect(classes).not.toMatch(/disabled:opacity/)
  })

  it('removes Skip when the temporary flag is not admitted', () => {
    const wall = mountComponent(SignInWall, {
      status: { ...STATUS, orgLock: true },
      allowSkip: false,
      onSignIn: async () => ({ ok: false, configured: true })
    } as never)
    expect(wall.text()).not.toContain('Skip for now')
    const guard = readFileSync(join(__dirname, '../../../..', 'scripts/check-temporary-sso-skip.mjs'), 'utf8')
    expect(guard).toMatch(/process\.exit\(1\)/)
    expect(guard).toMatch(/\^export const ALLOW_TEMP_SSO_SKIP/)
  })
})

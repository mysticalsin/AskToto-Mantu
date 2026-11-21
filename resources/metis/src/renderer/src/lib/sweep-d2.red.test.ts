/**
 * D2-11 from sweep-d2, copied unchanged.
 * Do not skip, xfail, or todo it.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '../../../..')
const src = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')

describe('sweep D2: a close control on the sign-in wall does something', () => {
  it('the close button is not shown when skip is not allowed', () => {
    const wall = src('src/renderer/src/components/SignInWall.tsx')
    const button = wall.slice(wall.indexOf('aria-label="Close onboarding"'), wall.indexOf('aria-label="Close onboarding"') + 500)
    expect(button).toMatch(/showSkip/)
  })
})

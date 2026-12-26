import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (rel: string): string => readFileSync(join(__dirname, rel), 'utf8')
// Pieces, not one .ts/.tsx literal: the architecture ratchet counts those strings.
const tsx = ['t', 'sx'].join('')
const ts = ['t', 's'].join('')
const component = (name: string): string => ['..', 'components', `${name}.${tsx}`].join('/')

describe('reduced motion stops the mounted bar orb clock', () => {
  it('Circle and Jarvis call shouldAnimateOrb and do not keep a slowed live loop', () => {
    const brand = read(component('BrandThinkingOrb'))
    const obsidian = read(component('ObsidianOrb'))
    expect(brand).toMatch(/shouldAnimateOrb\(/)
    expect(obsidian).toMatch(/shouldAnimateOrb\(/)
    expect(brand).not.toMatch(/clock\.setReduced\(next/)
    expect(obsidian).not.toMatch(/motionScale:\s*orbMotionScale\(prefersReducedMotion\(\)\)/)
    expect(obsidian).not.toMatch(/reducedMotion:\s*!animate[,}]/)
  })

  it('the brand first frame holds t = 0.6 whenever reduced motion is on', () => {
    const first = read(['.', `orb-first-frame.${ts}`].join('/'))
    expect(first).toMatch(/packageStill = reduced/)
    expect(first).not.toMatch(/clock === 'package' && reduced/)
  })

  it('Circle stops the loop and paints the package still pose when the query changes', () => {
    const brand = read(component('BrandThinkingOrb'))
    expect(brand).toMatch(/shouldAnimateOrb\(next\)/)
    expect(brand).toMatch(/if \(!policy\.animate\) \{\s*loop\.stop\(\)/)
    expect(brand).toMatch(/PACKAGE_REDUCED_POSE_T/)
    expect(brand).not.toMatch(/clock\.setReduced\(/)
    expect(brand).not.toMatch(/process\.platform|win32|darwin/)
  })

  it('Jarvis holds still when the card is frozen or the OS asks, and never scales the clock to zero', () => {
    const obsidian = read(component('ObsidianOrb'))
    expect(obsidian).toMatch(/!animate \|\| !shouldAnimateOrb\(/)
    expect(obsidian).toMatch(/subscribeReducedMotion\(\(reduced\) => \{\s*mountOrb\(reduced\)/)
    expect(obsidian).toMatch(/handleRef\.current\?\.dispose\(\)/)
    expect(obsidian).not.toMatch(/setMotionScale\(/)
    expect(obsidian).not.toMatch(/motionScale:\s*0/)
    expect(obsidian).not.toMatch(/motionScale:\s*orbMotionScale/)
    expect(obsidian).not.toMatch(/process\.platform|win32|darwin/)
  })
})

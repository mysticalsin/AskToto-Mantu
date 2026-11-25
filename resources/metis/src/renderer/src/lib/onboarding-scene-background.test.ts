// Every onboarding scene after the lady beat sits on the same Mantu-purple KineticGrid bed and shows the
// same progress dots, so a scene added later cannot ship on the bare stage (Coach and the role interview
// once did: docs/design/ONBOARDING-KINETIC-GRID.md).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { shouldMountKineticGrid } from './onboarding-kinetic-grid'

const experience = readFileSync(join(__dirname, '../components/OnboardingExperience.tsx'), 'utf8')
const flow = readFileSync(join(__dirname, './onboarding-flow.ts'), 'utf8')

/** Every scene OnboardingExperience renders a branch for (`scene === 'x' &&`). */
const renderedScenes = [...new Set([...experience.matchAll(/\{scene === '([a-z]+)' &&/g)].map((m) => m[1]))]
/** Every member of the OnboardingScene list in onboarding-flow.ts. */
const declaredScenes = [
  ...(flow.match(/ONBOARDING_SCENES = \[([^\]]+)\]/)?.[1] ?? '').matchAll(/'([a-z]+)'/g)
].map((m) => m[1])
const guidedScenes = [
  ...(experience.match(/GUIDED_SCENES: Scene\[\] = \[([^\]]+)\]/)?.[1] ?? '').matchAll(/'([a-z]+)'/g)
].map((m) => m[1])

describe('onboarding scene background', () => {
  it('finds the rendered scenes', () => {
    expect(renderedScenes).toEqual(expect.arrayContaining(['hero', 'coach', 'interview', 'ready']))
  })

  it('declares every rendered scene in the one scene list', () => {
    for (const scene of renderedScenes) expect(declaredScenes).toContain(scene)
  })

  it('puts every scene except the lady beat on the purple KineticGrid bed', () => {
    expect(shouldMountKineticGrid('hero')).toBe(false)
    for (const scene of [...declaredScenes, ...renderedScenes].filter((s) => s !== 'hero')) {
      expect(shouldMountKineticGrid(scene), scene).toBe(true)
    }
  })

  it('mounts the bed once in the shared scene wrapper, not per scene', () => {
    expect(experience.match(/<KineticGrid \/>/g)).toHaveLength(1)
    expect(experience).toMatch(/className="onboard-root[^"]*"[\s\S]{0,120}\{shouldMountKineticGrid\(scene\) && <KineticGrid \/>\}/)
  })

  it('shows progress dots on every scene between the bookends except the optional license gate', () => {
    for (const scene of renderedScenes.filter((s) => !['hero', 'ready', 'license'].includes(s))) {
      expect(guidedScenes, scene).toContain(scene)
    }
  })
})

import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../src/test-helpers/module-source'

const here = dirname(fileURLToPath(import.meta.url))

describe('cursor-stack-rest pin', () => {
  it('pins the right-edge example clip and hides it while Listen is on', () => {
    const sidecar = readModuleSource(here, '../../src/renderer/src/components/RightEdgeSidecar').text
    const showcase = readModuleSource(here, '../../src/renderer/src/lib/coach-showcase').text
    expect(sidecar).toContain('{!listening ? <CoachShowcase surface="right-edge" /> : null}')
    expect(showcase).toContain('Example clip. Not from a live call.')
  })
})

import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../src/test-helpers/module-source'

const here = dirname(fileURLToPath(import.meta.url))

describe('speech-swarm-live pin', () => {
  it('pins the live VAD floor park so a steady monologue does not go deaf', () => {
    const text = readModuleSource(here, '../../src/shared/vad').text
    expect(text).toContain('const PARK = 0.95 / ON_K')
    expect(text).toContain('holdFloor = true')
  })
})

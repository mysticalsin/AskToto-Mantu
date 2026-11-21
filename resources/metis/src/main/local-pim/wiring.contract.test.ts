import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const text = (path: string): string => readFileSync(join(root, path), 'utf8')

describe('local PIM wiring stays off the files other workers own', () => {
  it('composes the default-off setting without editing ipc.ts', () => {
    expect(text('src/shared/voice-settings-composition.ts')).toContain('LOCAL_PIM_FEATURE')
    expect(text('src/shared/settings-registry.ts')).toContain('LOCAL_PIM_FEATURE')
    expect(text('src/shared/ipc.ts')).not.toContain('localPim')
  })

  it('mounts the privacy toggle and the preload bridge', () => {
    expect(text('src/renderer/src/features/settings/SensitiveDataSection.tsx')).toContain('LocalPimSettingsSection')
    expect(text('src/preload/feature-apis.ts')).toContain('createLocalPimPreloadApi')
  })

  it('does not touch the main process entry, the coach, onboarding, speech consent, or quit', () => {
    const main = text('src/main/index.ts')
    expect(main).not.toContain('local-pim')
    expect(main).not.toContain('localPim')
    expect(text('src/renderer/src/App.tsx')).not.toContain('LocalPimPanel')
    expect(text('src/main/ipc/quit-ipc.ts')).not.toContain('localPim')
    expect(text('src/renderer/src/lib/cloud-speech-consent.ts')).not.toContain('localPim')
  })
})

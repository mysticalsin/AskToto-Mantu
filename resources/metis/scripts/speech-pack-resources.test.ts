import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SELF_TEST_FIXTURE } from '../src/main/features/components/speech-pack/manifest'
import { readSpeechPackProfile } from '../src/main/features/components/speech-pack/profile'

const root = join(__dirname, '..')
describe('speech-pack installer resources', () => {
  it('retains a standalone fixture matching the immutable recognition pin', () => {
    const fixture = readFileSync(join(root, 'resources', 'speech-pack-fixtures', 'en.wav'))
    expect(fixture.length).toBe(SELF_TEST_FIXTURE.bytes)
    expect(createHash('sha256').update(fixture).digest('hex')).toBe(SELF_TEST_FIXTURE.sha256)
    const manifest = JSON.parse(readFileSync(join(root, 'resources', 'runtime-assets-manifest.json'), 'utf8'))
    expect(manifest.assets['resources/asr/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/test_wavs/en.wav']).toEqual({
      bytes: SELF_TEST_FIXTURE.bytes,
      sha256: SELF_TEST_FIXTURE.sha256
    })
  })
  it('pins the speaker segmentation model and both speaker model licences', () => {
    const manifest = JSON.parse(readFileSync(join(root, 'resources', 'runtime-assets-manifest.json'), 'utf8'))
    expect(manifest.assets['resources/models/speaker/embedding.onnx']).toBeDefined()
    expect(manifest.assets['resources/models/speaker/segmentation.onnx']).toEqual({
      bytes: 1540506,
      sha256: 'd582f4b4c6b48205de7e0643c57df0df5615a3c176189be3fc461e9d18827b5d'
    })
    for (const licence of [
      'resources/models/speaker/LICENSE.PYANNOTE-SEGMENTATION-3.0-MIT.txt',
      'resources/models/speaker/LICENSE.3D-SPEAKER-CAMPPLUS-APACHE-2.0.txt'
    ]) {
      expect(manifest.assets[licence]).toEqual({
        bytes: expect.any(Number),
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/)
      })
      expect(manifest.assets[licence].bytes).toBeGreaterThan(500)
    }
  })
  it('ships an explicit full profile until a separately qualified lean build exists', async () => {
    expect(await readSpeechPackProfile(join(root, 'build'), true)).toEqual({ profile: 'full' })
    const config = readFileSync(join(root, 'electron-builder.yml'), 'utf8')
    expect(config).toMatch(/from: build\/speech-pack-profile\.json\s+to: speech-pack-profile\.json/)
    expect(config).toMatch(/from: resources\/speech-pack-fixtures\/en\.wav\s+to: speech-pack-fixtures\/en\.wav/)
  })
  // PK-Q: the full profile must pack the speech model, or the first Listen reports a damaged install.
  it('packs the speech model into the app resources in the full profile', () => {
    const config = readFileSync(join(root, 'electron-builder.yml'), 'utf8')
    expect(config).toMatch(/- from: resources\/models\s+to: models/)
    expect(config).toMatch(/- from: resources\/asr\s+to: asr/)
    const windows = readFileSync(join(root, 'electron-builder.win.yml'), 'utf8')
    expect(windows).toMatch(/extends: \.\/electron-builder\.yml/)
  })
})

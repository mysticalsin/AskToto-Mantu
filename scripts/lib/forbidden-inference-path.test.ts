import { describe, expect, it } from 'vitest'
import { isForbiddenInferencePath } from './forbidden-inference-path.mjs'

describe('lean package inference payload path gate', () => {
  it.each([
    'node_modules/sherpa-onnx-win-x64/sherpa-onnx.node',
    'app.asar.unpacked/node_modules/sherpa-onnx-darwin-arm64/libsherpa-onnx-c-api.dylib',
    'out/renderer/assets/ort-wasm-simd-threaded.wasm',
    'out/renderer/assets/whisper.worker-Cb71.js',
    'out/main/whisper-asr-host.jsc',
    'resources/models/Xenova/whisper-base/onnx/model.onnx',
    'resources/local-llm/models/model.gguf'
  ])('rejects %s', (path) => {
    expect(isForbiddenInferencePath(path)).toBe(true)
  })

  it.each([
    'node_modules/@dust-tt/client/package.json',
    'out/renderer/assets/voice-meter-3r9.js',
    'resources/mac-helper/metis-mac-helper',
    'resources/skills/caveman/SKILL.md'
  ])('retains core package content %s', (path) => {
    expect(isForbiddenInferencePath(path)).toBe(false)
  })

  describe('with a lean target allowance (LS-2)', () => {
    const arm64 = { platform: 'darwin', arch: 'arm64' }
    it.each([
      'node_modules/sherpa-onnx-node/addon.js',
      'app.asar.unpacked/node_modules/sherpa-onnx-node/package.json',
      'app.asar.unpacked/node_modules/sherpa-onnx-darwin-arm64/libsherpa-onnx-c-api.dylib',
      'app.asar.unpacked/node_modules/sherpa-onnx-darwin-arm64/sherpa-onnx.node',
      'out/main/parakeet-asr-host.js',
      'out/main/parakeet-asr-host.jsc'
    ])('admits %s for darwin arm64', (path) => {
      expect(isForbiddenInferencePath(path, arm64)).toBe(false)
    })

    it.each([
      'app.asar.unpacked/node_modules/sherpa-onnx-darwin-x64/sherpa-onnx.node',
      'app.asar.unpacked/node_modules/sherpa-onnx-win-x64/sherpa-onnx.node',
      'node_modules/sherpa-onnx-node/models/encoder.onnx',
      'app.asar.unpacked/node_modules/sherpa-onnx-darwin-arm64/encoder.int8.onnx',
      'node_modules/sherpa-onnx-node/node_modules/sharp/index.js',
      'node_modules/onnxruntime-node/index.js',
      'out/main/speaker-embedding-host.js',
      'out/main/parakeet-extract-host.js',
      'out/main/whisper-asr-host.js',
      'resources/models/parakeet/encoder.int8.onnx'
    ])('still rejects %s for darwin arm64', (path) => {
      expect(isForbiddenInferencePath(path, arm64)).toBe(true)
    })

    it('admits the win32 x64 runtime only on win32 x64', () => {
      const win = { platform: 'win32', arch: 'x64' }
      expect(isForbiddenInferencePath('node_modules/sherpa-onnx-win-x64/sherpa-onnx.node', win)).toBe(false)
      expect(isForbiddenInferencePath('node_modules/sherpa-onnx-darwin-arm64/sherpa-onnx.node', win)).toBe(true)
      expect(isForbiddenInferencePath('node_modules/sherpa-onnx-win-x64/sherpa-onnx.node', arm64)).toBe(true)
    })

    it('keeps the default (no allowance) gate unchanged', () => {
      expect(isForbiddenInferencePath('out/main/parakeet-asr-host.js')).toBe(true)
      expect(isForbiddenInferencePath('node_modules/sherpa-onnx-node/addon.js')).toBe(true)
    })
  })
})

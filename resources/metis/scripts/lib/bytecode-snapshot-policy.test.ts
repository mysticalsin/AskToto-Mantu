import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ELECTRON_VITE_5_RUN_AS_NODE,
  PLAIN_MAIN_MIN_BYTES,
  assertCodeCacheWillNotWedge,
  isStaleMainBytecodeName,
  leanMainBytecodeProblems,
  mainProcessBytecodeEnabled,
  unsafeMainBytecodeExcludes
} from './bytecode-snapshot-policy.mjs'

const root = join(__dirname, '..', '..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')
const pinnedElectron = JSON.parse(read('package.json')).devDependencies.electron as string

const enabled = (electronVersion: string, universal: boolean) =>
  mainProcessBytecodeEnabled({
    electronVersion,
    universal,
    compiler: ELECTRON_VITE_5_RUN_AS_NODE
  })

describe('Electron 43 main bytecode must not wedge snapshot_deserialize_main', () => {
  it('property: Electron >= 42 never compiles an ELECTRON_RUN_AS_NODE main cache, universal or not', () => {
    const versions = ['42.0.0', '42.3.3', '43.0.0', '43.8.3', '44.1.0']
    for (const electronVersion of versions) {
      for (const universal of [false, true]) {
        expect(enabled(electronVersion, universal), `${electronVersion} universal=${universal}`).toBe(false)
      }
    }
    for (const name of ['index.jsc', 'parakeet-asr-host.jsc', 'meeting-speech-worker.jsc', 'bytecode-loader.cjs']) {
      expect(isStaleMainBytecodeName(name)).toBe(true)
    }
    expect(isStaleMainBytecodeName('index.js')).toBe(false)
    expect(isStaleMainBytecodeName('parakeet-asr-host.js')).toBe(false)
  })

  it('skips bytecode for the pinned Electron lean mac arm64 build even when ASKTOTO_MAC_UNIVERSAL is unset', () => {
    expect(pinnedElectron.startsWith('43.')).toBe(true)
    expect(enabled(pinnedElectron, false)).toBe(false)
    const vite = read('electron.vite.config.ts')
    const lean = read('scripts/check-lean-package.mjs')
    const beforePack = read('scripts/before-pack.mjs')
    expect(vite).toContain('mainProcessBytecodeEnabled')
    expect(vite).toContain('metis-strip-stale-main-bytecode')
    expect(vite).not.toContain('bytecode: !MAC_UNIVERSAL')
    expect(lean).toContain('leanMainBytecodeProblems')
    expect(beforePack).toContain('unsafeMainBytecodeExcludes')
    expect(unsafeMainBytecodeExcludes()).toEqual(['!**/*.jsc', '!**/bytecode-loader.cjs'])
  })

  it('boundary: Electron 41 same-arch still compiles bytecode; 42.0.0 and every universal build do not', () => {
    expect(enabled('41.7.1', false)).toBe(true)
    expect(enabled('41.999.0', false)).toBe(true)
    expect(enabled('41.7.1', true)).toBe(false)
    expect(enabled('42.0.0', false)).toBe(false)
    expect(mainProcessBytecodeEnabled({ electronVersion: '41.7.1', universal: false, compiler: 'other' })).toBe(
      false
    )
    const plain = leanMainBytecodeProblems({
      electronVersion: '43.8.3',
      entries: ['/out/main/index.js', '/out/main/parakeet-asr-host.js'],
      indexBytes: PLAIN_MAIN_MIN_BYTES
    })
    expect(plain).toEqual([])
    const stale = leanMainBytecodeProblems({
      electronVersion: '43.8.3',
      entries: [
        '/out/main/index.js',
        '/out/main/parakeet-asr-host.js',
        '/out/main/parakeet-asr-host.jsc',
        '/out/main/bytecode-loader.cjs'
      ],
      indexBytes: PLAIN_MAIN_MIN_BYTES
    })
    expect(stale.join('\n')).toMatch(/parakeet-asr-host\.jsc/)
    expect(stale.join('\n')).toMatch(/bytecode-loader\.cjs/)
    const stub = leanMainBytecodeProblems({
      electronVersion: '43.8.3',
      entries: ['/out/main/index.js', '/out/main/parakeet-asr-host.js'],
      indexBytes: PLAIN_MAIN_MIN_BYTES - 1
    })
    expect(stub.join('\n')).toMatch(/loader stub/)
    const legacy = leanMainBytecodeProblems({
      electronVersion: '41.7.1',
      entries: ['/out/main/parakeet-asr-host.js'],
      indexBytes: 80
    })
    expect(legacy.join('\n')).toMatch(/parakeet-asr-host\.jsc/)
    expect(legacy.join('\n')).toMatch(/bytecode-loader\.cjs/)
  })

  it('timeout: a foreign Electron 43 cache is refused without entering vm.Script', () => {
    const cache = Buffer.alloc(64)
    // ELECTRON_RUN_AS_NODE checksum published for the Electron 42 / V8 14.8 mismatch.
    cache.writeUInt32LE(0xc7970134, 16)
    const started = Date.now()
    expect(() =>
      assertCodeCacheWillNotWedge({
        electronVersion: '43.8.3',
        cache,
        runningChecksum: 0x99ddc0a2,
        compile: () => {
          const gate = new Int32Array(new SharedArrayBuffer(4))
          Atomics.wait(gate, 0, 0, 30_000)
          return 'compiled'
        }
      })
    ).toThrow(/snapshot_deserialize_main/)
    expect(Date.now() - started).toBeLessThan(200)
  })
})

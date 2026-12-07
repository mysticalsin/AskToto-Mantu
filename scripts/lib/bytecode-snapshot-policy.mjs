/**
 * Electron 43 boots the main process from an embedded Node startup snapshot
 * (`node::PrincipalRealm::snapshot_deserialize_main`). electron-vite 5.0.0 compiles
 * main-process V8 code caches with `ELECTRON_RUN_AS_NODE` and loads them through
 * `vm.Script` after patching only the flag hash at header offset 12. From Electron 42
 * (V8 14.8) the snapshot checksum at offset 16 differs between that Node-mode compiler
 * and the browser process. Deserializing the cache then wedges inside
 * `snapshot_deserialize_main`: the DevTools port stays in LISTEN, `/json/version` and
 * `/json/list` write 0 bytes, and no BrowserWindow is ordered in (CG windows stay 0).
 *
 * electron-vite 5 has no compiler that runs inside the real main process. Bytecode stays
 * available only where that checksum still matches (Electron 41, same architecture).
 * Universal packages stay plain JS for the older per-architecture reason (MQA-207).
 */

export const ELECTRON_VITE_5_RUN_AS_NODE = 'electron-vite-5-run-as-node'

/** Header field electron-vite 5 does not rewrite. V8 14.8+ treats a mismatch as a bad snapshot. */
export const CODE_CACHE_SNAPSHOT_CHECKSUM_OFFSET = 16

/** A loader stub is a few dozen bytes. A real main bundle is far larger (MQA-240). */
export const PLAIN_MAIN_MIN_BYTES = 50_000

const HOST_BYTECODE_FILES = ['parakeet-asr-host.js', 'parakeet-asr-host.jsc', 'bytecode-loader.cjs']

export function electronMajor(version) {
  const major = Number.parseInt(String(version ?? '').split('.')[0] ?? '', 10)
  return Number.isFinite(major) ? major : NaN
}

/** True only when an ELECTRON_RUN_AS_NODE code cache can be deserialized by the main process. */
export function snapshotChecksumCompatible(electronVersion) {
  const major = electronMajor(electronVersion)
  return major > 0 && major < 42
}

/**
 * Whether `electron.vite.config.ts` may set `build.bytecode`.
 * `universal` is the macOS fat-binary case (MQA-207): one cache cannot feed both slices.
 */
export function mainProcessBytecodeEnabled({ electronVersion, universal, compiler }) {
  if (universal) return false
  if (compiler !== ELECTRON_VITE_5_RUN_AS_NODE) return false
  return snapshotChecksumCompatible(electronVersion)
}

export function isStaleMainBytecodeName(name) {
  const base = String(name).replace(/\\/g, '/').split('/').pop()
  return base.endsWith('.jsc') || base === 'bytecode-loader.cjs'
}

/** Patterns electron-builder must apply when bytecode is off, so a dirty `out/` cannot ship the cache. */
export function unsafeMainBytecodeExcludes() {
  return ['!**/*.jsc', '!**/bytecode-loader.cjs']
}

function mainEntry(entry) {
  return String(entry)
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
}

/**
 * Refuse a V8 code cache before `vm.Script` / `vm.compileFunction`.
 * On Electron >= 42 the constructor itself is what wedges, so this must not call `compile`
 * for a cache this process did not produce. `compile` is only reached when the checksum matches
 * an Electron 41 main process.
 */
export function assertCodeCacheWillNotWedge({ electronVersion, cache, runningChecksum, compile }) {
  if (!snapshotChecksumCompatible(electronVersion)) {
    throw new Error(
      `Refusing V8 code cache on Electron ${electronVersion}: snapshot_deserialize_main wedges when the cache was built with ELECTRON_RUN_AS_NODE`
    )
  }
  if (!cache || typeof cache.length !== 'number' || cache.length < CODE_CACHE_SNAPSHOT_CHECKSUM_OFFSET + 4) {
    throw new Error('Refusing V8 code cache: snapshot checksum is missing')
  }
  const found = cache.readUInt32LE(CODE_CACHE_SNAPSHOT_CHECKSUM_OFFSET)
  if (found !== runningChecksum) {
    throw new Error(
      `Refusing V8 code cache: snapshot checksum ${found} does not match this process (${runningChecksum})`
    )
  }
  return compile(cache)
}

/**
 * Problems in a lean app.asar's `out/main` listing. Empty means the package can boot.
 * `entries` are asar paths. `indexBytes` is the packaged `out/main/index.js` size.
 */
export function leanMainBytecodeProblems({ electronVersion, entries, indexBytes, universal = false }) {
  const enabled = mainProcessBytecodeEnabled({
    electronVersion,
    universal,
    compiler: ELECTRON_VITE_5_RUN_AS_NODE
  })
  const main = (entries ?? []).map(mainEntry).filter((entry) => entry.startsWith('out/main/'))
  const problems = []
  if (!enabled) {
    const jsc = main.filter((entry) => entry.endsWith('.jsc'))
    if (jsc.length) {
      problems.push(
        `lean main ships V8 bytecode that wedges snapshot_deserialize_main: ${jsc.join(', ')}`
      )
    }
    if (main.some((entry) => entry.endsWith('bytecode-loader.cjs'))) {
      problems.push('lean main ships bytecode-loader.cjs, which deserializes that cache with vm.Script')
    }
    if (!main.some((entry) => entry.endsWith('parakeet-asr-host.js'))) {
      problems.push('lean main is missing plain out/main/parakeet-asr-host.js')
    }
    if (!(typeof indexBytes === 'number' && indexBytes >= PLAIN_MAIN_MIN_BYTES)) {
      problems.push(
        `out/main/index.js is ${indexBytes} bytes; a loader stub is not a bootable main bundle (need >= ${PLAIN_MAIN_MIN_BYTES})`
      )
    }
    return problems
  }
  for (const name of HOST_BYTECODE_FILES) {
    if (!main.some((entry) => entry.endsWith(`out/main/${name}`))) {
      problems.push(`The lean package is missing its on-device speech host file out/main/${name}`)
    }
  }
  return problems
}

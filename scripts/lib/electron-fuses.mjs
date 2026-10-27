// electron-fuses.mjs — the Electron fuse policy Métis ships, and a reader for the fuse wire inside a
// packaged Electron binary (SEC-T H3).
//
// Electron stores its fuses as a short byte string ("the fuse wire") right after a fixed sentinel inside the
// Electron Framework binary (macOS) or the main .exe (Windows): sentinel, version byte, length byte, then one
// state byte per fuse ('1' enabled, '0' disabled, 'r' removed). electron-builder flips them at pack time from
// `electronFuses` in electron-builder.yml (immediately before signing, i.e. AFTER the afterPack hook), so the
// only honest check is one that reads the finished package. This module is pure: no process is spawned.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** Fixed marker @electron/fuses (and Electron itself) use to locate the wire. */
export const FUSE_SENTINEL = 'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX'
const STATE_ENABLED = 0x31 // '1'
const STATE_DISABLED = 0x30 // '0'
const SUPPORTED_VERSION = 1

/**
 * Wire index -> required state. Indices are @electron/fuses' FuseV1Options. Keep in step with `electronFuses`
 * in electron-builder.yml (scripts/lib/electron-fuses.test.ts pins both).
 *
 * RunAsNode is OFF: the managed Claude/Codex/Dust CLIs and the managed `npm install` run on the vendored
 * managed Node (src/main/managed-node.ts), never on the app binary with ELECTRON_RUN_AS_NODE=1.
 */
export const FUSE_POLICY = {
  0: { name: 'RunAsNode', enabled: false },
  1: { name: 'EnableCookieEncryption', enabled: true },
  2: { name: 'EnableNodeOptionsEnvironmentVariable', enabled: false },
  3: { name: 'EnableNodeCliInspectArguments', enabled: false },
  4: { name: 'EnableEmbeddedAsarIntegrityValidation', enabled: true },
  5: { name: 'OnlyLoadAppFromAsar', enabled: true }
}
const REQUIRED_WIRE_LENGTH = Math.max(...Object.keys(FUSE_POLICY).map(Number)) + 1

/** Every fuse wire found in `buffer` (a universal binary carries one per slice). */
export function parseFuseWires(buffer) {
  const sentinel = Buffer.from(FUSE_SENTINEL)
  const wires = []
  let from = 0
  for (;;) {
    const at = buffer.indexOf(sentinel, from)
    if (at === -1) break
    const head = at + sentinel.length
    from = head
    if (head + 2 > buffer.length) {
      wires.push({ offset: at, version: null, states: Buffer.alloc(0), truncated: true })
      continue
    }
    const version = buffer[head]
    const length = buffer[head + 1]
    wires.push({ offset: at, version, states: buffer.subarray(head + 2, head + 2 + length), truncated: false })
  }
  return wires
}

/**
 * A COPY of an Electron binary with one fuse switched on, for test drivers that need a Node inspector (Playwright's
 * `_electron.launch` passes `--inspect` and waits for the debugger banner, which a binary with
 * EnableNodeCliInspectArguments off never prints). The shipped binary keeps its policy: callers must write the result
 * to a throwaway copy, never back over the package. Fails closed: every wire must carry the fuse as '0' or '1'.
 */
export function withFuseEnabled(buffer, index) {
  const wires = parseFuseWires(buffer)
  if (wires.length === 0) throw new Error('no fuse wire sentinel found: cannot enable a fuse')
  const out = Buffer.from(buffer)
  for (const wire of wires) {
    const at = wire.offset + FUSE_SENTINEL.length + 2 + index
    if (wire.truncated || wire.version !== SUPPORTED_VERSION || index >= wire.states.length) {
      throw new Error(`fuse wire at ${wire.offset} cannot carry fuse ${index}`)
    }
    if (out[at] !== STATE_ENABLED && out[at] !== STATE_DISABLED) {
      throw new Error(`fuse ${index} at ${wire.offset} is removed or unreadable`)
    }
    out[at] = STATE_ENABLED
  }
  return out
}

/** Human-readable problems with `wires`; an empty list means every wire matches FUSE_POLICY. Fails closed. */
export function verifyFuseWires(wires) {
  if (wires.length === 0) return ['no fuse wire sentinel found: cannot prove any fuse is set']
  const problems = []
  wires.forEach((wire, slice) => {
    const where = wires.length > 1 ? `fuse wire ${slice + 1}/${wires.length}` : 'fuse wire'
    if (wire.truncated || wire.version !== SUPPORTED_VERSION) {
      problems.push(
        `${where}: unsupported fuse wire version ${wire.version ?? 'unreadable'} (expected ${SUPPORTED_VERSION})`
      )
      return
    }
    if (wire.states.length < REQUIRED_WIRE_LENGTH) {
      problems.push(`${where}: wire is too short (${wire.states.length} fuses, policy covers ${REQUIRED_WIRE_LENGTH})`)
      return
    }
    for (const [index, rule] of Object.entries(FUSE_POLICY)) {
      const state = wire.states[Number(index)]
      const want = rule.enabled ? STATE_ENABLED : STATE_DISABLED
      if (state !== want) {
        const got =
          state === STATE_ENABLED ? 'enabled' : state === STATE_DISABLED ? 'disabled' : `0x${state.toString(16)}`
        problems.push(`${where}: ${rule.name} is ${got}, must be ${rule.enabled ? 'enabled' : 'disabled'}`)
      }
    }
  })
  return problems
}

function listDirectories(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory())
  } catch {
    return []
  }
}

function frameworkBinariesOf(appDir) {
  const frameworks = join(appDir, 'Contents', 'Frameworks', 'Electron Framework.framework')
  const found = []
  const versions = join(frameworks, 'Versions')
  for (const version of listDirectories(versions)) {
    const binary = join(versions, version.name, 'Electron Framework')
    if (existsSync(binary) && statSync(binary).isFile()) found.push(binary)
  }
  return found
}

/**
 * The binaries that carry the fuse wire under `target`: the Electron Framework of every .app found within two
 * levels (macOS), or the top-level executables of an unpacked Windows app. `target` may be the .app itself.
 */
export function findFuseBinaries(target) {
  const found = []
  if (target.endsWith('.app')) return frameworkBinariesOf(target)
  const apps = []
  const scan = (dir, depth) => {
    for (const entry of listDirectories(dir)) {
      const full = join(dir, entry.name)
      if (entry.name.endsWith('.app')) apps.push(full)
      else if (depth < 2) scan(full, depth + 1)
    }
  }
  scan(target, 0)
  for (const app of apps) found.push(...frameworkBinariesOf(app))
  // Windows: the unpacked app's own executable, either `target` itself or its `*-unpacked` child (the lean
  // output directory holds installers next to win-unpacked, whose .exe files are not Electron binaries).
  const unpackedDirs = /-unpacked[\\/]?$/.test(target)
    ? [target]
    : listDirectories(target)
        .filter((d) => d.name.endsWith('-unpacked'))
        .map((d) => join(target, d.name))
  for (const dir of unpackedDirs) {
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isFile() && /\.exe$/i.test(entry.name) && !/^(uninstall|elevate)/i.test(entry.name)) {
          found.push(join(dir, entry.name))
        }
      }
    } catch {
      /* not a directory */
    }
  }
  return found
}

/** Reads every fuse-carrying binary under `target`; throws if there is none to read. */
export function checkPackagedFuses(target) {
  const binaries = findFuseBinaries(target)
  if (binaries.length === 0) throw new Error(`no Electron binary with a fuse wire found under ${target}`)
  const problems = []
  for (const binary of binaries) {
    for (const problem of verifyFuseWires(parseFuseWires(readFileSync(binary)))) {
      problems.push(`${binary}: ${problem}`)
    }
  }
  return { binaries: binaries.length, problems }
}

// inspectable-copy.mjs — a throwaway COPY of a packaged Electron app whose only difference from the shipped
// package is one fuse byte per fuse wire: EnableNodeCliInspectArguments switched on.
//
// Why: the shipped package keeps EnableNodeCliInspectArguments OFF (scripts/lib/electron-fuses.mjs FUSE_POLICY),
// so `--inspect` is ignored on the shipped binary. Playwright's `_electron.launch` waits for the debugger banner
// and times out; harnesses that read the main process through the Node inspector (`--inspect=127.0.0.1:<port>`)
// never get an endpoint. Those harnesses drive this copy. The shipped package is only ever READ: the policy
// check, the copy source and the byte comparison all leave it untouched, and the shipped fuse policy does not
// change. Checks that measure the shipped files themselves (Defender scan, installer sha, DPAPI key files,
// orphan census by image name) must keep pointing at the shipped path.
//
// Input: a Windows `X.exe`, the directory holding it, or a macOS `.app` bundle (or its binary inside
// Contents/MacOS). Output: { exe, dir, cleanup, ... } — `dir` is the copied app root (Windows: the folder with
// the exe; macOS: the .app), `exe` the copied launch binary.
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { FUSE_POLICY, findFuseBinaries, parseFuseWires, verifyFuseWires, withFuseEnabled } from './electron-fuses.mjs'

/** The fuse index of EnableNodeCliInspectArguments in the wire, looked up by name so the policy stays the single source. */
export const INSPECT_FUSE_INDEX = Number(
  Object.keys(FUSE_POLICY).find((index) => FUSE_POLICY[index].name === 'EnableNodeCliInspectArguments')
)

/** What a report records about the driven app, so the evidence says exactly what was launched. */
export const DRIVEN_APP_LABEL = 'inspectable copy, 1 fuse byte'

function isDirectory(path) {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** Resolve the shipped app root and launch binary from an exe, a directory or a .app bundle. */
export function resolveShippedApp(appPathOrDir, platform = process.platform) {
  if (platform === 'darwin') {
    const marker = appPathOrDir.indexOf('.app')
    if (marker === -1) throw new Error(`not a macOS .app bundle or a binary inside one: ${appPathOrDir}`)
    const dir = appPathOrDir.slice(0, marker + 4)
    if (!isDirectory(dir)) throw new Error(`no such app bundle: ${dir}`)
    const exe = join(dir, 'Contents', 'MacOS', basename(dir, '.app'))
    if (!existsSync(exe)) throw new Error(`no launch binary at ${exe}`)
    return { dir, exe }
  }
  if (isDirectory(appPathOrDir)) {
    const candidates = readdirSync(appPathOrDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.exe$/i.test(entry.name) && !/^(uninstall|elevate)/i.test(entry.name))
      .map((entry) => join(appPathOrDir, entry.name))
    if (candidates.length !== 1) {
      throw new Error(`expected exactly one launch .exe in ${appPathOrDir}, found ${candidates.length}`)
    }
    return { dir: appPathOrDir, exe: candidates[0] }
  }
  if (!existsSync(appPathOrDir)) throw new Error(`no such executable: ${appPathOrDir}`)
  return { dir: dirname(appPathOrDir), exe: appPathOrDir }
}

/** The binaries (absolute, in the shipped tree) that carry the fuse wire for this app. */
function fuseBinariesOf({ dir, exe }, platform) {
  // Windows: the exe itself is the Electron binary. An installed directory is not named `*-unpacked`, which is what
  // findFuseBinaries keys on, so the launch exe is named directly. macOS: the Electron Framework binary of the bundle.
  return platform === 'darwin' ? findFuseBinaries(dir) : [exe]
}

/** Policy problems of the shipped package, `[]` when it matches FUSE_POLICY on every fuse wire. */
export function shippedPolicyProblems(binaries) {
  const problems = []
  for (const binary of binaries) {
    for (const problem of verifyFuseWires(parseFuseWires(readFileSync(binary)))) problems.push(`${binary}: ${problem}`)
  }
  if (binaries.length === 0) problems.push('no Electron binary with a fuse wire was found')
  return problems
}

function countDifferingBytes(a, b) {
  if (a.length !== b.length) throw new Error('the copy differs in length from the shipped binary')
  let changed = 0
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) changed += 1
  return changed
}

/**
 * Copy the packaged app and enable only the inspector fuse on the copy.
 *
 * @param {string} appPathOrDir shipped `X.exe`, its directory, or a `.app`
 * @param {{ parentDir?: string, prefix?: string, platform?: string, run?: typeof execFileSync, log?: (line: string) => void }} [options]
 *   `parentDir` is where the copy goes (default: the OS temp dir). Pass a sibling of the install, or a folder inside
 *   the user profile under test, when the path property of the install matters to the check being driven.
 * @returns {{ exe: string, dir: string, workDir: string, shippedExe: string, shippedDir: string, changedBytes: number,
 *   wires: number, description: string, cleanup: () => boolean }}
 */
export function prepareInspectableCopy(appPathOrDir, options = {}) {
  const {
    parentDir = tmpdir(),
    prefix = 'metis-inspectable-',
    platform = process.platform,
    run = execFileSync
  } = options
  const shipped = resolveShippedApp(appPathOrDir, platform)
  const shippedBinaries = fuseBinariesOf(shipped, platform)

  // 1. The shipped package must match the policy before anything is copied; a package that already deviates
  //    (an inspector fuse that is on, a removed fuse, no wire) is a product failure, not something to paper over.
  const problems = shippedPolicyProblems(shippedBinaries)
  if (problems.length > 0) {
    throw new Error(`the shipped package does not match the fuse policy:\n  ${problems.join('\n  ')}`)
  }

  // 2. Copy the whole app into a fresh work folder. macOS bundles are copied with ditto (symlinks, modes, xattrs).
  mkdirSync(parentDir, { recursive: true })
  const workDir = mkdtempSync(join(parentDir, prefix))
  const dir = join(workDir, basename(shipped.dir))
  const cleanup = () => {
    try {
      rmSync(workDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
    } catch {
      return !existsSync(workDir)
    }
    return !existsSync(workDir)
  }
  try {
    if (platform === 'darwin') run('ditto', [shipped.dir, dir])
    else cpSync(shipped.dir, dir, { recursive: true, verbatimSymlinks: true })

    // 3. Flip the inspector fuse on every wire of the copy and prove that nothing else changed.
    let changedBytes = 0
    let wires = 0
    for (const binary of shippedBinaries) {
      const target = join(dir, relative(shipped.dir, binary))
      const shippedBytes = readFileSync(binary)
      const flipped = withFuseEnabled(shippedBytes, INSPECT_FUSE_INDEX)
      const expected = parseFuseWires(shippedBytes).length
      const changed = countDifferingBytes(shippedBytes, flipped)
      if (changed !== expected) {
        throw new Error(`expected the copy of ${binary} to differ by ${expected} fuse byte(s), got ${changed}`)
      }
      const mode = statSync(target).mode
      // The copy's file must be its own inode. A hard link (or any copier that shares storage) would make an
      // in-place write change the SHIPPED binary too, and invalidate its code signature. Replace the file instead
      // of writing through it: unlink drops only this directory entry and leaves the shipped inode untouched.
      unlinkSync(target)
      writeFileSync(target, flipped)
      chmodSync(target, mode & 0o7777)
      changedBytes += changed
      wires += expected
      // The bytes on disk are the bytes asserted, and the copy now differs from the shipped file by exactly that.
      if (countDifferingBytes(shippedBytes, readFileSync(target)) !== expected) {
        throw new Error(`the written copy of ${binary} does not differ by exactly ${expected} byte(s)`)
      }
    }

    // 4. macOS: editing a Mach-O invalidates its code signature and the kernel refuses to run it. Re-sign the COPY
    //    ad hoc (never the shipped bundle). Entitlements are preserved so a sandboxed candidate stays sandboxed.
    if (platform === 'darwin') {
      run('codesign', ['--force', '--deep', '--sign', '-', '--preserve-metadata=identifier,entitlements,flags', dir])
    }

    const exe = join(dir, relative(shipped.dir, shipped.exe))
    return {
      exe,
      dir,
      workDir,
      shippedExe: shipped.exe,
      shippedDir: shipped.dir,
      changedBytes,
      wires,
      description: changedBytes === 1 ? DRIVEN_APP_LABEL : `inspectable copy, ${changedBytes} fuse bytes`,
      cleanup
    }
  } catch (error) {
    cleanup()
    throw error
  }
}

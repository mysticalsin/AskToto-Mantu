/**
 * cli-bin-candidates.ts — async discovery of global Node/npm/package-manager CLI binaries
 * missed by a packaged GUI Electron app's stripped PATH (nvm, fnm, volta, asdf, mise, pnpm,
 * bun, yarn, custom ~/.npmrc prefix, and Windows NVM/Volta/pnpm).
 *
 * Uses node:fs/promises exclusively (zero sync fs calls, zero shell spawns).
 */
import { readdir, readFile } from 'node:fs/promises'
import { join, posix } from 'node:path'

function parseSemverTuple(name: string): [number, number, number] {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(name)
  if (!m) return [0, 0, 0]
  return [Number(m[1] ?? 0), Number(m[2] ?? 0), Number(m[3] ?? 0)]
}

function compareSemverDesc(a: string, b: string): number {
  const av = parseSemverTuple(a)
  const bv = parseSemverTuple(b)
  for (let i = 0; i < 3; i++) {
    if (av[i] !== bv[i]) return bv[i] - av[i]
  }
  return b.localeCompare(a)
}

async function listVersionDirsDesc(root: string): Promise<string[]> {
  try {
    const entries = await readdir(root)
    return entries.filter((name) => name && !name.startsWith('.')).sort(compareSemverDesc)
  } catch {
    return []
  }
}

/** `joinPath` expands `~/`: the posix list passes posix.join so the prefix matches the rest of its paths. */
async function readNpmrcPrefix(
  npmrcPath: string,
  home: string,
  joinPath: (...parts: string[]) => string = join
): Promise<string | null> {
  try {
    const raw = await readFile(npmrcPath, 'utf8')
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue
      const match = /^prefix\s*=\s*(.+)$/i.exec(trimmed)
      if (!match) continue
      let value = match[1].trim()
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1).trim()
      }
      if (!value) continue
      if (value === '~') return home || null
      if (value.startsWith('~/') || value.startsWith('~\\')) return home ? joinPath(home, value.slice(2)) : null
      return value
    }
  } catch {
    /* no .npmrc or unreadable */
  }
  return null
}

/**
 * Extra POSIX global-bin paths for CLIs installed via `npm install -g` (e.g. `@dust-tt/dust-cli`)
 * under nvm, fnm, volta, asdf, mise, nodenv, n, pnpm, bun, yarn, or a custom `~/.npmrc` prefix.
 */
export async function extraPosixNodeBinCandidates(
  bin: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<string[]> {
  const home = env.HOME ?? ''
  const out: string[] = []
  const seen = new Set<string>()
  const add = (candidate: string): void => {
    if (!candidate || seen.has(candidate)) return
    seen.add(candidate)
    out.push(candidate)
  }

  if (home) {
    // Direct shims and standard user-global bin folders
    add(posix.join(home, '.volta', 'bin', bin))
    add(posix.join(home, '.asdf', 'shims', bin))
    // nodenv and n put their folder on the path in the terminal's own start file, which the login shell does not read.
    add(posix.join(home, '.nodenv', 'shims', bin))
    add(posix.join(home, 'n', 'bin', bin))
    add(posix.join(home, '.local', 'share', 'mise', 'shims', bin))
    add(posix.join(home, '.npm-global', 'bin', bin))
    add(posix.join(home, '.npm', 'bin', bin))
    add(posix.join(home, '.yarn', 'bin', bin))
    add(posix.join(home, '.bun', 'bin', bin))
    add(posix.join(home, 'Library', 'pnpm', bin))
    add(posix.join(home, '.local', 'share', 'pnpm', bin))

    const npmrcPrefix = await readNpmrcPrefix(posix.join(home, '.npmrc'), home, posix.join)
    if (npmrcPrefix) add(posix.join(npmrcPrefix, 'bin', bin))

    // nvm: ~/.nvm/versions/node/<ver>/bin/<bin> (newest Node first)
    const nvmRoot = env.NVM_DIR
      ? posix.join(env.NVM_DIR, 'versions', 'node')
      : posix.join(home, '.nvm', 'versions', 'node')
    for (const ver of await listVersionDirsDesc(nvmRoot)) {
      add(posix.join(nvmRoot, ver, 'bin', bin))
    }

    // fnm: macOS Application Support, ~/.fnm, and ~/.local/share/fnm
    for (const fnmBase of [
      posix.join(home, 'Library', 'Application Support', 'fnm', 'node-versions'),
      posix.join(home, '.fnm', 'node-versions'),
      posix.join(home, '.local', 'share', 'fnm', 'node-versions')
    ]) {
      for (const ver of await listVersionDirsDesc(fnmBase)) {
        add(posix.join(fnmBase, ver, 'installation', 'bin', bin))
      }
    }
  }

  add(`/opt/local/bin/${bin}`)
  return out
}

/**
 * Extra Windows global-bin paths for CLIs installed via `npm install -g` under nvm-windows,
 * Volta, pnpm, custom `%USERPROFILE%\.npmrc` prefix, or Program Files nodejs.
 */
export async function extraWindowsNodeBinCandidates(
  bin: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<string[]> {
  const home = env.USERPROFILE || env.HOME || ''
  const appData = env.APPDATA || ''
  const local = env.LOCALAPPDATA || ''
  const nvmSymlink = env.NVM_SYMLINK || ''
  const nvmHome = env.NVM_HOME || ''
  const programFiles = env.ProgramFiles || env.PROGRAMFILES || ''
  const out: string[] = []
  const seen = new Set<string>()
  const addPair = (dir: string): void => {
    if (!dir) return
    for (const ext of ['.cmd', '.exe']) {
      const candidate = join(dir, `${bin}${ext}`)
      if (!seen.has(candidate)) {
        seen.add(candidate)
        out.push(candidate)
      }
    }
  }

  if (nvmSymlink) addPair(nvmSymlink)
  if (local) {
    addPair(join(local, 'Volta', 'bin'))
    addPair(join(local, 'pnpm'))
    addPair(join(local, 'Programs', 'nodejs'))
  }
  if (home) {
    addPair(join(home, 'scoop', 'shims'))
    addPair(join(home, '.npm-global'))
    addPair(join(home, '.npm-global', 'bin'))
    const npmrcPrefix = await readNpmrcPrefix(join(home, '.npmrc'), home)
    if (npmrcPrefix) {
      addPair(npmrcPrefix)
      addPair(join(npmrcPrefix, 'bin'))
    }
  }
  if (nvmHome) {
    for (const ver of await listVersionDirsDesc(nvmHome)) addPair(join(nvmHome, ver))
  }
  if (appData) {
    const fnmRoot = join(appData, 'fnm', 'node-versions')
    for (const ver of await listVersionDirsDesc(fnmRoot)) addPair(join(fnmRoot, ver, 'installation'))
  }
  if (programFiles) addPair(join(programFiles, 'nodejs'))
  return out
}

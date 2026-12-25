import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { computeOkfOrganizerInputHash, okfOrganizerUpToDate } from './build-okf-organizer.mjs'
import { computeIntelligenceInputHash, intelligenceBundleUpToDate } from './ensure-intelligence-bundle.mjs'
import { makeTrayIcons } from './make-tray-icons.mjs'

const REPO = join(__dirname, '..')

describe('Mac and Windows build layer caching', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('invalidates the Intelligence bundle hash only when intelligence inputs change', () => {
    const root = mkdtempSync(join(tmpdir(), 'metis-intel-cache-'))
    dirs.push(root)
    mkdirSync(join(root, 'src'), { recursive: true })
    mkdirSync(join(root, 'dist'), { recursive: true })
    writeFileSync(join(root, 'index.html'), '<html></html>')
    writeFileSync(join(root, 'src', 'App.tsx'), 'export const App = () => 1')
    writeFileSync(join(root, 'dist', 'index.html'), '<html>built</html>')

    const hash1 = computeIntelligenceInputHash(root)
    expect(intelligenceBundleUpToDate(root).upToDate).toBe(false)

    writeFileSync(join(root, '.dist-build-hash'), `${hash1}\n`)
    expect(intelligenceBundleUpToDate(root)).toEqual({ upToDate: true, hash: hash1 })

    // Editing a dist file or unrelated dotfile does not invalidate the input hash
    writeFileSync(join(root, '.unrelated'), 'ignored')
    expect(intelligenceBundleUpToDate(root).upToDate).toBe(true)

    // Editing a source file immediately invalidates the cache
    writeFileSync(join(root, 'src', 'App.tsx'), 'export const App = () => 2')
    const afterEdit = intelligenceBundleUpToDate(root)
    expect(afterEdit.upToDate).toBe(false)
    expect(afterEdit.hash).not.toBe(hash1)
  })

  it('builds the Intelligence bundle again when code it shares with the app changes', () => {
    const repo = mkdtempSync(join(tmpdir(), 'metis-intel-shared-'))
    dirs.push(repo)
    const root = join(repo, 'intelligence')
    const shared = join(repo, 'src', 'shared')
    for (const dir of [join(root, 'dist'), shared]) mkdirSync(dir, { recursive: true })
    writeFileSync(join(root, 'dist', 'index.html'), '<html>built</html>')
    writeFileSync(join(shared, 'labels.ts'), "export const LABEL = 'old'")
    writeFileSync(join(root, '.dist-build-hash'), computeIntelligenceInputHash(root))
    expect(intelligenceBundleUpToDate(root).upToDate).toBe(true)

    writeFileSync(join(shared, 'labels.ts'), "export const LABEL = 'new'")
    expect(intelligenceBundleUpToDate(root).upToDate).toBe(false)
  })

  it('watches every folder the Intelligence dashboard takes code from', () => {
    const root = join(REPO, 'intelligence', 'src')
    const outside = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      .flatMap((file) =>
        [...readFileSync(join(root, file), 'utf8').matchAll(/(?:from|import)\s*\(?\s*['"](\.\.?\/[^'"]+)['"]/g)].map(
          (hit) => relative(REPO, join(dirname(join(root, file)), hit[1])).replace(/\\/g, '/')
        )
      )
      .filter((path) => !path.startsWith('intelligence/'))
    expect(outside.length).toBeGreaterThan(0)
    expect(outside.filter((path) => !path.startsWith('src/shared/'))).toEqual([])

    const keys =
      readFileSync(join(REPO, '.github/workflows/build.yml'), 'utf8').match(/key: intelligence-dist-.*/g) ?? []
    expect(keys.length).toBeGreaterThan(0)
    for (const key of keys) expect(key).toContain("'src/shared/**'")
  })

  it('skips re-encoding tray icons and preserves mtime when build/icon.png is unchanged', () => {
    const root = mkdtempSync(join(tmpdir(), 'metis-tray-cache-'))
    dirs.push(root)
    const outDir = join(root, 'tray')
    const iconPath = join(REPO, 'build', 'icon.png')

    const first = makeTrayIcons(iconPath, outDir)
    const mtime1 = statSync(first[0]).mtimeMs
    const second = makeTrayIcons(iconPath, outDir)
    const mtime2 = statSync(second[0]).mtimeMs
    expect(second).toEqual(first)
    expect(mtime2).toBe(mtime1)
    // Cache stamp must live outside build/tray so extraResources never ships it
    expect(statSync(join(root, '.tray-icons.sha256')).size).toBeGreaterThan(10)
  })

  it('keeps independent cache layers in build and release workflows', () => {
    const build = readFileSync(join(REPO, '.github/workflows/build.yml'), 'utf8')
    const release = readFileSync(join(REPO, '.github/workflows/release.yml'), 'utf8')

    for (const wf of [build, release]) {
      expect(wf).toContain('key: runtime-asr-ort-')
      expect(wf).toContain('key: runtime-llama-')
      expect(wf).toContain('key: runtime-local-llm-')
      expect(wf).toContain('key: ocr-core-prebuilt-darwin-universal-')
      expect(wf).toContain('key: ocr-core-prebuilt-win32-x64-')
      expect(wf).not.toContain('key: runtime-assets-')
    }
  })

  it('invalidates the Rust OKF organizer hash only when native/okf-organizer inputs change', () => {
    const root = mkdtempSync(join(tmpdir(), 'metis-okf-cache-'))
    dirs.push(root)
    const okfDir = join(root, 'native', 'okf-organizer')
    mkdirSync(join(okfDir, 'src'), { recursive: true })
    writeFileSync(join(okfDir, 'Cargo.toml'), '[package]\nname = "okf-organizer"\nversion = "0.1.0"\n')
    writeFileSync(join(okfDir, 'src', 'main.rs'), 'fn main() {}\n')

    const binPath = join(root, 'okf-organizer')
    const stampPath = join(root, '.okf-organizer.sha256')
    writeFileSync(binPath, Buffer.alloc(16_384, 1))

    const hash1 = computeOkfOrganizerInputHash(okfDir, root)
    expect(okfOrganizerUpToDate(okfDir, binPath, stampPath, root).upToDate).toBe(false)

    writeFileSync(stampPath, `${hash1}\n`)
    expect(okfOrganizerUpToDate(okfDir, binPath, stampPath, root)).toEqual({ upToDate: true, hash: hash1 })

    writeFileSync(join(okfDir, 'src', 'main.rs'), 'fn main() { println!("v2"); }\n')
    const afterEdit = okfOrganizerUpToDate(okfDir, binPath, stampPath, root)
    expect(afterEdit.upToDate).toBe(false)
    expect(afterEdit.hash).not.toBe(hash1)
  })

  it('keeps native cache stamps outside packaged resource dirs and enforces authoritative hashes', () => {
    const macHelper = readFileSync(join(REPO, 'scripts/build-mac-helper.mjs'), 'utf8')
    const ocrCore = readFileSync(join(REPO, 'scripts/build-ocr-core.mjs'), 'utf8')
    const electronDist = readFileSync(join(REPO, 'scripts/provision-electron-dist.mjs'), 'utf8')
    const intel = readFileSync(join(REPO, 'scripts/ensure-intelligence-bundle.mjs'), 'utf8')

    expect(macHelper).toContain("join(repoRoot, 'build', '.mac-helper.sha256')")
    expect(macHelper).toContain('savedHash ? savedHash === inputHash : mtimeFresh')
    expect(ocrCore).toContain("join(ROOT, 'build', `.ocr-core-${target}.sha256`)")
    expect(ocrCore).toContain('stageOcrAddon(target,')
    expect(electronDist).toContain("join(REPO_ROOT, 'build', `.electron-shasums-v${version}.txt`)")
    expect(electronDist).toContain('sha256Of(dest) === expected')
    expect(intel).toContain("join(intelligenceRoot, '.deps-lock-hash')")
  })

  it('caches verified layers cleanly and keeps unverified build caches out of release.yml', () => {
    const build = readFileSync(join(REPO, '.github/workflows/build.yml'), 'utf8')
    const release = readFileSync(join(REPO, '.github/workflows/release.yml'), 'utf8')
    const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')) as { scripts: Record<string, string> }

    // Never cache the Electron SHASUMS manifest alongside the Electron zip archives it verifies.
    expect(build).not.toContain('.electron-shasums-v*.txt')
    expect(release).not.toContain('.electron-shasums-v*.txt')

    // build.yml caches stamps, Playwright shell, Rust helpers, and packaging downloads.
    expect(build).toContain('build/.mac-helper.sha256')
    expect(build).toContain('key: playwright-chromium-shell-v1-')
    expect(build).toContain('key: win-helper-v1-')
    expect(build).toContain('key: ontology-engine-v1-')
    expect(build).toContain('key: managed-node-v1-')
    expect(build).toContain('key: electron-dist-darwin-v1-')
    expect(build).toContain('key: electron-builder-tools-v1-')

    // Protected release.yml restores only cryptographically self-verified download caches + test browser.
    expect(release).toContain('key: playwright-chromium-shell-v1-')
    expect(release).toContain('key: managed-node-v1-')
    expect(release).toContain('key: electron-dist-darwin-v1-')
    expect(release).not.toContain('key: electron-builder-tools-v1-')
    expect(release).not.toContain('key: intelligence-dist-')
    expect(release).not.toContain('key: win-helper-v1-')
    expect(release).not.toContain('build/.mac-helper.sha256')

    for (const script of ['predist', 'dist:win', 'dist:win:appx']) {
      expect(pkg.scripts[script], `${script} should reuse ensure-intelligence-bundle.mjs`).toContain(
        'node scripts/ensure-intelligence-bundle.mjs'
      )
      expect(pkg.scripts[script], `${script} must not bypass Intelligence cache`).not.toContain(
        'npm run build:intelligence'
      )
    }
  })
})

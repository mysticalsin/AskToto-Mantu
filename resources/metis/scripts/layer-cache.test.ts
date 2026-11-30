import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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

  it('keeps independent cache layers in lean-candidates, build, and release workflows', () => {
    const lean = readFileSync(join(REPO, '.github/workflows/lean-candidates.yml'), 'utf8')
    const build = readFileSync(join(REPO, '.github/workflows/build.yml'), 'utf8')
    const release = readFileSync(join(REPO, '.github/workflows/release.yml'), 'utf8')

    expect(lean).toContain('id: ffmpeg-cache')
    expect(lean).toContain('id: electron-dist-cache')
    expect(lean).toContain('id: mac-helper-cache')
    expect(lean).toContain('id: managed-node-cache')
    expect(lean).toContain('id: intelligence-dist-cache')
    expect(lean).toContain('id: ocr-core-prebuilt-cache')
    expect(lean).not.toContain('run: npm run build:intelligence')

    for (const wf of [build, release]) {
      expect(wf).toContain('key: runtime-asr-ort-')
      expect(wf).toContain('key: runtime-llama-')
      expect(wf).toContain('key: runtime-local-llm-')
      expect(wf).toContain('key: ocr-core-prebuilt-darwin-universal-')
      expect(wf).toContain('key: ocr-core-prebuilt-win32-x64-')
      expect(wf).not.toContain('key: runtime-assets-')
    }
  })
})

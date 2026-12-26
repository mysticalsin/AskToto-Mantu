import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { countByFile, formatIsBlocking, lintablePaths, regressions } from './lint-ratchet.mjs'

/**
 * lint-ratchet.contract.test.ts — M2-0052. The lint gate lets a changed file keep the diagnostics it already had
 * and fails it the moment it gains one; a new file starts from zero. These tests pin that arithmetic and the
 * wiring (biome.json rules, npm scripts, blocking lint step, format step whose blocking date the script owns).
 */

const root = join(__dirname, '..', '..')
const read = (...parts: string[]): string => readFileSync(join(root, ...parts), 'utf8').replace(/\r\n/g, '\n')

describe('lintablePaths', () => {
  it('keeps source files and drops docs, config and generated output', () => {
    expect(
      lintablePaths([
        'src/a.ts',
        'src/b.tsx',
        'scripts/c.mjs',
        'README.md',
        'package.json',
        'operator/src/spa/client.generated.ts'
      ])
    ).toEqual(['src/a.ts', 'src/b.tsx', 'scripts/c.mjs'])
  })

  it('drops source files outside the roots biome.json lints, so an all-ignored change set is empty', () => {
    expect(lintablePaths(['vitest.config.ts', 'native/tool.js', 'docs/x.mjs'])).toEqual([])
  })

  it('keeps exactly the roots listed in biome.json files.includes', () => {
    const config = JSON.parse(read('biome.json')) as { files: { includes: string[] } }
    const roots = config.files.includes.filter((g) => !g.startsWith('!')).map((g) => g.replace(/\*\*$/, ''))
    expect(lintablePaths(roots.map((r) => `${r}x.ts`))).toHaveLength(roots.length)
  })
})

describe('formatIsBlocking', () => {
  it('is report-only through 2026-10-05 and blocking from 2026-10-06', () => {
    expect(formatIsBlocking(new Date('2026-09-29T12:00:00Z'))).toBe(false)
    expect(formatIsBlocking(new Date('2026-10-05T23:59:59Z'))).toBe(false)
    expect(formatIsBlocking(new Date('2026-10-06T00:00:00Z'))).toBe(true)
    expect(formatIsBlocking(new Date('2027-01-01T00:00:00Z'))).toBe(true)
  })
})

describe('countByFile', () => {
  it('counts diagnostics per file and normalises path separators', () => {
    const report = JSON.stringify({
      diagnostics: [
        { location: { path: { file: 'src/a.ts' } } },
        { location: { path: { file: './src/a.ts' } } },
        { location: { path: { file: 'src\\b.ts' } } },
        { description: 'no location' }
      ]
    })
    expect(countByFile(report)).toEqual({ 'src/a.ts': 2, 'src/b.ts': 1 })
  })

  it('treats a report with no diagnostics as clean', () => {
    expect(countByFile('{"summary":{}}')).toEqual({})
  })
})

describe('regressions', () => {
  it('passes a file that keeps or reduces its baselined diagnostics', () => {
    expect(regressions({ 'a.ts': 3, 'b.ts': 2 }, { 'a.ts': 3, 'b.ts': 1 })).toEqual([])
  })

  it('fails a file that gains a diagnostic over its baseline', () => {
    expect(regressions({ 'a.ts': 3 }, { 'a.ts': 4 })).toEqual([{ file: 'a.ts', base: 3, head: 4 }])
  })

  it('holds a file new on the branch to zero', () => {
    expect(regressions({}, { 'new.ts': 1 })).toEqual([{ file: 'new.ts', base: 0, head: 1 }])
  })
})

describe('wiring', () => {
  it('biome.json enables only correctness lint rules', () => {
    const config = JSON.parse(read('biome.json'))
    expect(config.linter.rules.recommended).toBe(false)
    expect(Object.keys(config.linter.rules).sort()).toEqual(['correctness', 'recommended'])
    expect(new Set(Object.values(config.linter.rules.correctness))).toEqual(new Set(['error']))
  })

  it('exposes the changed-file scripts', () => {
    const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> }
    expect(pkg.scripts['lint:changed']).toBe('node scripts/ci/lint-ratchet.mjs lint')
    expect(pkg.scripts['format:changed']).toBe('node scripts/ci/lint-ratchet.mjs format')
  })

  it('runs lint and format as job-failing steps in build.yml (the script owns the format date)', () => {
    const workflow = read('.github', 'workflows', 'build.yml')
    const start = workflow.indexOf('\n  lint:\n')
    expect(start).toBeGreaterThan(-1)
    const block = workflow.slice(start + 1, workflow.indexOf('\n  security:\n'))
    expect(block).toContain('fetch-depth: 0')
    expect(block).toContain('persist-credentials: false')
    expect(block).toMatch(/- name: Lint ratchet \(changed files\)\n {8}run: npm run lint:changed\n/)
    expect(block).toMatch(/- name: Format check \(changed files\)\n {8}run: npm run format:changed\n/)
    expect(block).not.toContain('continue-on-error')
  })

  it('emits a repair patch only after the original blocking format check fails', () => {
    const workflow = read('.github', 'workflows', 'build.yml')
    const block = workflow.slice(workflow.indexOf('\n  lint:\n'), workflow.indexOf('\n  security:\n'))
    expect(block).toContain('        run: npm run format:changed\n        id: format_check')
    expect(block).toContain("        if: ${{ failure() && steps.format_check.outcome == 'failure' }}")
    expect(block).toContain('        run: node scripts/ci/lint-ratchet.mjs format-patch')
    expect(block.indexOf('npm run format:changed')).toBeLessThan(block.indexOf('lint-ratchet.mjs format-patch'))
    expect(block).not.toContain('continue-on-error')
  })
})

describe('format repair CLI admission', () => {
  it('settles pending stdout before exiting with the original admission failure', () => {
    const scriptPath = join(root, 'scripts', 'ci', 'lint-ratchet.mjs')
    const output = `${'x'.repeat(128 * 1024)}\nCLI_STDOUT_FLUSHED_END\n`
    const entrypoint = `
      process.once('beforeExit', () => process.stdout.write('x'.repeat(128 * 1024) + '\\nCLI_STDOUT_FLUSHED_END\\n'))
      process.argv = [process.execPath, ${JSON.stringify(scriptPath)}, 'format-patch']
      await import(${JSON.stringify(pathToFileURL(scriptPath).href)})
    `
    const run = spawnSync(process.execPath, ['--input-type=module', '--eval', entrypoint], {
      cwd: root,
      env: {
        ...process.env,
        CI: 'false',
        GITHUB_ACTIONS: 'true',
        RUNNER_ENVIRONMENT: 'github-hosted',
        PATH: '',
        Path: ''
      },
      encoding: 'utf8',
      maxBuffer: 1024 * 1024
    })
    expect(run.error).toBeUndefined()
    expect(run.signal).toBeNull()
    expect(run.status).toBe(1)
    expect(run.stderr.trim()).toBe('Format repair is restricted to GitHub-hosted CI.')
    expect(run.stdout).toBe(output)
  })

  it.each([
    { CI: 'false', GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' },
    { CI: 'true', GITHUB_ACTIONS: 'false', RUNNER_ENVIRONMENT: 'github-hosted' },
    { CI: 'true', GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'self-hosted' },
    { CI: 'true', GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: '' }
  ])('refuses before Git or a formatter can run outside the hosted CI boundary: %j', (environment) => {
    // No child tool can be found: a missing admission check must fail this assertion safely.
    const run = spawnSync(process.execPath, [join(root, 'scripts', 'ci', 'lint-ratchet.mjs'), 'format-patch'], {
      cwd: root,
      env: { ...process.env, ...environment, PATH: '', Path: '' },
      encoding: 'utf8'
    })
    expect(run.status).toBe(1)
    expect(run.stdout).toBe('')
    expect(run.stderr.trim()).toBe('Format repair is restricted to GitHub-hosted CI.')
  })
})

const CLEAN = 'export function demo() {\n  return 1\n}\n'
const DIRTY = 'export function demo() {\n  return 1\n  return 2\n}\n'
const FIXTURE_BIOME = `{
  "vcs": { "enabled": false },
  "files": {
    "includes": ["src/**", "scripts/**", "!**/*.generated.*"]
  },
  "linter": { "enabled": true, "rules": { "recommended": false, "correctness": { "noUnreachable": "error" } } }
}
`

function gitIn(cwd: string, args: string[]): string {
  const run = spawnSync('git', ['-c', 'user.name=Ratchet Test', '-c', 'user.email=ratchet@local', ...args], {
    cwd,
    encoding: 'utf8'
  })
  if (run.status !== 0) throw new Error(run.stderr || run.stdout || `git ${args.join(' ')} failed`)
  return run.stdout.trim()
}

function writePackage(pkg: string, scriptSource: string): void {
  mkdirSync(join(pkg, 'scripts', 'ci'), { recursive: true })
  writeFileSync(join(pkg, 'biome.json'), FIXTURE_BIOME)
  writeFileSync(join(pkg, 'scripts', 'ci', 'lint-ratchet.mjs'), scriptSource)
}

function commitAll(repo: string, message: string): string {
  gitIn(repo, ['add', '-A'])
  gitIn(repo, ['commit', '-m', message])
  return gitIn(repo, ['rev-parse', 'HEAD'])
}

function runRatchet(pkg: string, base: string, extraEnv: Record<string, string> = {}) {
  const home = userInfo().homedir
  return spawnSync(process.execPath, [join(pkg, 'scripts', 'ci', 'lint-ratchet.mjs'), 'lint', '--base', base], {
    cwd: pkg,
    encoding: 'utf8',
    env: { ...process.env, HOME: home, USERPROFILE: home, ...extraEnv },
    maxBuffer: 8 * 1024 * 1024
  })
}

// Each test here builds a temporary repo and runs the real ratchet, which starts Biome through npx at the merge base and
// at HEAD. On hosted Windows runners that start-up alone takes about 30 s (the global testTimeout), so these tests
// timed out at random on every branch. They check behaviour, not speed: give them room.
describe('repo-root paths', { timeout: 120_000 }, () => {
  const scriptSource = read('scripts', 'ci', 'lint-ratchet.mjs')

  it('fails a lint violation in a changed resources/metis file', () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'metis-lint-root-')))
    try {
      const pkg = join(repo, 'resources', 'metis')
      writePackage(pkg, scriptSource)
      mkdirSync(join(pkg, 'src'), { recursive: true })
      writeFileSync(join(pkg, 'src', 'kept.mjs'), CLEAN)
      gitIn(repo, ['init', '-b', 'main'])
      const base = commitAll(repo, 'base')
      writeFileSync(join(pkg, 'src', 'kept.mjs'), DIRTY)
      commitAll(repo, 'dirty')
      const run = runRatchet(pkg, base)
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(1)
      expect(run.stderr).toContain('src/kept.mjs: 1 lint diagnostic(s), was 0 at the merge base')
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('keeps a baselined diagnostic on a resources/metis file', () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'metis-lint-base-')))
    try {
      const pkg = join(repo, 'resources', 'metis')
      writePackage(pkg, scriptSource)
      mkdirSync(join(pkg, 'src'), { recursive: true })
      writeFileSync(join(pkg, 'src', 'kept.mjs'), DIRTY)
      gitIn(repo, ['init', '-b', 'main'])
      const base = commitAll(repo, 'base')
      writeFileSync(join(pkg, 'src', 'kept.mjs'), `${DIRTY}export const marker = 1\n`)
      commitAll(repo, 'still dirty')
      const run = runRatchet(pkg, base)
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0)
      expect(run.stdout).toContain('Lint ratchet holds for 1 changed file(s)')
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('still fails a lint violation in package-relative src and scripts files', () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'metis-lint-pkg-')))
    try {
      writePackage(repo, scriptSource)
      mkdirSync(join(repo, 'src'), { recursive: true })
      writeFileSync(join(repo, 'src', 'one.mjs'), CLEAN)
      writeFileSync(join(repo, 'scripts', 'two.mjs'), CLEAN)
      gitIn(repo, ['init', '-b', 'main'])
      const base = commitAll(repo, 'base')
      writeFileSync(join(repo, 'src', 'one.mjs'), DIRTY)
      writeFileSync(join(repo, 'scripts', 'two.mjs'), DIRTY)
      commitAll(repo, 'dirty')
      const run = runRatchet(repo, base)
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(1)
      expect(run.stderr).toContain('src/one.mjs: 1 lint diagnostic(s), was 0 at the merge base')
      expect(run.stderr).toContain('scripts/two.mjs: 1 lint diagnostic(s), was 0 at the merge base')
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('still ignores a changed file outside the lint roots', () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'metis-lint-skip-')))
    try {
      const pkg = join(repo, 'resources', 'metis')
      writePackage(pkg, scriptSource)
      mkdirSync(join(pkg, 'notes'), { recursive: true })
      mkdirSync(join(pkg, 'src'), { recursive: true })
      writeFileSync(join(pkg, 'notes', 'tool.mjs'), CLEAN)
      gitIn(repo, ['init', '-b', 'main'])
      const base = commitAll(repo, 'base')
      writeFileSync(join(pkg, 'notes', 'tool.mjs'), DIRTY)
      writeFileSync(join(pkg, 'src', 'client.generated.mjs'), DIRTY)
      commitAll(repo, 'ignored')
      const run = runRatchet(pkg, base)
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0)
      expect(run.stdout).toContain('No changed lintable files')
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('lints a changed file whose name has a cedilla or tilde, and one whose name has a space', () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'metis-lint-quote-')))
    try {
      const pkg = join(repo, 'resources', 'metis')
      writePackage(pkg, scriptSource)
      mkdirSync(join(pkg, 'src'), { recursive: true })
      writeFileSync(join(pkg, 'src', 'ação.mjs'), CLEAN)
      writeFileSync(join(pkg, 'src', 'my file.mjs'), CLEAN)
      gitIn(repo, ['init', '-b', 'main'])
      gitIn(repo, ['config', 'core.quotePath', 'true'])
      const base = commitAll(repo, 'base')
      writeFileSync(join(pkg, 'src', 'ação.mjs'), DIRTY)
      writeFileSync(join(pkg, 'src', 'my file.mjs'), DIRTY)
      commitAll(repo, 'dirty')
      const run = runRatchet(pkg, base, { GIT_CONFIG_VALUE_0: 'true' })
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(1)
      expect(run.stderr).toContain('src/ação.mjs: 1 lint diagnostic(s), was 0 at the merge base')
      expect(run.stderr).toContain('src/my file.mjs: 1 lint diagnostic(s), was 0 at the merge base')
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('refuses a symlink in the changed list instead of linting through it', () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'metis-lint-link-')))
    try {
      const pkg = join(repo, 'resources', 'metis')
      writePackage(pkg, scriptSource)
      mkdirSync(join(pkg, 'src'), { recursive: true })
      writeFileSync(join(pkg, 'outside.mjs'), DIRTY)
      gitIn(repo, ['init', '-b', 'main'])
      const base = commitAll(repo, 'base')
      symlinkSync('../outside.mjs', join(pkg, 'src', 'link.mjs'))
      commitAll(repo, 'link')
      const run = runRatchet(pkg, base)
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(1)
      expect(run.stderr).toContain('Refusing to lint a symlink: src/link.mjs')
      expect(run.stderr).not.toContain('lint diagnostic')
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('treats a base of --output=x as a ref and fails closed', () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'metis-lint-baseopt-')))
    try {
      const pkg = join(repo, 'resources', 'metis')
      writePackage(pkg, scriptSource)
      gitIn(repo, ['init', '-b', 'main'])
      commitAll(repo, 'base')
      const run = runRatchet(pkg, '--output=x')
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(1)
      expect(run.stderr).toContain('Not a valid object name --output=x')
      expect(run.stdout).not.toContain('Lint ratchet holds')
      expect(run.stdout).not.toContain('No changed lintable files')
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('lints the new path when a file is renamed and gains a diagnostic', () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'metis-lint-rename-')))
    try {
      const pkg = join(repo, 'resources', 'metis')
      writePackage(pkg, scriptSource)
      mkdirSync(join(pkg, 'src'), { recursive: true })
      writeFileSync(join(pkg, 'src', 'old.mjs'), CLEAN)
      gitIn(repo, ['init', '-b', 'main'])
      const base = commitAll(repo, 'base')
      gitIn(repo, ['mv', 'resources/metis/src/old.mjs', 'resources/metis/src/renamed.mjs'])
      writeFileSync(join(pkg, 'src', 'renamed.mjs'), DIRTY)
      commitAll(repo, 'rename')
      const run = runRatchet(pkg, base)
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(1)
      expect(run.stderr).toContain('src/renamed.mjs: 1 lint diagnostic(s), was 0 at the merge base')
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('does not lint a deleted file', () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'metis-lint-delete-')))
    try {
      const pkg = join(repo, 'resources', 'metis')
      writePackage(pkg, scriptSource)
      mkdirSync(join(pkg, 'src'), { recursive: true })
      writeFileSync(join(pkg, 'src', 'gone.mjs'), DIRTY)
      gitIn(repo, ['init', '-b', 'main'])
      const base = commitAll(repo, 'base')
      gitIn(repo, ['rm', 'resources/metis/src/gone.mjs'])
      gitIn(repo, ['commit', '-m', 'delete'])
      const run = runRatchet(pkg, base)
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0)
      expect(run.stdout).toContain('No changed lintable files')
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('fails closed when the base ref is not a commit', () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'metis-lint-nobase-')))
    try {
      const pkg = join(repo, 'resources', 'metis')
      writePackage(pkg, scriptSource)
      gitIn(repo, ['init', '-b', 'main'])
      commitAll(repo, 'base')
      const run = runRatchet(pkg, 'no-such-ref')
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(1)
      expect(run.stderr).toContain('Not a valid object name no-such-ref')
      expect(run.stdout).not.toContain('Lint ratchet holds')
      expect(run.stdout).not.toContain('No changed lintable files')
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })
})

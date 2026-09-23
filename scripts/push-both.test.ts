import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'

const SCRIPT = resolve(import.meta.dirname, 'push-both.sh')
const REAL_GIT = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function fixture(repoName = 'AskToto-Mantu') {
  const directory = mkdtempSync(join(tmpdir(), 'metis-push-both-'))
  directories.push(directory)
  execFileSync(REAL_GIT, ['init', '-q', directory])
  const bin = join(directory, 'bin')
  mkdirSync(bin)
  const pushLog = join(directory, 'push.log')
  writeFileSync(join(bin, 'git'), `#!/bin/sh
if [ "$1" = push ]; then
  printf '%s\\n' "$2" >> "$PUSH_LOG"
  if [ "$2" = "$FAIL_REMOTE" ]; then exit 9; fi
  exit 0
fi
exec "$REAL_GIT" "$@"
`, { mode: 0o755 })
  const github = `https://github.com/mysticalsin/${repoName}.git`
  const forgejo = `ssh://git@forgejo.test/tony/${repoName}.git`
  const remote = (name: string, url: string) => {
    execFileSync(REAL_GIT, ['remote', 'add', name, url], { cwd: directory })
  }
  const run = (extraEnv: Record<string, string | undefined> = {}) => {
    const result = spawnSync('bash', [SCRIPT, 'main'], {
      cwd: directory,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_SYSTEM: '/dev/null',
        GIT_TERMINAL_PROMPT: '0',
        PATH: `${bin}${delimiter}${process.env.PATH}`,
        REAL_GIT,
        PUSH_LOG: pushLog,
        FAIL_REMOTE: '',
        METIS_FORGEJO_HOST: 'forgejo.test',
        ...extraEnv
      }
    })
    return {
      status: result.status,
      output: `${result.stdout}${result.stderr}`,
      pushes: readFileSync(pushLog, { encoding: 'utf8', flag: 'a+' }).trim().split('\n').filter(Boolean)
    }
  }
  return { directory, github, forgejo, remote, run }
}

describe('MQA-380 push-both release ref preflight', () => {
  it('refuses a worktree with only the GitHub origin before any push', () => {
    const f = fixture()
    f.remote('origin', f.github)
    const result = f.run()
    expect(result.status).not.toBe(0)
    expect(result.output).toMatch(/preflight/i)
    expect(result.pushes).toEqual([])
  })

  it('refuses identical destinations before any push', () => {
    const f = fixture()
    f.remote('github', f.github)
    f.remote('origin', f.github)
    const result = f.run()
    expect(result.status).not.toBe(0)
    expect(result.pushes).toEqual([])
  })

  it('refuses swapped or mismatched remote identities before any push', () => {
    for (const [github, origin] of [
      ['ssh://git@forgejo.test/tony/AskToto-Mantu.git', 'https://github.com/mysticalsin/AskToto-Mantu.git'],
      ['https://github.com/mysticalsin/AskToto-Mantu.git', 'ssh://git@forgejo.test/tony/Metis-Releases.git'],
      ['https://github.com/mysticalsin/AskToto-Mantu.git', 'ssh://git@untrusted.test/tony/AskToto-Mantu.git']
    ]) {
      const f = fixture()
      f.remote('github', github)
      f.remote('origin', origin)
      const result = f.run()
      expect(result.status).not.toBe(0)
      expect(result.pushes).toEqual([])
    }
  })

  it('requires an explicit trusted Forgejo host before any push', () => {
    const f = fixture()
    f.remote('github', f.github)
    f.remote('origin', f.forgejo)
    const result = f.run({ METIS_FORGEJO_HOST: '' })
    expect(result.status).not.toBe(0)
    expect(result.output).toMatch(/METIS_FORGEJO_HOST/)
    expect(result.pushes).toEqual([])
  })

  it('does not treat a GitHub hostname alias as a trusted Forgejo host', () => {
    for (const host of ['github.com.', 'github.com:443']) {
      const f = fixture()
      f.remote('github', f.github)
      f.remote('origin', `https://${host}/tony/AskToto-Mantu.git`)
      const result = f.run({ METIS_FORGEJO_HOST: host })
      expect(result.status).not.toBe(0)
      expect(result.pushes).toEqual([])
    }
  })

  it('checks the effective push URL, not only the fetch URL', () => {
    const f = fixture()
    f.remote('github', f.github)
    f.remote('origin', f.forgejo)
    execFileSync(REAL_GIT, ['remote', 'set-url', '--push', 'origin', 'ssh://git@untrusted.test/tony/AskToto-Mantu.git'], { cwd: f.directory })
    const result = f.run()
    expect(result.status).not.toBe(0)
    expect(result.pushes).toEqual([])
  })

  it('rejects a URL rewrite that changes a trusted remote into an untrusted push', () => {
    const f = fixture()
    f.remote('github', f.github)
    f.remote('origin', f.forgejo)
    execFileSync(REAL_GIT, ['config', '--local',
      'url.ssh://git@untrusted.test/tony/AskToto-Mantu.git.insteadOf', f.forgejo], { cwd: f.directory })
    const result = f.run()
    expect(result.status).not.toBe(0)
    expect(result.pushes).toEqual([])
  })

  it('refuses a remote with more than one push destination', () => {
    const f = fixture()
    f.remote('github', f.github)
    f.remote('origin', f.forgejo)
    execFileSync(REAL_GIT, ['remote', 'set-url', '--push', '--add', 'origin', 'ssh://git@untrusted.test/tony/AskToto-Mantu.git'], { cwd: f.directory })
    const result = f.run()
    expect(result.status).not.toBe(0)
    expect(result.pushes).toEqual([])
  })

  it('pushes both verified destinations in order for either release repository', () => {
    for (const repoName of ['AskToto-Mantu', 'Metis-Releases']) {
      const f = fixture(repoName)
      f.remote('github', f.github)
      f.remote('origin', f.forgejo)
      const result = f.run()
      expect(result.status).toBe(0)
      expect(result.pushes).toEqual(['github', 'origin'])
      expect(result.output).toContain('OK   github: main')
      expect(result.output).toContain('OK   origin: main')
    }
  })

  it('reports partial failure and still attempts the second verified remote', () => {
    const f = fixture()
    f.remote('github', f.github)
    f.remote('origin', f.forgejo)
    const result = f.run({ FAIL_REMOTE: 'github' })
    expect(result.status).not.toBe(0)
    expect(result.pushes).toEqual(['github', 'origin'])
    expect(result.output).toMatch(/PARTIAL/i)
    expect(result.output).toContain('FAIL github: main')
    expect(result.output).toContain('OK   origin: main')
  })
})

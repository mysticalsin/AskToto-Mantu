/**
 * CAP-30 stdio spawn hardening on a REAL Windows host. Runs only in the windows-qa `scenarios` job
 * (listed in scripts/qa/windows-qa-scenarios.json); on any other platform every case is skipped.
 * Fixtures are generated in a temp dir; nothing here touches real credentials or a network.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildStdioEnv } from './stdio-env'
import { buildSpawn, killTree, normalizeExecPath, samePinnedPath, WinSpawnError } from './win-spawn'

const isWin = process.platform === 'win32'

function run(
  target: { command: string; args: string[]; windowsVerbatimArguments?: boolean },
  env?: Record<string, string>
) {
  return new Promise<{ code: number | null; out: string }>((resolve, reject) => {
    const child = spawn(target.command, target.args, {
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: target.windowsVerbatimArguments === true,
      ...(env ? { env } : {})
    })
    let out = ''
    child.stdout?.on('data', (c: Buffer) => {
      out += c.toString('utf8')
    })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, out }))
  })
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitGone(pid: number, ms = 15000): Promise<boolean> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (!alive(pid)) return true
    await new Promise((r) => setTimeout(r, 200))
  }
  return !alive(pid)
}

describe.runIf(isWin)('custom-mcp win-spawn on real Windows', () => {
  let dir = ''
  const spawned: ChildProcess[] = []

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'metis-cmcp-win-'))
  })
  afterAll(() => {
    for (const c of spawned) if (c.pid && alive(c.pid)) c.kill()
    rmSync(dir, { recursive: true, force: true })
  })

  it('spawns a real .exe through buildSpawn without a shell', async () => {
    const t = buildSpawn({ command: process.execPath, args: ['-e', 'process.stdout.write("exe-ok")'] })
    expect(t.windowsVerbatimArguments).toBeUndefined()
    const r = await run(t)
    expect(r.code).toBe(0)
    expect(r.out).toBe('exe-ok')
  })

  it('spawns a temporary .cmd fixture only through the cmd shim', async () => {
    const cmd = path.join(dir, 'echo fixture.cmd')
    writeFileSync(cmd, '@echo off\r\necho cmd-ok %~1\r\n')
    const t = buildSpawn({ command: cmd, args: ['arg1'] })
    expect(t.windowsVerbatimArguments).toBe(true)
    expect(path.basename(t.command).toLowerCase()).toBe('cmd.exe')
    const r = await run(t)
    expect(r.code).toBe(0)
    expect(r.out).toContain('cmd-ok arg1')
  })

  it('refuses cmd.exe metacharacters in .cmd arguments and never runs the injected command', async () => {
    const cmd = path.join(dir, 'meta.cmd')
    const control = path.join(dir, 'control.txt')
    // Control: with a safe argument the same shim does run the file, so an absent marker below means refusal, not a dead shim.
    writeFileSync(cmd, `@echo off\r\necho ran> "${control}"\r\n`)
    expect((await run(buildSpawn({ command: cmd, args: ['safe'] }))).code).toBe(0)
    expect(existsSync(control)).toBe(true)
    const marker = path.join(dir, 'pwned.txt')
    for (const bad of ['a&echo x>"' + marker + '"', 'a|b', 'a^b', '%PATH%', 'a"b', 'a\nb', '(x)', '!x', '<x']) {
      expect(() => buildSpawn({ command: cmd, args: [bad] }), bad).toThrow(/refusing to spawn/)
    }
    expect(existsSync(marker)).toBe(false)
  })

  it('kills the whole process tree on cancel: no surviving pid', async () => {
    const grandchild = 'setInterval(()=>{},1000)'
    const parent =
      `const {spawn}=require('node:child_process');` +
      `const g=spawn(process.execPath,['-e',${JSON.stringify(grandchild)}],{stdio:'ignore'});` +
      `process.stdout.write('GC='+g.pid+'\\n');setInterval(()=>{},1000)`
    const child = spawn(process.execPath, ['-e', parent], {
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    spawned.push(child)
    const gcPid = await new Promise<number>((resolve, reject) => {
      let buf = ''
      const timer = setTimeout(() => reject(new Error('grandchild pid not reported')), 15000)
      child.stdout?.on('data', (c: Buffer) => {
        buf += c.toString('utf8')
        const m = /GC=(\d+)/.exec(buf)
        if (m) {
          clearTimeout(timer)
          resolve(Number(m[1]))
        }
      })
    })
    const parentPid = child.pid as number
    expect(alive(parentPid)).toBe(true)
    expect(alive(gcPid)).toBe(true)
    killTree(child)
    expect(await waitGone(parentPid)).toBe(true)
    expect(await waitGone(gcPid)).toBe(true)
  })

  it('compares pins case-insensitively and across 8.3 short names', () => {
    const exe = realpathSync.native(process.execPath)
    expect(samePinnedPath(exe, exe.toUpperCase())).toBe(true)
    expect(samePinnedPath(exe, exe.toLowerCase())).toBe(true)
    expect(samePinnedPath(exe, path.join(dir, 'does-not-exist.exe'))).toBe(false)

    const longName = path.join(dir, 'a-rather-long-directory-name')
    mkdirSync(longName)
    const f = path.join(longName, 'tool-with-a-long-name.exe')
    writeFileSync(f, 'x')
    const pf = process.env.ProgramFiles ?? 'C:\\Program Files'
    const short = 'C:\\PROGRA~1'
    // 8.3 generation can be disabled per volume; assert only when the short alias resolves.
    if (existsSync(short) && existsSync(pf)) expect(samePinnedPath(short, pf)).toBe(true)
    expect(samePinnedPath(f, f.toUpperCase())).toBe(true)
  })

  it('handles long paths (> MAX_PATH) as a consistent pin', () => {
    let deep = dir
    while (deep.length < 300) deep = path.join(deep, 'segment-of-a-long-path')
    mkdirSync(deep, { recursive: true })
    const f = path.join(deep, 'x.exe')
    writeFileSync(f, 'x')
    expect(normalizeExecPath(f).toLowerCase()).toBe(f.toLowerCase())
    expect(samePinnedPath(f, f.toUpperCase())).toBe(true)
  })

  it('refuses trailing dots/spaces, stream names, device paths and traversal', () => {
    const base = path.join(dir, 'srv.exe')
    const cases: Array<[string, string]> = [
      [`${base}.`, 'trailing_dot_or_space'],
      [`${base} `, 'trailing_dot_or_space'],
      [`${base}:evil`, 'stream'],
      [`${base}::$DATA`, 'stream'],
      [`${base}:Zone.Identifier:$DATA`, 'stream'],
      [`\\\\?\\${base}`, 'device'],
      [`\\\\.\\${base}`, 'device'],
      [`${dir}\\..\\srv.exe`, 'dot_dot'],
      ['srv.exe', 'bare_name']
    ]
    for (const [input, reason] of cases) {
      let caught: unknown
      try {
        normalizeExecPath(input)
      } catch (e) {
        caught = e
      }
      expect(caught, input).toBeInstanceOf(WinSpawnError)
      expect((caught as WinSpawnError).reason, input).toBe(reason)
    }
  })

  it('the scrubbed environment reaches a real child without hooks or secrets', async () => {
    const base: Record<string, string | undefined> = {
      ...process.env,
      NODE_OPTIONS: '--require ./evil.js',
      NODE_EXTRA_CA_CERTS: 'C:\\fake\\ca.pem',
      MY_API_TOKEN: 'fake-token-value',
      COMSPEC: 'C:\\fake\\cmd.exe',
      PATHEXT: '.FAKE'
    }
    const env = buildStdioEnv({ platform: 'win32', baseEnv: base, registrationEnv: { MCP_REGION: 'eu' } })
    const t = buildSpawn({
      command: process.execPath,
      args: ['-e', 'process.stdout.write(JSON.stringify(Object.keys(process.env)))']
    })
    const r = await run(t, env)
    expect(r.code).toBe(0)
    const keys = (JSON.parse(r.out) as string[]).filter((k) => !k.startsWith('=')).map((k) => k.toUpperCase())
    for (const banned of ['NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS', 'MY_API_TOKEN', 'COMSPEC', 'PATHEXT']) {
      expect(keys).not.toContain(banned)
    }
    expect(keys).toContain('MCP_REGION')
    expect(r.out).not.toContain('fake-token-value')
  })
})

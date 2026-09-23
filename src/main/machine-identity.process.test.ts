import { afterEach, describe, expect, it, vi } from 'vitest'
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadMachineIdentity } from './machine-identity'

// MQA-344: a crashed old .recover gate must not strand a durable identity or let parallel writers
// publish different device IDs, because each distinct ID can consume a separate licence seat.
const folders: string[] = []
function fixture(): { folder: string; path: string } {
  const folder = mkdtempSync(join(tmpdir(), 'metis-machine-identity-'))
  folders.push(folder)
  return { folder, path: join(folder, 'machine-id.txt') }
}

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

describe('machine identity publication', () => {
  it('preserves a valid older installation identity without creating a sidecar', () => {
    const { path } = fixture()
    const oldId = '00000000-0000-4000-8000-000000000001'
    writeFileSync(path, oldId)

    expect(loadMachineIdentity(path, randomUUID())).toBe(oldId)
    expect(existsSync(`${path}.stable`)).toBe(false)
  })

  // MQA-359: sidecar-only repair can race a prior binary and consume a second licence seat.
  it('publishes a repaired identity to the canonical file that older binaries also read', () => {
    const { path } = fixture()
    writeFileSync(path, '')
    const repaired = loadMachineIdentity(path, randomUUID())
    expect(repaired).toBeTruthy()
    expect(readFileSync(path, 'utf8')).toBe(repaired)
    expect(existsSync(`${path}.stable`)).toBe(false)
    expect(loadMachineIdentity(path, randomUUID())).toBe(repaired)
  })

  it('does not activate a second seat from a sidecar conflicting with the legacy file', () => {
    const { path } = fixture()
    writeFileSync(path, randomUUID())
    writeFileSync(`${path}.stable`, randomUUID())

    expect(loadMachineIdentity(path, randomUUID())).toBeNull()
  })

  it('adopts a legacy writer under its repair lock rather than publishing a competing sidecar', () => {
    const { path } = fixture()
    writeFileSync(path, '')
    const oldId = randomUUID()
    const lockPath = `${path}.lock`
    writeFileSync(lockPath, JSON.stringify({ pid: process.pid, createdAt: Date.now() }))

    expect(loadMachineIdentity(path, randomUUID())).toBeNull()
    writeFileSync(path, oldId)
    rmSync(lockPath)
    expect(loadMachineIdentity(path, randomUUID())).toBe(oldId)
    expect(existsSync(`${path}.stable`)).toBe(false)
  })

  it('fails immediately for a malformed lock instead of freezing onboarding with retries', () => {
    const { path } = fixture()
    writeFileSync(path, '')
    writeFileSync(`${path}.lock`, 'not an owner record')
    const wait = vi.spyOn(Atomics, 'wait')
    try {
      expect(loadMachineIdentity(path, randomUUID())).toBeNull()
      expect(wait).not.toHaveBeenCalled()
      expect(readFileSync(path, 'utf8')).toBe('')
    } finally {
      wait.mockRestore()
    }
  })

  it('ignores a partial staged candidate left by a crashed writer', () => {
    const { path } = fixture()
    const candidate = randomUUID()
    writeFileSync(`${path}.${randomUUID()}.tmp`, 'partial')

    expect(loadMachineIdentity(path, candidate)).toBe(candidate)
    expect(readFileSync(path, 'utf8')).toBe(candidate)
  })

  it('does not publish a half-written id when the actual writer process dies during staging', () => {
    const { folder, path } = fixture()
    const moduleUrl = pathToFileURL(join(import.meta.dirname, 'machine-identity.ts')).href
    const code = `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const original = fs.writeFileSync;
      fs.writeFileSync = (target, data, ...options) => {
        if (typeof target === 'number') {
          original(target, 'partial');
          process.exit(86);
        }
        return original(target, data, ...options);
      };
      syncBuiltinESMExports();
      const { loadMachineIdentity } = await import(${JSON.stringify(moduleUrl)});
      loadMachineIdentity(process.argv[1], process.argv[2]);
    `
    const crashed = spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', code, path, randomUUID()], { encoding: 'utf8', timeout: 5_000 })

    expect(crashed.status, crashed.stderr).toBe(86)
    expect(existsSync(path)).toBe(false)
    expect(readdirSync(folder).some(name => name.endsWith('.tmp'))).toBe(true)
    const recovered = loadMachineIdentity(path, randomUUID())
    expect(recovered).toBeTruthy()
    expect(readFileSync(path, 'utf8')).toBe(recovered)
  })

  it('keeps a complete id when the writer dies immediately after atomic publication', () => {
    const { path } = fixture()
    const candidate = randomUUID()
    const moduleUrl = pathToFileURL(join(import.meta.dirname, 'machine-identity.ts')).href
    const code = `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const original = fs.linkSync;
      fs.linkSync = (source, target) => { original(source, target); process.exit(87); };
      syncBuiltinESMExports();
      const { loadMachineIdentity } = await import(${JSON.stringify(moduleUrl)});
      loadMachineIdentity(process.argv[1], process.argv[2]);
    `
    const crashed = spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', code, path, candidate], { encoding: 'utf8', timeout: 5_000 })

    expect(crashed.status, crashed.stderr).toBe(87)
    expect(readFileSync(path, 'utf8')).toBe(candidate)
    expect(loadMachineIdentity(path, randomUUID())).toBe(candidate)
  })

  it('does not mistake an unreadable or corrupt identity for a new install', () => {
    const unreadable = fixture()
    mkdirSync(unreadable.path)
    expect(loadMachineIdentity(unreadable.path, randomUUID())).toBeNull()

    const corrupt = fixture()
    writeFileSync(corrupt.path, Buffer.from([0xff, 0xfe, 0x00]))
    expect(loadMachineIdentity(corrupt.path, randomUUID())).toBeNull()
    expect(existsSync(`${corrupt.path}.stable`)).toBe(false)

    const badSidecar = fixture()
    writeFileSync(badSidecar.path, '00000000-0000-4000-8000-000000000001')
    mkdirSync(`${badSidecar.path}.stable`)
    expect(loadMachineIdentity(badSidecar.path, randomUUID())).toBeNull()

    const nonzeroBlank = fixture()
    writeFileSync(nonzeroBlank.path, '   ')
    expect(loadMachineIdentity(nonzeroBlank.path, randomUUID())).toBeNull()
    expect(existsSync(`${nonzeroBlank.path}.stable`)).toBe(false)
  })

  it('gives two live processes the same durable id on their first simultaneous call', async () => {
    const { folder, path } = fixture()
    writeFileSync(path, '') // legacy crash left a zero-byte file
    const ready = [join(folder, 'ready-1'), join(folder, 'ready-2')]
    const start = join(folder, 'start')
    const moduleUrl = pathToFileURL(join(import.meta.dirname, 'machine-identity.ts')).href
    const code = `
      import { existsSync, writeFileSync } from 'node:fs';
      import { loadMachineIdentity } from ${JSON.stringify(moduleUrl)};
      const [path, ready, start, candidate] = process.argv.slice(1);
      writeFileSync(ready, 'ready');
      while (!existsSync(start)) await new Promise(resolve => setTimeout(resolve, 1));
      const id = loadMachineIdentity(path, candidate);
      process.stdout.write(JSON.stringify({ id }));
    `
    const children: ChildProcessWithoutNullStreams[] = []
    const results: Promise<{ status: number | null; stdout: string; stderr: string }>[] = []
    try {
      for (let i = 0; i < 2; i++) {
        const child = spawn(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', code, path, ready[i], start, randomUUID()])
        children.push(child)
        results.push(new Promise((resolve) => {
          let stdout = ''
          let stderr = ''
          child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
          child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
          child.on('close', status => resolve({ status, stdout, stderr }))
        }))
      }
      const deadline = Date.now() + 5_000
      while (ready.some(marker => !existsSync(marker)) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      expect(ready.every(existsSync)).toBe(true)
      writeFileSync(start, 'go')
      const settled = await Promise.all(results)
      expect(settled.map(result => result.status), JSON.stringify(settled)).toEqual([0, 0])
      const ids = settled.map(result => JSON.parse(result.stdout).id)
      const persisted = readFileSync(path, 'utf8')
      expect(persisted).toMatch(/^[0-9a-f-]{36}$/)
      expect(ids).toEqual([persisted, persisted])
      expect(loadMachineIdentity(path, randomUUID())).toBe(persisted)
    } finally {
      for (const child of children) if (!child.killed) child.kill()
    }
  }, 10_000)
})

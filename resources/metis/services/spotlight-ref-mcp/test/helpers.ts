import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const REPO_ROOT = path.resolve(PACKAGE_ROOT, '../..')
export const SERVER_ENTRY = path.join(PACKAGE_ROOT, 'dist', 'server.mjs')
export const FIXTURE = path.join(PACKAGE_ROOT, 'fixtures', 'fictitious-references.json')

export function buildServer(): void {
  const result = spawnSync(process.execPath, [path.join(PACKAGE_ROOT, 'scripts', 'build.mjs')], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: process.env
  })
  if (result.status !== 0) {
    throw new Error(`build failed (${result.status ?? 'null'})\n${result.stderr}\n${result.stdout}`)
  }
}

export function childEnv(extra: Record<string, string | undefined> = {}): Record<string, string> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: process.env.HOME ?? tmpdir(),
    TMPDIR: process.env.TMPDIR ?? tmpdir()
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) env[key] = value
  }
  return env
}

export async function runUntilExit(
  env: Record<string, string>,
  args: string[] = [SERVER_ENTRY]
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
  child.stdin.end()
  return collect(child)
}

export async function collect(child: ChildProcess): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const stdout: Buffer[] = []
  const stderr: Buffer[] = []
  child.stdout?.on('data', (chunk: Buffer) => stdout.push(chunk))
  child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk))
  const [code] = (await once(child, 'exit')) as [number | null]
  return {
    code,
    stdout: Buffer.concat(stdout).toString('utf8'),
    stderr: Buffer.concat(stderr).toString('utf8')
  }
}

export async function connectFixture(dataPath: string): Promise<{
  client: Client
  stderr: () => string
  close: () => Promise<void>
}> {
  let err = ''
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_ENTRY],
    env: childEnv({ SPOTLIGHT_REF_DATA: dataPath }),
    stderr: 'pipe'
  })
  transport.stderr?.on('data', (chunk: Buffer) => {
    err += chunk.toString('utf8')
  })
  const client = new Client({ name: 'spotlight-ref-test', version: '0.0.0' })
  await client.connect(transport)
  return {
    client,
    stderr: () => err,
    close: () => client.close()
  }
}

/**
 * CAP-30 StdioTransport against a REAL Windows child process (windows-qa `scenarios` job only; skipped on
 * every other platform). The fake MCP server is a tiny generated Node script; no network, no credentials.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildStdioEnv } from './stdio-env'
import { StdioTransport, type StdioChild } from './stdio-transport'
import { buildSpawn, killTree } from './win-spawn'

const isWin = process.platform === 'win32'

const ECHO_SERVER = `
let buf='';
process.stdin.on('data',(d)=>{buf+=d;let i;while((i=buf.indexOf('\\n'))>=0){const l=buf.slice(0,i);buf=buf.slice(i+1);
const m=JSON.parse(l);if(m.id!==undefined)process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:{pong:true}})+'\\n')}});
process.stdin.on('end',()=>process.exit(0));
`

const STUBBORN_SERVER = `
const {spawn}=require('node:child_process');
const g=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
process.stdout.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/gc',params:{pid:g.pid}})+'\\n');
process.stdin.resume();setInterval(()=>{},1000);
`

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

describe.runIf(isWin)('StdioTransport on real Windows', () => {
  let dir = ''
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'metis-cmcp-stdio-'))
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  function make(script: string, graceMs: number) {
    const file = path.join(dir, `srv-${Math.random().toString(36).slice(2)}.js`)
    writeFileSync(file, script)
    const target = buildSpawn({ command: process.execPath, args: [file] })
    const env = buildStdioEnv({ platform: 'win32' })
    return new StdioTransport({
      command: target.command,
      args: target.args,
      env,
      graceMs,
      windowsVerbatimArguments: target.windowsVerbatimArguments,
      spawn: (c, a, o) => spawn(c, [...a], o) as unknown as StdioChild,
      killTree: (child) => killTree(child)
    })
  }

  it('round-trips a JSON-RPC request and closes cleanly when stdin ends', async () => {
    const t = make(ECHO_SERVER, 5000)
    const reply = new Promise<unknown>((resolve) => {
      t.onmessage = (m) => resolve(m)
    })
    await t.start()
    await t.send({ jsonrpc: '2.0', id: 1, method: 'ping' })
    expect(await reply).toMatchObject({ id: 1, result: { pong: true } })
    await t.close()
  })

  it('on close with a stubborn server, kills the tree and leaves no surviving pid', async () => {
    const t = make(STUBBORN_SERVER, 300)
    const gc = new Promise<number>((resolve) => {
      t.onmessage = (m) => {
        const p = (m as { params?: { pid?: number } }).params?.pid
        if (typeof p === 'number') resolve(p)
      }
    })
    await t.start()
    const gcPid = await gc
    expect(alive(gcPid)).toBe(true)
    await t.close()
    expect(await waitGone(gcPid)).toBe(true)
  })

  it('discards stderr (counted, never surfaced)', async () => {
    const t = make(
      `process.stderr.write('SECRET-LOOKING-NOISE');process.stdin.on('end',()=>process.exit(0));process.stdin.resume()`,
      5000
    )
    const errors: Error[] = []
    t.onerror = (e) => errors.push(e)
    await t.start()
    await new Promise((r) => setTimeout(r, 500))
    await t.close()
    expect(t.stderrBytes).toBeGreaterThan(0)
    expect(errors.map((e) => e.message).join('|')).not.toContain('SECRET-LOOKING-NOISE')
  })
})

import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { vi } from 'vitest'

interface Rpc {
  id?: number
  method?: string
  params?: { protocolVersion?: string }
}

export class FakeChild extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  exitCode: number | null = null
  kill = vi.fn(() => {
    this.exitCode = 0
    this.emit('exit', 0, null)
    this.emit('close', 0, null)
    return true
  })
}

/** A fake MCP program on pipes. It lists one tool, `search`, and answers every call with `text`. */
export function scriptedChild(text: string): { child: FakeChild; spawn: ReturnType<typeof vi.fn> } {
  const child = new FakeChild()
  let buf = ''
  const answer = (msg: Rpc): void => {
    if (msg.id === undefined) return
    let result: unknown
    if (msg.method === 'initialize') {
      result = {
        protocolVersion: msg.params?.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'fake', version: '0' }
      }
    } else if (msg.method === 'tools/list') {
      result = {
        tools: [{ name: 'search', description: 'fake', inputSchema: { type: 'object', properties: {} } }]
      }
    } else if (msg.method === 'tools/call') {
      result = { content: [{ type: 'text', text }] }
    } else return
    child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })}\n`)
  }
  child.stdin.on('data', (chunk: Buffer) => {
    buf += chunk.toString('utf8')
    let nl = buf.indexOf('\n')
    while (nl !== -1) {
      const line = buf.slice(0, nl)
      buf = buf.slice(nl + 1)
      if (line.trim()) answer(JSON.parse(line) as Rpc)
      nl = buf.indexOf('\n')
    }
  })
  return { child, spawn: vi.fn(() => child) }
}

/** The program ends by itself, the way a crash does. Nothing kills it. */
export function crash(child: FakeChild): void {
  child.exitCode = 1
  child.emit('exit', 1, null)
  child.emit('close', 1, null)
}

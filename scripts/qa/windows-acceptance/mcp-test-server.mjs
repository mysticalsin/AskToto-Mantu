/**
 * Tiny MCP stdio test server for the Windows acceptance harness (WIN-UNBLOCK). It ships only in scripts/qa and is
 * copied, with a renamed node.exe, into an admin-only folder by live/stdio-cancel.live.ts. It speaks just enough
 * newline-delimited JSON-RPC for the production wire: initialize, tools/list and one tool, `hold`.
 *
 * `hold` never answers. It starts two descendants (a cmd.exe running ping, and an idle node.exe) and writes every pid
 * to the file named by the first argument after the mode, so the harness can census exactly those processes.
 *
 *   node mcp-test-server.mjs <polite|stubborn> <pids-file>
 *     polite    exits when stdin closes (what a well-behaved server does)
 *     stubborn  ignores stdin closing and stays alive (the case only a tree kill can end)
 */
import { execFileSync, spawn } from 'node:child_process'
import { appendFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const [mode = 'polite', pidsFile = ''] = process.argv.slice(2)
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const children = []
const logFile = pidsFile ? `${pidsFile}.log` : ''
const note = (event) => {
  if (!logFile) return
  try {
    appendFileSync(logFile, `${Date.now()} ${event}\n`)
  } catch {
    /* the log is evidence only */
  }
}
note(`start ${mode}`)
process.on('exit', (code) => note(`exit ${code}`))
for (const signal of ['SIGTERM', 'SIGINT', 'SIGBREAK', 'SIGHUP']) process.on(signal, () => note(`signal ${signal}`))

const rl = createInterface({ input: process.stdin })
rl.on('line', (line) => {
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: msg.params?.protocolVersion ?? '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'acc-mcp-test-server', version: '1.0.0' }
      }
    })
  } else if (msg.method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        tools: [
          {
            name: 'hold',
            description: 'Starts two descendants, then never answers.',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
            annotations: { readOnlyHint: true }
          }
        ]
      }
    })
  } else if (msg.method === 'tools/call') {
    const cmd = spawn(process.env.ComSpec || 'cmd.exe', ['/c', 'ping -n 300 127.0.0.1 >nul'], {
      stdio: 'ignore',
      windowsHide: true
    })
    const idle = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true })
    children.push(cmd, idle)
    if (pidsFile) {
      writeFileSync(pidsFile, JSON.stringify({ mode, server: process.pid, cmd: cmd.pid, idle: idle.pid }))
    }
    // No reply: the call stays in flight until the host cancels it or is killed.
  }
})
rl.on('close', () => {
  note('stdin-closed')
  if (mode !== 'polite') return
  // A well-behaved server ends its own descendants (the whole tree, ping.exe included) before it exits.
  for (const child of children) {
    try {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    } catch {
      /* already gone */
    }
  }
  process.exit(0)
})
setInterval(() => {}, 1000)

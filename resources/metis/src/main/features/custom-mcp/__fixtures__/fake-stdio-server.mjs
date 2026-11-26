// Fake MCP stdio server for tests. Mode is argv[2]: ok | hang | crash | flood.
// ok: answers initialize, tools/list, tools/call (echo). hang: never answers tools/call.
// crash: exits abruptly on tools/call. flood: writes a 2 MiB line with no newline on tools/call.
// Writes junk to stderr on start so tests can prove stderr is counted and discarded.
const mode = process.argv[2] ?? 'ok'
process.stderr.write('fixture-stderr-noise\n')
let buf = ''
const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`)
process.stdin.on('data', (d) => {
  buf += d.toString('utf8')
  let i = buf.indexOf('\n')
  while (i !== -1) {
    const line = buf.slice(0, i)
    buf = buf.slice(i + 1)
    if (line.trim()) handle(JSON.parse(line))
    i = buf.indexOf('\n')
  }
})
process.stdin.on('end', () => process.exit(0))
function handle(msg) {
  if (msg.id === undefined) return
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: msg.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'fake', version: '0.0.0' }
      }
    })
  } else if (msg.method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        tools: [
          {
            name: 'search',
            description: 'fake',
            inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
            annotations: { readOnlyHint: true }
          }
        ]
      }
    })
  } else if (msg.method === 'tools/call') {
    if (mode === 'hang') return
    if (mode === 'crash') process.exit(3)
    if (mode === 'flood') {
      process.stdout.write('x'.repeat(2 * 1024 * 1024))
      return
    }
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: { content: [{ type: 'text', text: 'pong' }] }
    })
  }
}

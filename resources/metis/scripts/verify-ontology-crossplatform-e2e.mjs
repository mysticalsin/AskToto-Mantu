#!/usr/bin/env node
/**
 * Cross-platform (macOS + Windows) End-to-End Verification for the Mantu Intelligence
 * Native Rust Auto-Ontology Engine & Live Electron App IPC.
 *
 * Runs cleanly on both macOS and Windows (locally via isolate.sh or in GitHub Actions
 * on `macos-latest` and `windows-latest`) using strictly throwaway temp directories.
 * Never touches real userData, OneDrive, or installed production Métis.
 */
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const METIS_ROOT = join(__dirname, '..')
const IS_WIN = process.platform === 'win32'
const EXE = IS_WIN ? 'ontology-engine.exe' : 'ontology-engine'
const RUST_BIN = join(METIS_ROOT, 'native', 'ontology-engine', 'target', 'release', EXE)
const PORT = Number(process.env.METIS_E2E_CDP_PORT || 9238)

function assert(cond, msg) {
  if (!cond) throw new Error(`E2E ASSERTION FAILED: ${msg}`)
}

function makeScaleDataset(scale) {
  const nodes = []
  const edges = []
  const readings = []
  for (let i = 0; i < scale; i++) {
    nodes.push({
      id: `p-${i}`,
      kind: 'person',
      label: `Exec Person ${i}`,
      aliases: [],
      description: 'VP Engineering',
      certified: false,
      meetings: [`m-${i}.md`]
    })
    nodes.push({
      id: `a-${i}`,
      kind: 'account',
      label: `Global Client ${1000 + i}`,
      aliases: [],
      description: 'technology',
      certified: true,
      meetings: [`m-${i}.md`]
    })
    if (i % 10 === 0) {
      nodes.push({
        id: `a-${i}-inc`,
        kind: 'account',
        label: `Global Client ${1000 + i} Inc`,
        aliases: [],
        description: 'technology',
        certified: false,
        meetings: []
      })
    }
    nodes.push({
      id: `d-${i}`,
      kind: 'deal',
      label: `Cloud Program ${i}`,
      aliases: [],
      description: 'negotiation',
      certified: false,
      meetings: [`m-${i}.md`]
    })
    edges.push({ from: `p-${i}`, to: `a-${i}`, kind: 'works-at', confidence: 'EXTRACTED', weight: 2, meetings: [`m-${i}.md`] })
    edges.push({ from: `a-${i}`, to: `p-${i}`, kind: 'works-at', confidence: 'AMBIGUOUS', weight: 1, meetings: [] })
    edges.push({ from: `p-${i}`, to: `p-${i}`, kind: 'works-at', confidence: 'EXTRACTED', weight: 1, meetings: [] })
    edges.push({ from: `a-${i}`, to: `d-${i}`, kind: 'has-deal', confidence: 'EXTRACTED', weight: 2, meetings: [`m-${i}.md`] })
    readings.push(
      {
        id: `r-${i}-1`,
        subjectId: `d-${i}`,
        subjectLabel: `Cloud Program ${i}`,
        attributeKey: 'stage',
        value: 'discovery',
        date: '2026-09-01',
        orderIndex: 1,
        sourceFile: `m-${i}-a.md`,
        quote: '',
        unrealised: false,
        certified: false
      },
      {
        id: `r-${i}-2`,
        subjectId: `d-${i}`,
        subjectLabel: `Cloud Program ${i}`,
        attributeKey: 'stage',
        value: 'negotiation',
        date: '2026-10-15',
        orderIndex: 2,
        sourceFile: `m-${i}-b.md`,
        quote: '',
        unrealised: false,
        certified: true
      }
    )
  }
  return { revision: scale, nodes, edges, readings }
}

function createDaemonClient(bin) {
  const proc = spawn(bin, ['--serve'], {
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true
  })
  let buf = ''
  const pending = new Map()
  let nextId = 1
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk) => {
    buf += chunk
    let nl = buf.indexOf('\n')
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (line) {
        const msg = JSON.parse(line)
        const fn = pending.get(msg.id)
        if (fn) {
          pending.delete(msg.id)
          fn(msg)
        }
      }
      nl = buf.indexOf('\n')
    }
  })
  const rpc = (obj, lineEnding = '\n') =>
    new Promise((resolve, reject) => {
      const id = nextId++
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`RPC timeout for op=${obj.op}`))
      }, 15_000)
      pending.set(id, (resp) => {
        clearTimeout(timer)
        resolve(resp)
      })
      proc.stdin.write(`${JSON.stringify({ ...obj, id })}${lineEnding}`, 'utf8')
    })
  const stop = async () => {
    try {
      proc.stdin.end()
    } catch {}
    await new Promise((r) => setTimeout(r, 150))
    try {
      proc.kill('SIGKILL')
    } catch {}
    await new Promise((r) => setTimeout(r, 150))
  }
  return { proc, rpc, stop }
}

function hasLingeringOntologyProcess(excludePid) {
  try {
    if (IS_WIN) {
      const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq ontology-engine.exe', '/NH', '/FO', 'CSV'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      })
      const lines = out
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.toLowerCase().includes('ontology-engine.exe'))
      return lines.some((l) => !excludePid || !l.includes(`"${excludePid}"`))
    }
    const out = execFileSync('pgrep', ['-f', 'ontology-engine --serve'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    })
    return out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s && Number(s) !== excludePid).length > 0
  } catch {
    return false
  }
}

async function isPortOpen(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(400) })
    return res.ok
  } catch {
    return false
  }
}

function killProcessTree(child) {
  if (!child || !child.pid) return
  try {
    if (IS_WIN) {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    } else {
      try {
        process.kill(-child.pid, 'SIGTERM')
      } catch {}
      try {
        child.kill('SIGKILL')
      } catch {}
    }
  } catch {}
}

async function runPhase1RustStress() {
  assert(existsSync(RUST_BIN), `Missing compiled Rust binary at ${RUST_BIN}`)
  const client = createDaemonClient(RUST_BIN)
  try {
    // 1a. Windows CRLF framing + Windows drive-letter backslash partition key + bad UTF-8/calendar dates
    const winKey = 'C:\\Users\\QA\\Documents\\Métis Meetings\\.brain'
    const edgeResp = await client.rpc(
      {
        op: 'compile',
        partitionKey: winKey,
        payload: {
          revision: 1,
          nodes: [
            { id: 'p-alice', kind: 'person', label: 'Alice Martin', aliases: [], description: '', certified: false, meetings: ['m1.md'] },
            { id: 'p-bob', kind: 'person', label: 'Bob Chen', aliases: [], description: '', certified: false, meetings: ['m1.md'] },
            { id: 'a-acme', kind: 'account', label: 'Acme Corp', aliases: [], description: '', certified: true, meetings: ['m1.md'] },
            { id: 'm-bad', kind: 'meeting', label: 'Bad Date Call', aliases: [], description: '', certified: false, occurredOn: '2026-10-0é', meetings: ['m1.md'] },
            { id: 'm-bogus', kind: 'meeting', label: 'Feb 31 Call', aliases: [], description: '', certified: false, occurredOn: '2026-02-31', meetings: ['m2.md'] }
          ],
          edges: [
            { from: 'p-alice', to: 'a-acme', kind: 'works-at', confidence: 'EXTRACTED', weight: 1, meetings: ['m1.md'] },
            { from: 'p-bob', to: 'a-acme', kind: 'works-at', confidence: 'EXTRACTED', weight: 1, meetings: ['m1.md'] }
          ],
          readings: []
        }
      },
      '\r\n'
    )
    assert(edgeResp.ok === true, 'Windows CRLF + bad UTF-8 date compile must succeed')

    const revQuery = await client.rpc(
      { op: 'query', partitionKey: winKey, query: 'Alice Martin and Bob Chen', maxPaths: 999_999 },
      '\r\n'
    )
    assert(revQuery.ok === true, 'Windows CRLF query must succeed')
    assert(
      Array.isArray(revQuery.joinPaths) &&
        revQuery.joinPaths.some((p) => p.includes('--[works-at]--> Acme Corp <--[works-at]--')),
      `Expected directional reverse hop in join path, got: ${JSON.stringify(revQuery.joinPaths)}`
    )

    // Empty partitionKey must be rejected cleanly
    const emptyKeyResp = await client.rpc({ op: 'query', partitionKey: '', query: 'Alice' }, '\r\n')
    assert(emptyKeyResp.ok === false, 'Empty partitionKey must return ok:false')

    // Ossie YAML export over CRLF
    const yamlResp = await client.rpc({ op: 'export_yaml', partitionKey: winKey }, '\r\n')
    assert(yamlResp.ok === true && String(yamlResp.yaml || '').includes('ossie_version: "1.0"'), 'Ossie YAML export must succeed')

    // 1b. Scaling benchmark (50 -> 202 -> 620 -> 1240 nodes)
    const scaleResults = []
    for (const scale of [16, 65, 200, 400]) {
      const ds = makeScaleDataset(scale)
      const pKey = IS_WIN ? `C:\\temp\\bench-${scale}\\.brain` : `/tmp/bench-${scale}/.brain`
      const t0 = performance.now()
      const c = await client.rpc({ op: 'compile', partitionKey: pKey, payload: ds })
      const wallCompileMs = +(performance.now() - t0).toFixed(2)
      assert(c.ok === true, `Scale ${scale} compile failed`)
      assert(c.audit.loopsRemoved === scale, `Expected ${scale} loops removed, got ${c.audit.loopsRemoved}`)
      assert(c.audit.mutualResolved === scale, `Expected ${scale} mutual resolved, got ${c.audit.mutualResolved}`)
      assert(c.audit.revisionsDerived === scale, `Expected ${scale} revisions derived, got ${c.audit.revisionsDerived}`)
      assert(c.audit.mergesApplied >= Math.floor(scale / 10), `Expected duplicate merges >= ${Math.floor(scale / 10)}`)

      const q0 = performance.now()
      let lastQ = null
      for (let k = 0; k < 20; k++) {
        const idx = k % scale
        lastQ = await client.rpc({
          op: 'query',
          partitionKey: pKey,
          query: `Exec Person ${idx} Cloud Program ${idx}`,
          maxPaths: 8
        })
      }
      const avgQueryMs = +((performance.now() - q0) / 20).toFixed(3)
      assert(Boolean(lastQ?.joinPaths?.length), `Scale ${scale} multi-hop join path missing`)
      assert(wallCompileMs < 500, `Scale ${scale} wallCompileMs=${wallCompileMs} exceeded 500ms budget`)
      assert(avgQueryMs < 15, `Scale ${scale} avgQueryMs=${avgQueryMs} exceeded 15ms budget`)

      scaleResults.push({
        nodesIn: ds.nodes.length,
        edgesIn: ds.edges.length,
        readingsIn: ds.readings.length,
        nodesOut: c.nodes.length,
        edgesOut: c.edges.length,
        rustCompileMs: c.compileMs,
        wallCompileMs,
        avgQueryMs,
        merges: c.audit.mergesApplied,
        loopsRemoved: c.audit.loopsRemoved,
        mutualResolved: c.audit.mutualResolved,
        revisionsDerived: c.audit.revisionsDerived
      })
    }
    return scaleResults
  } finally {
    await client.stop()
  }
}

async function runPhase2LiveElectronE2E() {
  const require = createRequire(import.meta.url)
  const electronBin = require('electron')
  assert(typeof electronBin === 'string' && existsSync(electronBin), `Electron binary not found: ${electronBin}`)
  assert(existsSync(join(METIS_ROOT, 'out', 'main', 'index.js')), 'Built out/main/index.js not found — run electron-vite build first')

  const ud = realpathSync(mkdtempSync(join(tmpdir(), 'metis-xplat-e2e-')))
  const meetingsDir = join(ud, 'Métis Meetings')
  const brainDir = join(meetingsDir, '.brain')
  mkdirSync(join(brainDir, 'entities', 'person'), { recursive: true })
  mkdirSync(join(brainDir, 'entities', 'account'), { recursive: true })
  mkdirSync(join(brainDir, 'entities', 'deal'), { recursive: true })
  mkdirSync(join(brainDir, 'meetings'), { recursive: true })

  writeFileSync(
    join(ud, 'settings.json'),
    JSON.stringify({ meetingsFolder: meetingsDir, encryptTranscripts: false, liveCoach: true }, null, 2)
  )
  writeFileSync(
    join(brainDir, 'index.json'),
    JSON.stringify({ schema_version: 2, revision: 12, ingested: {}, warnings: [] }, null, 2)
  )
  writeFileSync(
    join(brainDir, 'entities', 'person', 'claire-dupont.json'),
    JSON.stringify({
      schema_version: 2,
      id: 'claire-dupont',
      aliases: [],
      name: 'Claire Dupont',
      role: 'VP Engineering',
      account: 'stripe-payments',
      meetings: [{ file: 'm1.md', date: '2026-10-01', title: 'Kickoff' }],
      stance_trail: [],
      commitments: []
    })
  )
  writeFileSync(
    join(brainDir, 'entities', 'account', 'stripe-payments.json'),
    JSON.stringify({
      schema_version: 2,
      id: 'stripe-payments',
      aliases: [],
      name: 'Stripe Payments',
      sector: 'technology',
      strategic: true,
      people: ['claire-dupont'],
      deals: ['payments-cloud'],
      meetings: [{ file: 'm1.md', date: '2026-10-01', title: 'Kickoff' }],
      win_reasons: [],
      loss_reasons: []
    })
  )
  writeFileSync(
    join(brainDir, 'entities', 'account', 'stripe-payments-inc.json'),
    JSON.stringify({
      schema_version: 2,
      id: 'stripe-payments-inc',
      aliases: [],
      name: 'Stripe Payments Inc',
      sector: 'technology',
      strategic: false,
      people: [],
      deals: ['payments-cloud'],
      meetings: [],
      win_reasons: [],
      loss_reasons: []
    })
  )
  writeFileSync(
    join(brainDir, 'entities', 'deal', 'payments-cloud.json'),
    JSON.stringify({
      schema_version: 2,
      id: 'payments-cloud',
      aliases: [],
      name: 'Payments Cloud',
      account: 'stripe-payments',
      stage: 'negotiation',
      outcome: 'open',
      win_likelihood_band: 'good',
      band_evidence: 'Executive sponsor',
      velocity: { signal: 'hard-calendar-gate', evidence: 'Nov 15' },
      meetings: [{ file: 'm1.md', date: '2026-10-01', title: 'Kickoff' }],
      signals: [],
      missed_signals: [],
      feedback: [],
      commitments: [],
      stage_provenance: {
        value: 'negotiation',
        state: 'verified',
        source_file: 'm2.md',
        date: '2026-10-15',
        quote: 'negotiation',
        superseded: [{ value: 'discovery', source_file: 'm1.md', date: '2026-10-01', quote: 'discovery' }]
      }
    })
  )
  const rawBeforeGraph = {
    nodes: [
      { id: 'claire-dupont', type: 'person', label: 'Claire Dupont' },
      { id: 'stripe-payments', type: 'account', label: 'Stripe Payments' },
      { id: 'stripe-payments-inc', type: 'account', label: 'Stripe Payments Inc' },
      { id: 'payments-cloud', type: 'deal', label: 'Payments Cloud' }
    ],
    edges: [
      { from: 'claire-dupont', to: 'claire-dupont', rel: 'works-at', confidence: 'EXTRACTED' },
      { from: 'claire-dupont', to: 'stripe-payments', rel: 'works-at', confidence: 'EXTRACTED' },
      { from: 'stripe-payments', to: 'claire-dupont', rel: 'works-at', confidence: 'AMBIGUOUS' },
      { from: 'stripe-payments-inc', to: 'payments-cloud', rel: 'has-deal', confidence: 'EXTRACTED' }
    ]
  }
  writeFileSync(join(brainDir, 'graph.json'), JSON.stringify(rawBeforeGraph))

  const env = {
    ...process.env,
    ASKTOTO_ALLOW_NO_SSO: '1',
    ASKTOTO_LOCAL_KEYSTORE: '1',
    METIS_QA_IDENTITY: '1',
    ASKTOTO_USERDATA: ud,
    ELECTRON_ENABLE_LOGGING: '0'
  }
  // Never inherit real OneDrive env vars
  delete env.OneDrive
  delete env.OneDriveCommercial
  delete env.OneDriveConsumer

  const electronArgs = [
    '.',
    `--user-data-dir=${ud}`,
    `--remote-debugging-port=${PORT}`,
    '--disable-gpu-sandbox'
  ]
  const child = spawn(electronBin, electronArgs, {
    cwd: METIS_ROOT,
    env,
    detached: !IS_WIN,
    stdio: 'ignore',
    windowsHide: true
  })

  try {
    const deadline = Date.now() + 45_000
    let wsUrl = null
    while (Date.now() < deadline) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
        const page = list.find(
          (p) => p.type === 'page' && p.webSocketDebuggerUrl && !String(p.url || '').startsWith('devtools://')
        )
        if (page) {
          wsUrl = page.webSocketDebuggerUrl
          break
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 300))
    }
    assert(Boolean(wsUrl), `CDP did not open on port ${PORT} within 45s`)

    let ws = null
    let lastWsErr = null
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
        const page = list.find(
          (p) => p.type === 'page' && p.webSocketDebuggerUrl && !String(p.url || '').startsWith('devtools://')
        )
        const targetUrl = page?.webSocketDebuggerUrl || wsUrl
        const candidate = new WebSocket(targetUrl)
        await new Promise((res, rej) => {
          const t = setTimeout(() => rej(new Error('ws open timeout')), 5000)
          candidate.onopen = () => {
            clearTimeout(t)
            res()
          }
          candidate.onerror = (err) => {
            clearTimeout(t)
            rej(err)
          }
        })
        ws = candidate
        break
      } catch (err) {
        lastWsErr = err
        await new Promise((r) => setTimeout(r, 700))
      }
    }
    if (!ws) throw lastWsErr || new Error('CDP WebSocket connection failed')

    let cid = 1
    const waiters = new Map()
    const consoleErrors = []
    const pageErrors = []
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data)
      if (m.id && waiters.has(m.id)) {
        waiters.get(m.id)(m)
        waiters.delete(m.id)
      }
      if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params?.exceptionDetails?.text || 'exception')
      if (m.method === 'Console.messageAdded' && m.params?.message?.level === 'error') {
        consoleErrors.push(m.params.message.text)
      }
    }
    const send = (method, params = {}) =>
      new Promise((res) => {
        const id = cid++
        waiters.set(id, res)
        ws.send(JSON.stringify({ id, method, params }))
      })
    await send('Runtime.enable')
    await send('Console.enable')
    const evalJs = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (r.result?.exceptionDetails) {
        throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text)
      }
      return r.result?.result?.value
    }

    const after = await evalJs(`(async () => {
      const tEnd = Date.now() + 20000;
      while (Date.now() < tEnd && !window.toto?.brainRead) await new Promise(r => setTimeout(r, 150));
      if (!window.toto?.brainRead) throw new Error('window.toto.brainRead not exposed');
      // Wait for async memory-partition activation on slower CI VMs before asserting graph contents.
      let cold = null;
      let coldMs = 0;
      const pEnd = Date.now() + 15000;
      while (Date.now() < pEnd) {
        const t0 = performance.now();
        cold = await window.toto.brainRead();
        coldMs = +(performance.now() - t0).toFixed(2);
        if (cold?.people?.length > 0 && cold?.graph?.nodes?.length > 0) break;
        await new Promise(r => setTimeout(r, 250));
      }
      const warmTimes = [];
      for (let i = 0; i < 20; i++) {
        const tw = performance.now();
        await window.toto.brainRead();
        warmTimes.push(performance.now() - tw);
      }
      const warmAvgMs = +(warmTimes.reduce((a, b) => a + b, 0) / warmTimes.length).toFixed(2);
      const heapMb = performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null;
      return {
        coldMs,
        warmAvgMs,
        heapMb,
        peopleCount: cold?.people?.length ?? -1,
        accountsCount: cold?.accounts?.length ?? -1,
        dealsCount: cold?.deals?.length ?? -1,
        nodeCount: cold?.graph?.nodes?.length ?? -1,
        accountNodeCount: (cold?.graph?.nodes || []).filter(n => n.type === 'account').length,
        edgeCount: cold?.graph?.edges?.length ?? -1,
        selfLoops: (cold?.graph?.edges || []).filter(e => e.from === e.to).length,
        mutualContradictions: (cold?.graph?.edges || []).filter(e => e.from === 'stripe-payments' && e.to === 'claire-dupont').length
      };
    })()`)

    ws.close()
    assert(after.nodeCount === 3, `Expected 3 canonical nodes, got ${after.nodeCount} (snapshot=${JSON.stringify(after)})`)
    assert(after.accountNodeCount === 1, `Expected 1 canonical account node, got ${after.accountNodeCount}`)
    assert(after.edgeCount === 2, `Expected 2 clean edges, got ${after.edgeCount}`)
    assert(after.selfLoops === 0, `Expected 0 self-loops, got ${after.selfLoops}`)
    assert(after.mutualContradictions === 0, `Expected 0 mutual contradictions, got ${after.mutualContradictions}`)
    assert(consoleErrors.length === 0, `Console errors observed: ${JSON.stringify(consoleErrors)}`)
    assert(pageErrors.length === 0, `Page errors observed: ${JSON.stringify(pageErrors)}`)

    return {
      before: {
        nodeCount: rawBeforeGraph.nodes.length,
        accountNodeCount: 2,
        edgeCount: rawBeforeGraph.edges.length,
        selfLoops: 1,
        mutualContradictions: 1
      },
      after,
      consoleErrors,
      pageErrors
    }
  } finally {
    killProcessTree(child)
    await new Promise((r) => setTimeout(r, 1500))
    try {
      rmSync(ud, { recursive: true, force: true })
    } catch {}
  }
}

async function main() {
  const platform = `${process.platform}-${process.arch}`
  const scaleResults = await runPhase1RustStress()
  assert(!hasLingeringOntologyProcess(), 'Lingering ontology-engine process detected after Phase 1')

  const liveElectron = await runPhase2LiveElectronE2E()
  const portStillOpen = await isPortOpen(PORT)
  assert(!portStillOpen, `CDP port ${PORT} still open after Electron shutdown`)
  assert(!hasLingeringOntologyProcess(), 'Lingering ontology-engine process detected after Electron shutdown')

  console.log(
    'CROSSPLATFORM_E2E_PASS:',
    JSON.stringify({
      platform,
      rustBinary: RUST_BIN,
      scaleResults,
      liveElectron,
      cdpPortClosed: !portStillOpen,
      noOrphanDaemon: true
    })
  )
}

main().catch((err) => {
  console.error('CROSSPLATFORM_E2E_FAIL:', err)
  process.exit(1)
})

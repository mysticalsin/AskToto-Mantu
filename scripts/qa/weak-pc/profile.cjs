// Test only, loaded by shim.cjs in the throwaway CI package: names the function that keeps a process busy or blocks it.
// A frozen or busy PC on a hosted runner leaves nothing to look at afterwards, so each process writes one line when the
// runner asks. Never before: reading the profiler starts it again, and that walks the whole heap. Done every 30 s in
// five processes at once, it was itself the longest freeze a run showed.
const { stat } = require('node:fs/promises')
const { basename } = require('node:path')

const SAMPLE_US = 5000
// Under the target for a freeze (W6, 200 ms), or the report shows a long one without a name.
const STALL_MS = 150

/** Busy share, busiest functions and longest blocks of one V8 CPU profile. */
function analyse({ nodes, samples = [], timeDeltas = [] }, { stallMs = STALL_MS, top = 8 } = {}) {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const parent = new Map()
  for (const node of nodes) for (const child of node.children ?? []) parent.set(child, node.id)
  const nameOf = (id) => {
    const { functionName, url, lineNumber } = byId.get(id).callFrame
    const file = url ? ` ${basename(url.replace(/^file:\/\//, '').split('?')[0])}:${lineNumber + 1}` : ''
    return `${functionName || '(anonymous)'}${file}`
  }
  const isIdle = (id) => byId.get(id).callFrame.functionName === '(idle)'
  const stackOf = (id) => {
    const ids = []
    for (let at = id; at !== undefined; at = parent.get(at)) ids.unshift(at)
    return ids.slice(1)
  }
  /** The path that holds at least half of a block. */
  const pathOf = (block) => {
    const held = new Map()
    for (const { id, us } of block) for (const frame of stackOf(id)) held.set(frame, (held.get(frame) ?? 0) + us)
    const total = block.reduce((sum, { us }) => sum + us, 0)
    return [...held].filter(([, us]) => us >= total / 2).map(([id]) => nameOf(id))
  }

  let elapsed = 0
  let busy = 0
  const self = new Map()
  const stalls = []
  let block = []
  let blockUs = 0
  let blockAt = 0
  const close = () => {
    if (blockUs >= stallMs * 1000) {
      stalls.push({ atMs: Math.round(blockAt / 1000), ms: Math.round(blockUs / 1000), stack: pathOf(block).slice(-7) })
    }
    block = []
    blockUs = 0
  }
  samples.forEach((id, i) => {
    // A delta is the time before its own sample; what a sample holds lasts until the next one.
    const us = Math.max(0, timeDeltas[i + 1] ?? 0)
    if (isIdle(id)) close()
    else {
      if (!block.length) blockAt = elapsed
      block.push({ id, us })
      blockUs += us
      busy += us
      self.set(nameOf(id), (self.get(nameOf(id)) ?? 0) + us)
    }
    elapsed += us
  })
  close()
  const percent = (us) => (elapsed ? Math.round((us / elapsed) * 1000) / 10 : 0)
  return {
    seconds: Math.round(elapsed / 1e5) / 10,
    busyPercent: percent(busy),
    top: [...self]
      .sort((a, b) => b[1] - a[1])
      .slice(0, top)
      .map(([name, us]) => `${percent(us)} % ${name}`),
    stalls: stalls.sort((a, b) => b.ms - a.ms).slice(0, 12)
  }
}

/** Profile this thread for as long as it lives. A line is written whenever the file `ask` is written, and at the end. */
function watch(log, entry, ask) {
  const { Session } = require('node:inspector')
  const session = new Session()
  session.connect()
  session.post('Profiler.enable')
  session.post('Profiler.setSamplingInterval', { interval: SAMPLE_US })
  session.post('Profiler.start')
  let from = Date.now()
  const report = () => {
    session.post('Profiler.stop', (error, result) => {
      const startedAt = from
      session.post('Profiler.start')
      from = Date.now()
      if (error) return
      const figures = analyse(result.profile)
      log({
        kind: 'profile',
        phase: process.env.METIS_QA_PHASE,
        entry,
        upSeconds: Math.round(process.uptime()),
        from: startedAt,
        gaps: gaps(result.profile),
        ...figures
      })
    })
  }
  let answered
  const look = async () => {
    const asked = await stat(ask).then(
      (file) => file.mtimeMs,
      () => 0
    )
    if (answered !== undefined && asked !== answered) report()
    answered = asked
    setTimeout(look, 1000).unref()
  }
  look()
  // A block that never ends, or a process ended by force before it was asked, leaves no line.
  process.on('exit', report)
}

/** Times between two samples of the profiler of `ms` or more: the whole process was held, not only its main thread. */
function gaps({ nodes, samples = [], timeDeltas = [] }, ms = 300) {
  const names = new Map(nodes.map((node) => [node.id, node.callFrame.functionName]))
  const out = []
  let at = 0
  timeDeltas.forEach((us, i) => {
    at += us
    if (us >= ms * 1000) out.push({ endedAtMs: Math.round(at / 1000), ms: Math.round(us / 1000), fn: names.get(samples[i - 1]) ?? '' })
  })
  return out
}

module.exports = { analyse, watch, gaps }

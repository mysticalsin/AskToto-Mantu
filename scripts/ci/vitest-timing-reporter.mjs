import { mkdirSync, writeFileSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'

/**
 * One JSON file per suite lane under METIS_CI_TIMINGS.
 * Vitest 4 calls `onTestRunEnd(testModules)` (see the JSON reporter). The number on each
 * file line in the log is `task.result.duration` (`getDurationPrefix` in the default
 * reporter). That field is read first so the ratchet compares the same number the
 * baseline was parsed from. A missing duration records zero and the ratchet fails closed.
 */
export default class VitestTimingReporter {
  /** @param {{ lane?: string }} [options] */
  constructor(options = {}) {
    this.lane = options.lane || 'root'
  }

  /** @param {ReadonlyArray<unknown>} [testModules] */
  onTestRunEnd(testModules = []) {
    const dir = process.env.METIS_CI_TIMINGS?.trim()
    if (!dir) return
    const files = {}
    for (const mod of testModules) {
      const timing = fileTiming(mod)
      if (!timing.path) continue
      files[timing.path] = timing.durationMs
    }
    mkdirSync(dir, { recursive: true })
    const payload = {
      schema: 1,
      lane: this.lane,
      fileCount: Object.keys(files).length,
      files
    }
    writeFileSync(resolve(dir, `${this.lane}.json`), `${JSON.stringify(payload)}\n`)
  }
}

/**
 * @param {unknown} module
 * @returns {{ path: string, durationMs: number }}
 */
export function fileTiming(module) {
  const record = isRecord(module) ? module : {}
  const task = isRecord(record.task) ? record.task : record
  const id = firstString(task.filepath, record.moduleId, task.moduleId, task.id, task.name)
  return { path: repoPath(id), durationMs: durationMs(record, task) }
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null
}

/** @param {...unknown} values */
function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) return value
  }
  return ''
}

/** @param {string} id */
export function repoPath(id) {
  if (!id) return ''
  const abs = isAbsolute(id) ? id : resolve(process.cwd(), id)
  const rel = relative(process.cwd(), abs).split(sep).join('/')
  if (!rel || rel.startsWith('..')) return id.split('\\').join('/')
  return rel
}

/**
 * @param {Record<string, unknown>} module
 * @param {Record<string, unknown>} task
 */
function durationMs(module, task) {
  const result = isRecord(task.result) ? task.result : null
  if (result && Number.isFinite(Number(result.duration))) return Math.max(0, Math.round(Number(result.duration)))
  const diagnosed = diagnosticDuration(task) ?? diagnosticDuration(module)
  if (diagnosed != null) return diagnosed
  const tests = collectTests(task)
  const spans = tests
    .map((test) => {
      const testResult = isRecord(test.result) ? test.result : null
      if (!testResult) return null
      const start = Number(testResult.startTime)
      const duration = Number(testResult.duration)
      if (!Number.isFinite(start)) return null
      return { start, end: start + (Number.isFinite(duration) ? duration : 0) }
    })
    .filter((span) => span !== null)
  if (spans.length > 0) {
    const start = Math.min(...spans.map((span) => span.start))
    const end = Math.max(...spans.map((span) => span.end))
    return Math.max(0, Math.round(end - start))
  }
  return 0
}

/** @param {Record<string, unknown>} value */
function diagnosticDuration(value) {
  const diagnostic = value.diagnostic
  const report = typeof diagnostic === 'function' ? diagnostic.call(value) : diagnostic
  if (!isRecord(report) || !Number.isFinite(Number(report.duration))) return null
  return Math.max(0, Math.round(Number(report.duration)))
}

/** @param {Record<string, unknown>} task */
function collectTests(task) {
  /** @type {Record<string, unknown>[]} */
  const tests = []
  /** @param {unknown} node */
  const walk = (node) => {
    if (!isRecord(node)) return
    if (isRecord(node.result) && (typeof node.name === 'string' || typeof node.filepath === 'string') && !Array.isArray(node.tasks) && node !== task) {
      if (node.type === 'test' || node.mode) tests.push(node)
    }
    const children = Array.isArray(node.tasks) ? node.tasks : Array.isArray(node.suites) ? node.suites : []
    for (const child of children) walk(child)
  }
  walk(task)
  return tests
}

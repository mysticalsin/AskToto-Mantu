/**
 * After logInBackground() a main.log line never holds the main process, nor does an audit record while the disk hangs,
 * and nothing is lost or comes back: the real electron-log writes into a made-up profile.
 */
import fs, { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// eslint-disable-next-line no-restricted-imports -- the checker is deliberately the operator's own script
import { verifyAuditLines } from '../../scripts/verify-audit-log.mjs'

/** Set `next` to keep the next background append on its way until the promise resolves. */
const held = vi.hoisted((): { next: Promise<void> | null } => ({ next: null }))

vi.mock('electron')
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    appendFile: async (...args: Parameters<typeof actual.appendFile>): Promise<void> => {
      const gate = held.next
      held.next = null
      await gate
      await actual.appendFile(...args)
    }
  }
})

const roots: string[] = []
let logger: typeof import('./logger') | undefined

/** A logger of its own per test, with one line already on the disk, as in the app before the first window. */
async function started() {
  const userData = mkdtempSync(join(tmpdir(), 'metis-log-background-'))
  roots.push(userData)
  vi.stubEnv('ASKTOTO_USERDATA', userData)
  vi.resetModules()
  logger = await import('./logger')
  logger.mainLog.info('first')
  const logs = join(userData, 'logs')
  const read = (name = 'main.log'): string =>
    existsSync(join(logs, name)) ? readFileSync(join(logs, name), 'utf8') : ''
  return { ...logger, logs, read }
}

afterEach(() => {
  logger?.finishLog() // electron-log keeps its file objects from one import of the logger to the next
  vi.unstubAllEnvs()
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true })
})

const nextEvent = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
/** The real disk of a busy test machine can take seconds. */
const onDisk = (expected: () => void): Promise<void> => vi.waitFor(expected, { timeout: 15_000 })

describe('main.log after logInBackground()', () => {
  it('makes no synchronous file call for a line, which is on the disk soon after', async () => {
    const { logInBackground, mainLog, read } = await started()
    const spies = [
      vi.spyOn(fs, 'writeFileSync'),
      vi.spyOn(fs, 'appendFileSync'),
      vi.spyOn(fs, 'statSync'),
      vi.spyOn(fs, 'mkdirSync')
    ]
    syncBuiltinESMExports() // named imports of node:fs see the spies too
    const calls = (): number => spies.reduce((total, spy) => total + spy.mock.calls.length, 0)
    try {
      mainLog.info('at once')
      expect(calls()).toBeGreaterThan(0) // the spies do see a line that is written at once
      logInBackground()
      spies.forEach((spy) => spy.mockClear())
      mainLog.info('in the background')
      expect(calls()).toBe(0)
    } finally {
      spies.forEach((spy) => spy.mockRestore())
      syncBuiltinESMExports()
    }
    expect(read()).not.toContain('in the background')
    await onDisk(() => expect(read()).toContain('in the background'))
  })

  it('makes the log folder again when it was removed while the app runs', async () => {
    const { logInBackground, mainLog, logs, read } = await started()
    logInBackground()
    rmSync(logs, { recursive: true, force: true })
    mainLog.info('after the removal')
    await onDisk(() => expect(read()).toContain('after the removal'))
  })

  it('finishLog() writes what still waits at once, and every later line at once', async () => {
    const { logInBackground, finishLog, mainLog, read } = await started()
    logInBackground()
    mainLog.info('still waiting')
    finishLog()
    expect(read()).toContain('still waiting')
    mainLog.info('after the end')
    expect(read()).toContain('after the end')
    await nextEvent()
    expect(read().split('still waiting')).toHaveLength(2)
  })

  it('finishLog() makes the log folder again too', async () => {
    const { logInBackground, finishLog, mainLog, logs, read } = await started()
    logInBackground()
    rmSync(logs, { recursive: true, force: true })
    mainLog.info('the last line')
    finishLog()
    expect(read()).toContain('the last line')
  })

  it('an erasure leaves no line logged before it, neither one on its way nor one still waiting', async () => {
    const { logInBackground, clearMainLogFile, mainLog, read } = await started()
    logInBackground()
    let arrive = (): void => undefined
    held.next = new Promise<void>((resolve) => {
      arrive = resolve
    })
    mainLog.info('on its way')
    await nextEvent()
    mainLog.info('not sent yet')
    const erased = clearMainLogFile()
    await nextEvent()
    arrive()
    await erased
    mainLog.info('after the erasure')
    await onDisk(() => expect(read()).toContain('after the erasure'))
    expect(read()).not.toContain('first')
    expect(read()).not.toContain('on its way')
    expect(read()).not.toContain('not sent yet')
  })

  it('still rotates once the file passes its size', async () => {
    const { logInBackground, mainLog, read } = await started()
    const { maxSize } = mainLog.transports.file
    mainLog.transports.file.maxSize = 300
    try {
      logInBackground()
      mainLog.info('x'.repeat(400)) // only the counter knows of it before it is on the disk
      mainLog.info('into the new file')
      expect(read('main.old.log')).toContain('first')
      await onDisk(() => expect(read()).toContain('into the new file'))
    } finally {
      mainLog.transports.file.maxSize = maxSize
    }
  })

  it('leaves the record of a security action on the disk when the call returns', async () => {
    const { logInBackground, auditLog, read } = await started()
    logInBackground()
    auditLog('key.set', { probe: 'audit at once' })
    expect(read('audit.log')).toContain('audit at once')
  })
})

describe('the audit record of everyday work', () => {
  it('makes no synchronous file call, because the disk may have stopped a moment ago, and is there soon after', async () => {
    const { logInBackground, auditLog, read } = await started()
    auditLog('llm.call', { probe: 'before the background' }) // the file and its chain are loaded
    logInBackground()
    const calls: string[] = []
    const spies = (['writeFileSync', 'mkdirSync', 'statSync'] as const).map((name) =>
      vi.spyOn(fs, name).mockImplementation((...args: unknown[]) => {
        calls.push(`${name} ${String(args[0])}`)
        return undefined as never
      })
    )
    syncBuiltinESMExports()
    try {
      auditLog('llm.call', { probe: 'an answer' })
      auditLog('capture.screen', { probe: 'a screen' })
    } finally {
      spies.forEach((spy) => spy.mockRestore())
      syncBuiltinESMExports()
    }
    expect(calls).toEqual([])
    await onDisk(() => expect(read('audit.log')).toContain('a screen'))
    const lines = read('audit.log').split(/\r?\n/).filter(Boolean)
    expect(verifyAuditLines(lines)).toMatchObject({ ok: true, chained: 3 })
  })

  it('is written before the record of a security action that follows it, and only once', async () => {
    const { logInBackground, auditLog, read } = await started()
    logInBackground()
    auditLog('llm.call', { probe: 'an answer' })
    expect(read('audit.log')).not.toContain('an answer')
    auditLog('transcript.deleted', { probe: 'a deletion' })
    auditLog('llm.call', { probe: 'the next answer' })
    const probes = (): string[] =>
      read('audit.log')
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => (JSON.parse(line) as { probe: string }).probe)
    expect(probes()).toEqual(['an answer', 'a deletion'])
    await onDisk(() => expect(probes()).toEqual(['an answer', 'a deletion', 'the next answer']))
    expect(verifyAuditLines(read('audit.log').split(/\r?\n/).filter(Boolean))).toMatchObject({ ok: true, chained: 3 })
  })
})

describe('the audit record of anything else', () => {
  it('never waits, not even under a name that nobody has listed', async () => {
    const { logInBackground, auditLog, read } = await started()
    logInBackground()
    for (const event of [
      'diagnostics.export',
      'connector.executed',
      'command.confirmed',
      'brain.index.preserved_delete',
      'recall.open',
      'a.name.added.later'
    ]) {
      auditLog(event as never, { probe: `about ${event}` } as never)
      expect(read('audit.log')).toContain(`about ${event}`)
    }
  })
})

describe('the audit log while the disk hangs', () => {
  let clock = 0
  beforeEach(() => {
    clock = 0
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
  })
  afterEach(() => vi.restoreAllMocks())

  /** The app has asked the disk something, and there is no answer until `answer` is called. */
  async function hanging(): Promise<{ answer: () => Promise<void> }> {
    const { askLater } = await import('./infra/storage/disk-answers')
    let give = (): void => undefined
    const question = askLater(
      () =>
        new Promise<void>((resolve) => {
          give = resolve
        })
    )
    await nextEvent()
    clock += 100
    return {
      answer: async () => {
        give()
        await question
      }
    }
  }

  it('lets a record wait in memory, then writes it in order, with the time it happened, in an unbroken chain', async () => {
    const { logInBackground, auditLog, read } = await started()
    logInBackground()
    auditLog('key.set', { probe: 'before' })
    const disk = await hanging()
    auditLog('llm.call', { probe: 'first question' })
    auditLog('llm.call', { probe: 'second question' })
    const happened = new Date().toISOString()
    expect(read('audit.log')).toContain('before')
    expect(read('audit.log')).not.toContain('question')
    await new Promise((resolve) => setTimeout(resolve, 20))
    await disk.answer()
    await onDisk(() => expect(read('audit.log')).toContain('second question'))
    const lines = read('audit.log').split(/\r?\n/).filter(Boolean)
    expect(verifyAuditLines(lines)).toMatchObject({ ok: true, chained: 3 })
    const records = lines.map((line) => JSON.parse(line) as { ts: string; probe: string })
    expect(records.map(({ probe }) => probe)).toEqual(['before', 'first question', 'second question'])
    expect(records[2].ts <= happened).toBe(true)
  })

  it('writes what still waits at once when the app ends', async () => {
    const { logInBackground, finishLog, auditLog, read } = await started()
    logInBackground()
    const disk = await hanging()
    auditLog('llm.call', { probe: 'the last question' })
    expect(read('audit.log')).not.toContain('the last question')
    finishLog()
    expect(read('audit.log')).toContain('the last question')
    await disk.answer()
    await nextEvent()
    expect(read('audit.log').split('the last question')).toHaveLength(2)
  })

  it('asks the disk before it writes a stall, which most often comes from the disk', async () => {
    const { logInBackground, auditLog, read } = await started()
    logInBackground()
    auditLog('app.stall', { bootId: 'boot-1', durationMs: 21_000 })
    expect(read('audit.log')).not.toContain('app.stall')
    await onDisk(() => expect(read('audit.log')).toContain('"durationMs":21000'))
  })
})

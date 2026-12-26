import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, readFile: vi.fn(actual.readFile), stat: vi.fn(actual.stat) }
})

type KnownFiles = typeof import('./known-files')

/** A look that has its answer has put it in place by the next turn of the event loop. */
const landed = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
const never = (): Promise<string> => new Promise<string>(() => undefined)

describe('what the app knows about its few small files', () => {
  let files: KnownFiles
  let folder: string
  let file: string
  let clock: number
  /** What the disk says now, for the questions that are asked with stand-ins. */
  let onDisk: string

  beforeEach(async () => {
    vi.resetModules()
    files = await import('./known-files')
    folder = mkdtempSync(join(tmpdir(), 'metis-known-files-'))
    file = join(folder, 'settings.json')
    onDisk = 'first'
    clock = 5_000
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(folder, { recursive: true, force: true })
  })

  const reading = () => vi.fn(() => onDisk)
  const looking = () => vi.fn(async () => onDisk)

  it('reads the disk for every question until main says to answer from memory', () => {
    const now = reading()
    const later = looking()
    expect(files.knownFile('text', file, now, later)).toBe('first')
    onDisk = 'second'
    expect(files.knownFile('text', file, now, later)).toBe('second')
    expect(now).toHaveBeenCalledTimes(2)
    expect(later).not.toHaveBeenCalled()
  })

  it('reads at once for the first question only, and a change counts once a look after a second has landed', async () => {
    files.answerFromMemory()
    const now = reading()
    const later = looking()
    const ask = (): string => files.knownFile('text', file, now, later)
    expect(ask()).toBe('first')
    onDisk = 'second'
    clock += 999
    for (let asked = 0; asked < 50; asked += 1) expect(ask()).toBe('first')
    expect(later).not.toHaveBeenCalled()
    clock += 1
    expect(ask()).toBe('first') // the question that starts the look does not wait for it
    await landed()
    expect(ask()).toBe('second')
    expect(now).toHaveBeenCalledTimes(1)
    expect(later).toHaveBeenCalledTimes(1)
  })

  it('does not wait for a look that never ends, does not ask twice, and keeps the last answer', async () => {
    files.answerFromMemory()
    const now = reading()
    const later = vi.fn(never)
    expect(files.knownFile('text', file, now, later)).toBe('first')
    onDisk = 'second'
    for (let second = 0; second < 5; second += 1) {
      clock += 1_000
      expect(files.knownFile('text', file, now, later)).toBe('first')
      await landed()
    }
    expect(now).toHaveBeenCalledTimes(1)
    expect(later).toHaveBeenCalledTimes(1)
  })

  it('keeps the last answer when a look fails, and asks again a second later', async () => {
    files.answerFromMemory()
    const later = vi.fn(async (): Promise<string> => {
      throw new Error('no answer')
    })
    const ask = (): string => files.knownFile('text', file, reading(), later)
    ask()
    clock += 1_000
    ask()
    await landed()
    expect(ask()).toBe('first')
    clock += 999
    expect(ask()).toBe('first')
    expect(later).toHaveBeenCalledTimes(1)
    clock += 1
    ask()
    expect(later).toHaveBeenCalledTimes(2)
  })

  it('reads again after our own write to the file or to its folder, and not for a neighbour', () => {
    files.answerFromMemory()
    const ask = (): string => files.knownFile('text', file, reading(), never)
    expect(ask()).toBe('first')
    onDisk = 'second'
    files.forgetKnownFiles(join(folder, 'settings')) // a path that only begins the same way
    files.forgetKnownFiles(folder.slice(0, -1))
    expect(ask()).toBe('first')
    files.forgetKnownFiles(file)
    expect(ask()).toBe('second')
    onDisk = 'third'
    files.forgetKnownFiles(folder)
    expect(ask()).toBe('third')
  })

  it('does not let a look that was under way bring the old answer back after our write', async () => {
    files.answerFromMemory()
    let answer: (value: string) => void = () => undefined
    const later = (): Promise<string> => new Promise<string>((resolve) => (answer = resolve))
    const ask = (): string => files.knownFile('text', file, reading(), later)
    ask()
    clock += 1_000
    ask()
    onDisk = 'written by us'
    files.forgetKnownFiles(file)
    expect(ask()).toBe('written by us')
    answer('first')
    await landed()
    expect(ask()).toBe('written by us')
  })

  it('takes a missing file as an answer, and any other error as no answer', async () => {
    await expect(files.textLater(file)).resolves.toBeNull()
    await expect(files.statLater(file)).resolves.toBeNull()
    // A folder where the file should be: something is there, but it gives no text.
    await expect(files.textLater(folder)).rejects.toThrow()

    files.answerFromMemory()
    writeFileSync(file, '1')
    expect(files.knownToExist(file)).toBe(true)
    rmSync(file)
    expect(existsSync(file)).toBe(false)
    clock += 1_000
    expect(files.knownToExist(file)).toBe(true)
    await vi.waitFor(() => expect(files.knownToExist(file)).toBe(false), { timeout: 15_000 })
  })

  it('looks one file after another, so a disk that hangs holds one worker thread', async () => {
    writeFileSync(file, 'text')
    vi.mocked(stat).mockClear()
    let fail: (error: Error) => void = () => undefined
    vi.mocked(readFile).mockImplementationOnce(() => new Promise<string>((_, reject) => (fail = reject)))
    const first = files.textLater(file)
    const second = files.statLater(file)
    await landed()
    expect(stat).not.toHaveBeenCalled()
    fail(new Error('the drive gave up'))
    await expect(first).rejects.toThrow('the drive gave up')
    // A failed look does not stop the ones behind it.
    await expect(second).resolves.not.toBeNull()
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const question = vi.hoisted(() => vi.fn<(path: string) => Promise<unknown>>())
const pause = vi.hoisted(() => vi.fn<(ms: number) => Promise<void>>(async () => undefined))

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs/promises')>()),
  stat: question
}))
vi.mock('node:timers/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:timers/promises')>()),
  setTimeout: pause
}))

const nextEvent = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

describe('what the disk says by the way it answers', () => {
  let disk: typeof import('./disk-answers')
  let clock: number
  let written: number[]
  const record = (n: number) => (): void => void written.push(n)

  beforeEach(async () => {
    vi.resetModules()
    disk = await import('./disk-answers')
    clock = 0
    written = []
    question.mockReset().mockResolvedValue(undefined)
    pause.mockClear()
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
  })
  afterEach(() => vi.restoreAllMocks())

  it('is slow once a question waits a tenth of a second, until the next quick answer', async () => {
    let answer = (): void => undefined
    const look = disk.askLater(
      () =>
        new Promise<void>((resolve) => {
          answer = resolve
        })
    )
    await nextEvent()
    clock = 99
    expect(disk.diskIsSlow()).toBe(false)
    clock = 100
    expect(disk.diskIsSlow()).toBe(true)
    answer()
    await look
    expect(disk.diskIsSlow()).toBe(true)
    await disk.askLater(async () => undefined)
    expect(disk.diskIsSlow()).toBe(false)
  })

  it('asks one question for all records that wait, and writes them in order after a quick answer', async () => {
    let answer = (): void => undefined
    question.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          answer = resolve
        })
    )
    for (const n of [1, 2, 3]) disk.onceDiskAnswers('/profile', record(n))
    await nextEvent()
    expect(question).toHaveBeenCalledTimes(1)
    clock = 20_000
    expect(written).toEqual([])
    answer()
    await vi.waitFor(() => expect(written).toEqual([1, 2, 3]))
    expect(question).toHaveBeenCalledTimes(2)
    expect(pause).toHaveBeenCalledTimes(1)
  })

  it('writes them on a disk that is slow all the time too', async () => {
    question.mockImplementation(async () => {
      clock += 130
    })
    disk.onceDiskAnswers('/profile', record(1))
    await vi.waitFor(() => expect(written).toEqual([1]))
    expect(question).toHaveBeenCalledTimes(10)
  })

  it('writes them at once, and only once, when the app ends', async () => {
    let answer = (): void => undefined
    question.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          answer = resolve
        })
    )
    disk.onceDiskAnswers('/profile', record(1))
    await nextEvent()
    disk.runWaitingRecords()
    expect(written).toEqual([1])
    answer()
    await nextEvent()
    await nextEvent()
    expect(written).toEqual([1])
  })
})

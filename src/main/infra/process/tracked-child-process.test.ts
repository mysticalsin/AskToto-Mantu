/** A one-shot CLI child is not ended with the app on every system, so quit has to signal the ones still running. */
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import type { ChildProcess, SpawnOptions } from 'node:child_process'

interface Tracked {
  spawn(command: string, args: readonly string[], options: SpawnOptions): ChildProcess
  spawnUntracked(command: string, args: readonly string[], options: SpawnOptions): ChildProcess
  execFile(command: string, args: readonly string[], done: () => void): ChildProcess
  stopTrackedChildren(): void
}

describe('tracked child processes', () => {
  it('signals a child that is still running and leaves finished ones alone', async () => {
    const path = './tracked-child-process'
    const { spawn, stopTrackedChildren } = (await import(/* @vite-ignore */ path)) as Tracked
    const done = spawn(process.execPath, ['-e', ''], {})
    await new Promise((resolve) => done.once('exit', resolve))
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {})
    const ended = new Promise((resolve) => child.once('exit', resolve))
    stopTrackedChildren()
    await ended
    expect(child.exitCode === 0).toBe(false)
    expect(done.killed).toBe(false)
  })

  const load = async (): Promise<Tracked> => {
    const path = './tracked-child-process'
    return (await import(/* @vite-ignore */ path)) as Tracked
  }
  const forever = ['-e', 'setInterval(() => {}, 1000)']

  it('signals a child started through execFile, also when promisified', async () => {
    const { execFile, stopTrackedChildren } = await load()
    const plain = execFile(process.execPath, forever, () => undefined)
    const promised = (promisify(execFile as never) as (...a: unknown[]) => Promise<unknown>)(process.execPath, forever)
    // Windows ends the whole tree with `taskkill /F` (exit code 1); elsewhere the child object is killed.
    const signalled = process.platform === 'win32' ? { code: 1, killed: false } : { killed: true }
    const rejected = expect(promised).rejects.toMatchObject(signalled)
    const ended = new Promise((resolve) => plain.once('exit', resolve))
    stopTrackedChildren()
    await ended
    await rejected
  }, 15_000)

  it('leaves a global install running', async () => {
    const { spawnUntracked, stopTrackedChildren } = await load()
    const child = spawnUntracked(process.execPath, forever, {})
    stopTrackedChildren()
    expect(child.killed).toBe(false)
    child.kill()
  })
})

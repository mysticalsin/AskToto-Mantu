/** A one-shot CLI child is not ended with the app on every system, so quit has to signal the ones still running. */
import { describe, expect, it } from 'vitest'
import type { ChildProcess, SpawnOptions } from 'node:child_process'

interface Tracked {
  spawn(command: string, args: readonly string[], options: SpawnOptions): ChildProcess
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
})

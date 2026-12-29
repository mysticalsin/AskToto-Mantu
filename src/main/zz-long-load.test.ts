import { join } from 'node:path'
import { expect, it, vi } from 'vitest'

vi.mock('electron')
import { isPathAdminOnlyWritableAsync } from './win-security'

// Throwaway: the main thread is busy for longer than the time limit, as while a slow PC loads the app.
it('an answer that is ready while the main thread is busy for longer than the limit still counts', async () => {
  const tool = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe')
  for (let i = 0; i < 4; i++) {
    const at = performance.now()
    console.log('LONGLOAD warm', await isPathAdminOnlyWritableAsync(tool), Math.round(performance.now() - at), 'ms')
  }
  const answers: boolean[] = []
  for (let i = 0; i < 3; i++) {
    const at = performance.now()
    const answer = isPathAdminOnlyWritableAsync(tool)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 9_000)
    answers.push(await answer)
    console.log('LONGLOAD busy for 9 s, answer', answers.at(-1), Math.round(performance.now() - at), 'ms')
  }
  expect(answers).toEqual([true, true, true])
}, 120_000)

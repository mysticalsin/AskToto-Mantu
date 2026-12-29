import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'

vi.mock('electron')
import { isPathAdminOnlyWritableAsync, readAclForTest } from './win-security'

// Throwaway: the main thread is busy for longer than the time limit, as while a slow PC loads the app.
it('an answer that is ready while the main thread is busy for longer than the limit still counts', async () => {
  const dir = mkdtempSync(join(process.env.ProgramData ?? 'C:\\ProgramData', 'zz-long-load-'))
  const file = join(dir, 'made-up.json')
  writeFileSync(file, '{}')
  const icacls = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe')
  execFileSync(icacls, [file, '/inheritance:r', '/grant:r', '*S-1-5-32-544:(F)', '*S-1-5-18:(F)'], { stdio: 'pipe' })
  execFileSync(icacls, [file, '/setowner', '*S-1-5-32-544'], { stdio: 'pipe' })
  console.log('LONGLOAD the file', JSON.stringify(readAclForTest(file)))
  try {
    for (let i = 0; i < 4; i++) {
      const at = performance.now()
      console.log('LONGLOAD warm', await isPathAdminOnlyWritableAsync(file), Math.round(performance.now() - at), 'ms')
    }
    const answers: boolean[] = []
    for (let i = 0; i < 3; i++) {
      const at = performance.now()
      const answer = isPathAdminOnlyWritableAsync(file)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 9_000)
      answers.push(await answer)
      console.log('LONGLOAD busy for 9 s, answer', answers.at(-1), Math.round(performance.now() - at), 'ms')
    }
    expect(answers).toEqual([true, true, true])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 120_000)

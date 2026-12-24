import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sweepStaleTempFiles } from './decrypted-temp-files'

vi.mock('electron')

// At start, the clear copies a killed session left in the temp folder are removed, behind the app's back.
describe('clean-up of the temp folder at start', () => {
  let temp: string
  const earlier = new Date(performance.timeOrigin - 60_000)
  /** A file from before this session began, unless another time is given. */
  const file = (name: string, written = earlier): string => {
    const path = join(temp, name)
    writeFileSync(path, 'x')
    utimesSync(path, written, written)
    return path
  }

  beforeEach(() => {
    temp = mkdtempSync(join(tmpdir(), 'metis-sweep-'))
    vi.mocked(app.getPath).mockReturnValue(temp)
  })

  afterEach(() => {
    rmSync(temp, { recursive: true, force: true })
  })

  it('removes only our own clear copies, without holding the app', async () => {
    const ours = [file('asktoto-0a1b-weekly.md'), file('asktoto-ff00-.md')]
    const others = [
      file('asktoto-notes-weekly.md'),
      file('asktoto-0a1b-weekly.txt'),
      file('old-asktoto-0a1b-weekly.md'),
      file('weekly.md')
    ]
    const swept = sweepStaleTempFiles()
    expect(ours.map((path) => existsSync(path))).toEqual([true, true])
    await swept
    expect(ours.map((path) => existsSync(path))).toEqual([false, false])
    expect(others.map((path) => existsSync(path))).toEqual([true, true, true, true])
  })

  it('leaves a copy that this session has opened while the list was on its way', async () => {
    const left = file('asktoto-0a1b-weekly.md')
    const opened = file('asktoto-0c2d-weekly.md', new Date())
    await sweepStaleTempFiles()
    expect(existsSync(left)).toBe(false)
    expect(existsSync(opened)).toBe(true)
  })

  it('removes a copy from ahead of a clock that was set back', async () => {
    const left = file('asktoto-0a1b-weekly.md', new Date(Date.now() + 3_600_000))
    await sweepStaleTempFiles()
    expect(existsSync(left)).toBe(false)
  })

  it('goes on to the next file when one cannot be removed', async () => {
    // A folder under such a name cannot be unlinked on any system.
    mkdirSync(join(temp, 'asktoto-00-held.md'))
    utimesSync(join(temp, 'asktoto-00-held.md'), earlier, earlier)
    const next = file('asktoto-ff-next.md')
    await sweepStaleTempFiles()
    expect(existsSync(next)).toBe(false)
  })

  it('ends quietly when the temp folder cannot be read', async () => {
    vi.mocked(app.getPath).mockReturnValue(join(temp, 'not-there'))
    await expect(sweepStaleTempFiles()).resolves.toBeUndefined()
  })
})

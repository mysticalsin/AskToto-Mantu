// The walk of the packaged app presses buttons that move. Here: a press is repeated when the button had moved away
// before the click arrived, and never when it still stood there.
// And the count of what crashed on the way, on made-up folders and made-up event texts.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { aimAt, placeOf, pressWhereItIs, untilStill } from './lib/walk-session.mjs'

/** A page with one button of 20 by 20 pixels. */
function pageWith(label: string) {
  const button = {
    label,
    top: 361,
    disabled: false,
    isConnected: true,
    getClientRects: () => [1],
    getAttribute: () => button.label,
    scrollIntoView: () => {},
    getBoundingClientRect: () => ({
      x: 680,
      y: button.top,
      width: 20,
      height: 20,
      left: 680,
      right: 700,
      top: button.top,
      bottom: button.top + 20
    })
  }
  const window: { __moved?: boolean | null } = {}
  let onClick = (_event: { clientX: number; clientY: number }): void => {}
  const run = (expression: string): unknown =>
    new Function('document', 'window', 'addEventListener', `return ${expression}`)(
      { querySelectorAll: () => [button] },
      window,
      (_type: string, listener: typeof onClick) => {
        onClick = listener
      }
    )
  return { button, window, run, click: (clientX: number, clientY: number) => onClick({ clientX, clientY }) }
}

describe('a press on a button that can move', () => {
  it('is repeated when the button had moved away, and only then', async () => {
    let done = 0
    let waits: number[] = []
    const press = (moved: (boolean | null | undefined)[]): Promise<number> => {
      done = 0
      waits = []
      return pressWhereItIs(
        'Stop meeting',
        async () => {
          done++
        },
        async () => moved[done - 1],
        async () => {
          waits.push(done)
        }
      )
    }
    expect([await press([true, false]), done]).toEqual([1, 2])
    // Not at once: the button is given the time to come to rest after the press that missed it.
    expect(waits).toEqual([1])
    // It stood still: a second press would hide that the app ignored the first.
    expect([await press([false, false]), done]).toEqual([0, 1])
    // The page did not say, for one because the press ended it: a second press could undo the first.
    expect([await press([null, false]), done]).toEqual([0, 1])
    expect([await press([undefined, false]), done]).toEqual([0, 1])
    await expect(press([true, true, true, false])).rejects.toThrow('"Stop meeting" had moved away')
    expect(done).toBe(3)
  })

  it('waits until the button rests, and not for ever', async () => {
    const looksAt = async (placeAt: (look: number) => string | null): Promise<number> => {
      let looks = 0
      await untilStill(
        async () => placeAt(looks++),
        async () => {}
      )
      return looks
    }
    const slide = ['344,361', '344,427', '344,466']
    expect(await looksAt((look) => slide[look] ?? '344,466')).toBe(4)
    // Gone is a place too: the press then says that there is nothing to press.
    expect(await looksAt(() => null)).toBe(2)
    expect(await looksAt((look) => `344,${look}`)).toBe(40)
  })

  it('looks where a button is without touching the page', () => {
    const { button, window, run } = pageWith('New meeting')
    button.scrollIntoView = () => {
      throw new Error('only a press may scroll')
    }
    expect(run(placeOf('New meeting'))).toBe('680,361')
    button.top = 427.4
    expect(run(placeOf('New meeting'))).toBe('680,427')
    expect(run(placeOf('Stop meeting'))).toBeNull()
    expect(window.__moved).toBeUndefined()
  })

  it('the page tells a button that moved from one that stands still', () => {
    const { button, window, run, click } = pageWith('Stop meeting')
    expect(run(aimAt('Stop meeting'))).toEqual([690, 371])
    expect(window.__moved).toBeNull()
    button.top = 427
    click(690, 371)
    expect(window.__moved).toBe(true)

    // Pressed where it is, whatever lies over it and whatever the click makes of its label.
    expect(run(aimAt('Stop meeting'))).toEqual([690, 437])
    button.label = 'Start listening'
    click(690, 437)
    expect(window.__moved).toBe(false)

    // Gone, not moved: there is nothing to press again.
    button.label = 'Stop meeting'
    run(aimAt('Stop meeting'))
    button.isConnected = false
    button.label = 'Start listening'
    click(690, 437)
    expect(window.__moved).toBe(false)
  })
})

describe('what crashed on the way', () => {
  // The specifier is built at run time, so this file type-checks before the module exists.
  const load = async (name: string): Promise<any> => import(/* @vite-ignore */ `./${name}`)

  it('counts dumps, unclean ends the check did not force and event entries that name a program of the app', async () => {
    const { crashCounter } = await load('lib/crash-count.mjs')
    const base = mkdtempSync(join(tmpdir(), 'metis-crash-count-'))
    try {
      const profile = join(base, 'user data')
      const install = join(base, 'app')
      for (const folder of [join(profile, 'logs'), join(install, 'resources')]) mkdirSync(folder, { recursive: true })
      writeFileSync(join(install, 'Metis.exe'), '')
      writeFileSync(join(install, 'resources', 'metis-helper.exe'), '')
      const log = (file: string, ...records: object[]) =>
        writeFileSync(join(profile, 'logs', file), records.map((record) => `${JSON.stringify(record)}\n`).join(''))
      const started = (bootId: string, prevBootId?: string, prevShutdown = 'unknown') => ({
        event: 'app.started',
        bootId,
        prevBootId,
        prevShutdown
      })
      let output = ''
      const counter = crashCounter({
        exe: join(install, 'Metis.exe'),
        profile,
        platform: 'win32',
        events: () => output
      })

      // Nothing there, then an end the check forced itself.
      expect(counter.count().pass).toBe(true)
      log('audit-1.log', started('a'))
      counter.endedByCheck()
      log('audit.log', started('b', 'a', 'unclean'), { event: 'app.shutdown.clean', bootId: 'b' })
      expect(counter.count()).toEqual({
        pass: true,
        detail:
          '0 crash dumps; 0 unclean ends not forced by the check (run log: 1 clean, 1 unclean); 0 Windows error entries'
      })

      // An end nobody asked for, a dump, and one entry, which PowerShell writes as a plain text.
      log('audit.log', started('b', 'a', 'unclean'), started('c', 'b', 'unclean'))
      mkdirSync(join(profile, 'Crashpad', 'reports'), { recursive: true })
      writeFileSync(join(profile, 'Crashpad', 'reports', 'one.dmp'), '')
      writeFileSync(join(profile, 'Crashpad', 'settings.dat'), '')
      output = JSON.stringify('Faulting application name: Metis.exe, version: 1.0.0.0')
      expect(counter.count()).toEqual({
        pass: false,
        detail:
          '1 crash dumps; 1 unclean ends not forced by the check (run log: 0 clean, 2 unclean); 1 Windows error entries naming Metis.exe'
      })

      // A list: other programs, also ones whose name only ends or begins like ours, are not counted.
      output = JSON.stringify([
        'Faulting application name: OtherMetis.exe',
        'Faulting application name: notepad.exe',
        'P1: metis-helper.exe P2: 1.0'
      ])
      expect(counter.count().detail).toContain('1 Windows error entries naming metis-helper.exe')
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('is a row of the walk and of the long use', async () => {
    for (const script of ['windows-walk.mjs', 'windows-long-use.mjs']) {
      expect((await load(script)).ROWS.crashes).toBe('Crashes on the way')
    }
  })
})

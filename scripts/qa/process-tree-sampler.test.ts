import { describe, expect, it } from 'vitest'
import {
  isChordHelperCommand,
  parsePsResourceRows,
  parsePsTime,
  sampleTree,
  totalRss
} from './process-tree-sampler.mjs'

describe('process tree sampler', () => {
  it('parses ps TIME in every shape', () => {
    expect(parsePsTime('0:01.50')).toBe(1.5)
    expect(parsePsTime('12:34.00')).toBe(754)
    expect(parsePsTime('1:02:03')).toBe(3723)
    expect(parsePsTime('2-03:04:05')).toBe(2 * 86_400 + 3 * 3600 + 4 * 60 + 5)
    expect(parsePsTime('garbage')).toBeNaN()
  })

  it('parses resource rows including commands with spaces', () => {
    const rows = parsePsResourceRows(
      [
        '  100  204800  0:12.34 /s/Applications/Metis QA.app/Contents/MacOS/Metis QA',
        ' 101 51200 1:00.00 /x/Helper (Renderer) --type=renderer',
        'noise',
        ''
      ].join('\n')
    )
    expect(rows.get(100)).toEqual({
      rssBytes: 204800 * 1024,
      cpuSeconds: 12.34,
      command: '/s/Applications/Metis QA.app/Contents/MacOS/Metis QA'
    })
    expect(rows.get(101)?.command).toContain('--type=renderer')
    expect(rows.size).toBe(2)
  })

  it('samples the owned tree structurally and classifies helpers', () => {
    const root = '/s/Applications/Metis QA.app'
    const table = [
      { pid: 100, ppid: 1, startedMs: 1000, exe: `${root}/Contents/MacOS/Metis QA`, role: 'Metis QA' },
      {
        pid: 101,
        ppid: 100,
        startedMs: 1100,
        exe: `${root}/Contents/Frameworks/Metis QA Helper (Renderer).app/Contents/MacOS/Metis QA Helper (Renderer)`,
        role: 'Metis QA Helper (Renderer)'
      },
      { pid: 999, ppid: 1, startedMs: 500, exe: '/usr/bin/other', role: 'other' }
    ]
    const ps = (pids: number[]) =>
      [
        pids.includes(100) ? ' 100 1000 0:01.00 Metis QA' : '',
        pids.includes(101) ? ' 101 2000 0:02.00 Helper --type=renderer' : ''
      ].join('\n')
    const sample = sampleTree({ mainPid: 100, installRoot: root, platform: 'darwin', table, ps, nowMs: 5 })
    expect(sample.mainAlive).toBe(true)
    expect(sample.processes.map((process) => [process.pid, process.kind])).toEqual([
      [100, 'main'],
      [101, 'renderer']
    ])
    expect(totalRss(sample)).toBe(3000 * 1024)
    const outsider = table[2]
    const gone = sampleTree({
      mainPid: 4242,
      installRoot: root,
      platform: 'darwin',
      table: outsider ? [outsider] : [],
      ps,
      nowMs: 5
    })
    expect(gone).toMatchObject({ mainAlive: false, processes: [] })
  })

  it('tells the chord helper apart so its CPU can be judged on its own', () => {
    const root = '/s/Applications/Metis QA.app'
    const table = [
      { pid: 100, ppid: 1, startedMs: 1000, exe: `${root}/Contents/MacOS/Metis QA`, role: 'Metis QA' },
      {
        pid: 102,
        ppid: 100,
        startedMs: 1200,
        exe: `${root}/Contents/Resources/mac-helper/metis-mac-helper`,
        role: 'metis-mac-helper'
      },
      {
        pid: 103,
        ppid: 100,
        startedMs: 1300,
        exe: `${root}/Contents/Resources/mac-helper/metis-mac-helper`,
        role: 'metis-mac-helper'
      }
    ]
    const ps = (pids: number[]) =>
      [
        pids.includes(100) ? ' 100 1000 0:01.00 Metis QA' : '',
        pids.includes(102)
          ? ` 102 500 0:00.50 ${root}/Contents/Resources/mac-helper/metis-mac-helper watch-modifiers --interval-ms 40`
          : '',
        pids.includes(103)
          ? ` 103 500 0:00.50 ${root}/Contents/Resources/mac-helper/metis-mac-helper watch-frontmost`
          : ''
      ].join('\n')
    const sample = sampleTree({ mainPid: 100, installRoot: root, platform: 'darwin', table, ps, nowMs: 5 })
    expect(sample.processes.map((process) => [process.pid, process.kind])).toEqual([
      [100, 'main'],
      [102, 'chord-helper'],
      [103, 'other']
    ])
    expect(isChordHelperCommand('metis-keywatch.exe --interval-ms 40')).toBe(true)
    expect(isChordHelperCommand('metis-mac-helper supervise watch-modifiers')).toBe(false)
  })

  it('never sums a sample with a missing RSS reading', () => {
    expect(totalRss({ processes: [{ rssBytes: 1 }, { rssBytes: null }] })).toBeNull()
  })
})

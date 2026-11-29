import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const scripts = join(dirname(fileURLToPath(import.meta.url)), '../../../../resources/speaker-names')
const js = readFileSync(join(scripts, 'meeting-ui.js'), 'utf8')
const ps = readFileSync(join(scripts, 'meeting-ui.ps1'), 'utf8')

describe('meeting UI scripts stay read-only', () => {
  it('does not click, type, write a file, or log UI text', () => {
    const banned = [
      /AXUIElementPerformAction/,
      /keystroke/,
      /SystemEvents[\s\S]{0,40}click/,
      /SendKeys/,
      /InvokePattern/,
      /SetValue/,
      /Write-Host/,
      /Add-Content/,
      /Out-File/,
      /Set-Content/,
      /console\.log/
    ]
    for (const pattern of banned) {
      expect(js).not.toMatch(pattern)
      expect(ps).not.toMatch(pattern)
    }
  })

  it('fails closed with a fixed reason and walks only the meeting processes', () => {
    expect(js).toContain('reason: \'unavailable\'')
    expect(ps).toContain('reason":"unavailable"')
    expect(js).toContain('zoom.us')
    expect(js).toContain('Microsoft Teams')
    expect(js).toContain('Google Chrome')
    expect(ps).toContain('ms-teams')
    expect(ps).toContain('UIAutomationClient')
    expect(ps).not.toContain('powershell.exe')
    const root = join(dirname(fileURLToPath(import.meta.url)), '../../../..')
    const builder = readFileSync(join(root, 'electron-builder.yml'), 'utf8')
    const stage = readFileSync(join(root, 'scripts/prepare-lean-package-stage.mjs'), 'utf8')
    const check = readFileSync(join(root, 'scripts/check-lean-package.mjs'), 'utf8')
    expect(builder).toContain('from: resources/speaker-names')
    expect(stage).toContain("copyTree('resources/speaker-names', 'speaker-names')")
    expect(check).toContain('speaker-names/meeting-ui.js')
    expect(check).toContain('speaker-names/meeting-ui.ps1')
  })

  it('caps the walk and escapes every Windows control character', () => {
    expect(js).toContain('var MAX_NODES = 32')
    expect(js).toContain('var MAX_DEPTH = 6')
    expect(js).toContain('uiElements.name()')
    expect(js).toMatch(/uiElements\.count\(\)[\s\S]{0,180}walkIndexed\(el, depth, out, budget/)
    expect(js).not.toContain('budget.n >= 400')
    expect(js).not.toContain('depth > 8')
    expect(js.match(/run\(\)/g)).toEqual(['run()'])
    expect(ps).toContain('$script:maxNodes = 32')
    expect(ps).toContain('$script:maxDepth = 6')
    expect(ps).toContain('$code -lt 32')
    expect(ps).toContain('$code -eq 127')
    expect(ps).toContain('\\u{0:x4}')
    expect(ps).not.toContain('-ge 400')
    expect(ps).not.toContain('-replace "`r"')
  })

  it('indexes a large macOS tree and limits the Windows process list', () => {
    expect(js).toContain('total > NAME_POOL')
    expect(js).toContain('function walkIndexed')
    expect(js).not.toContain('el.uiElements()')
    expect(ps).toContain('[Console]::OutputEncoding = $utf8')
    expect(ps).toContain('Get-Process -Name $procName -ErrorAction SilentlyContinue')
    expect(ps).toContain('Get-CandidateScore')
    expect(ps).not.toContain('@(Get-Process -ErrorAction SilentlyContinue)')
    expect(ps).toContain('function Score-Node')
  })

  it('ranks a wide macOS container before spending the node budget, and caps Apple Events', () => {
    expect(js).toContain('var MAX_EVENTS = 40')
    expect(js).toContain('function rankEntries(entries)')
    expect(js).toContain('budget.ev')
    const helpers = js.slice(js.indexOf('function interesting'), js.indexOf('function isLeaf'))
    const rank = new Function(`${helpers}\nreturn rankEntries(arguments[0]);`) as (
      entries: { index: number; name: string; description: string }[]
    ) => { index: number; name: string; description: string }[]
    const ranked = rank([
      { index: 0, name: 'Mute', description: '' },
      { index: 2, name: '', description: '' },
      { index: 1, name: 'Mina Cho', description: 'currently speaking' },
      { index: 3, name: 'Captions', description: '' }
    ])
    expect(ranked.map((item) => item.index)).toEqual([1, 3, 0, 2])
    const indexed = js.slice(js.indexOf('function walkIndexed'), js.indexOf('function remember'))
    expect(indexed).toContain('rankEntries(')
    const wide = js.slice(js.indexOf('if (total > NAME_POOL)'), js.indexOf('function childAt'))
    expect(wide).toContain('rankEntries(')
    expect(wide).toContain('uiElements.description()')
    const bulk = js.slice(js.indexOf('function walkContainer'), js.indexOf('function childAt'))
    expect(bulk.indexOf('isLeaf(')).toBeGreaterThan(-1)
    expect(bulk.indexOf('isLeaf(')).toBeLessThan(bulk.indexOf('uiElements[index]'))
  })

  it('scores a meeting title above a resident shell and walks only that window', () => {
    expect(js).toContain('Safari')
    const collect = js.slice(js.indexOf('function collect'), js.indexOf('function processNamed'))
    expect(collect.indexOf('candidateScore')).toBeGreaterThan(-1)
    expect(collect.indexOf('candidateScore')).toBeLessThan(collect.indexOf('walkContainer'))
    expect(collect).toContain('score > bestScore')
    const helpers = js.slice(js.indexOf('function browserMeeting'), js.indexOf('function asList'))
    const score = new Function(
      `${helpers}\nreturn candidateScore(arguments[0], arguments[1], arguments[2]);`
    ) as (title: string, frontmost: boolean, browser: boolean) => number
    expect(score('Zoom Workplace', false, false)).toBe(0)
    expect(score('Zoom Meeting', false, false)).toBe(2)
    expect(score('Microsoft Teams', true, false)).toBe(1)
    expect(score('Weekly sync | Microsoft Teams', false, false)).toBe(2)
    expect(score('Meet - Q3 planning', false, true)).toBe(2)
    expect(score('Inbox - Google Chrome', false, true)).toBe(0)
    const rows = [
      { title: 'Zoom Workplace', frontmost: false, browser: false },
      { title: 'Weekly sync | Microsoft Teams', frontmost: false, browser: false }
    ]
    let walked = ''
    let best = 0
    for (const row of rows) {
      const value = score(row.title, row.frontmost, row.browser)
      if (value > best) {
        best = value
        walked = row.title
      }
    }
    expect(walked).toBe('Weekly sync | Microsoft Teams')
    expect(ps).toContain('GetForegroundWindow')
    expect(ps).toContain('Zoom Workplace')
    const choose = ps.slice(ps.indexOf('foreach ($spec'), ps.indexOf('if ($null -eq $bestWin)'))
    expect(choose.length).toBeGreaterThan(0)
    expect(choose).not.toMatch(/\bbreak\b/)
  })

  it('opens a macOS group before it spends the fanout on leaf buttons', () => {
    expect(js).toContain('function preferGroups(entries, fanout)')
    expect(js).toContain('walkIndexed(el, depth, out, budget, MAX_CHILDREN)')
    expect(js).not.toContain('walkIndexed(el, depth, out, budget, DEEP_CHILDREN)')
    const helpers = js.slice(js.indexOf('function interesting'), js.indexOf('function charge'))
    const prefer = new Function(`${helpers}\nreturn preferGroups(rankEntries(arguments[0]), arguments[1]);`) as (
      entries: { index: number; name: string; description: string; role: string }[],
      fanout: number
    ) => { index: number }[]
    const picked = prefer(
      [
        { index: 0, name: 'Mute', description: '', role: 'AXButton' },
        { index: 1, name: 'Video', description: '', role: 'AXGroup' },
        { index: 2, name: 'Mina Cho', description: 'currently speaking', role: 'AXStaticText' }
      ],
      2
    )
    expect(picked.map((item) => item.index)).toEqual([1, 2])
  })
})

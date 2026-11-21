import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import * as scripts from './scripts'
import { MAC_OUTLOOK_PROBE_SCRIPT, MAC_OUTLOOK_READ_SCRIPT, WIN_OUTLOOK_READ_SCRIPT } from './scripts'

/** Verbs the classic Outlook dictionary is allowed to be asked for. Creating a task uses the others. */
const MAC_OUTLOOK_VERB_ALLOWLIST = ['get', 'count', 'properties'] as const
const MAC_OUTLOOK_FORBIDDEN = ['make', 'set', 'delete', 'save', 'send'] as const
const WIN_OUTLOOK_PROPERTIES = [
  'Subject',
  'Start',
  'End',
  'AllDayEvent',
  'Location',
  'Complete',
  'DueDate',
  'Name',
  'Items',
  'Folders'
] as const
const WIN_OUTLOOK_MUTATORS = ['.Save', '.Send', '.Delete', '.Move'] as const

function words(script: string, verbs: readonly string[]): string[] {
  return verbs.filter((verb) => new RegExp(`\\b${verb}\\b`, 'i').test(script))
}

function outlookTellVerbs(script: string): string[] {
  const block = script.split('tell application "Microsoft Outlook"')[1]?.split('end tell')[0] ?? ''
  return [...new Set([...block.matchAll(/\b(get|count|properties|make|set|delete|save|send)\b/gi)].map((m) => m[1].toLowerCase()))]
}

function windowsProperties(script: string): string[] {
  return [
    ...new Set(
      [...script.matchAll(/\.(Subject|Start|End|AllDayEvent|Location|Complete|DueDate|Name|Items|Folders|Body|Save|Send|Delete|Move|Sort|Restrict)\b/g)].map(
        (match) => match[1]
      )
    )
  ]
}

const EVERY_SCRIPT = Object.entries(scripts).filter(
  (entry): entry is [string, string] => entry[0].endsWith('_SCRIPT') && typeof entry[1] === 'string'
)

/** Phrases that run another program or change Outlook. Applied to every script constant, including EventKit. */
const SCRIPT_DENY = [
  'do shell script',
  'run script',
  'Invoke-Expression',
  'System Events',
  '.Reply',
  '.Forward',
  '.Copy'
] as const

describe('every local PIM script is read-only', () => {
  it('covers each script constant and rejects shell, run script, Invoke-Expression, and Reply, Forward, or Copy', () => {
    const declared = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'scripts.ts'), 'utf8').match(
      /export const [A-Z0-9_]+_SCRIPT/g
    )
    expect(EVERY_SCRIPT.map(([name]) => name).sort()).toEqual(
      ['MAC_EVENTKIT_READ_SCRIPT', 'MAC_EVENTKIT_REQUEST_SCRIPT', 'MAC_OUTLOOK_PROBE_SCRIPT', 'MAC_OUTLOOK_READ_SCRIPT', 'WIN_OUTLOOK_PROBE_SCRIPT', 'WIN_OUTLOOK_READ_SCRIPT']
    )
    expect(declared?.length).toBe(EVERY_SCRIPT.length)
    for (const [name, script] of EVERY_SCRIPT) {
      for (const phrase of SCRIPT_DENY) expect(script, `${name} ${phrase}`).not.toContain(phrase)
      for (const verb of ['reply', 'forward', 'copy']) {
        expect(script, `${name} ${verb}`).not.toMatch(new RegExp(`\\b${verb}\\b`, 'i'))
      }
    }
  })
})

describe('Outlook readers are fixed read-only scripts', () => {
  it('uses only get, count, and properties inside classic Outlook, and never make, set, delete, save, or send', () => {
    for (const script of [MAC_OUTLOOK_READ_SCRIPT, MAC_OUTLOOK_PROBE_SCRIPT]) {
      expect(words(script, MAC_OUTLOOK_FORBIDDEN), script.slice(0, 24)).toEqual([])
      expect(script).not.toContain('${')
    }
    const used = outlookTellVerbs(MAC_OUTLOOK_READ_SCRIPT)
    expect(used.length).toBeGreaterThan(0)
    expect(used.every((verb) => (MAC_OUTLOOK_VERB_ALLOWLIST as readonly string[]).includes(verb))).toBe(true)
  })

  it('reads Windows Outlook properties only and never saves, sends, deletes, or moves', () => {
    expect(WIN_OUTLOOK_MUTATORS.filter((token) => WIN_OUTLOOK_READ_SCRIPT.includes(token))).toEqual([])
    expect(WIN_OUTLOOK_READ_SCRIPT).not.toContain('${')
    expect(WIN_OUTLOOK_READ_SCRIPT).not.toMatch(/\$[A-Za-z]+\.[A-Za-z]+\s*=/)
    const used = windowsProperties(WIN_OUTLOOK_READ_SCRIPT)
    expect(used.length).toBeGreaterThan(0)
    expect(used.every((name) => (WIN_OUTLOOK_PROPERTIES as readonly string[]).includes(name))).toBe(true)
    expect(used).toEqual(expect.arrayContaining(['Subject', 'Start', 'DueDate']))
  })
})

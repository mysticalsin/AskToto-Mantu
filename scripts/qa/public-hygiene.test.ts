import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Audit R-04: this repository is public. Personal names and private program documents stay out of
// fixtures and QA data. (Only data files are read here: the architecture ratchet FF-07 forbids tests that read
// TypeScript sources by path.)
const ROOT = join(__dirname, '..', '..')
const FILES = ['scripts/qa/packaged-budgets.json', 'scripts/qa/sandbox-acceptance/capability-map.json']
const FORBIDDEN: Array<[string, RegExp]> = [
  ['the owner first name', /\bTony\b/],
  ['the owner surname', /Walteur/],
  ['a private program document reference', /MASTER-PLAN/]
]

function markdownFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...markdownFiles(full))
    else if (entry.name.endsWith('.md')) out.push(full)
  }
  return out
}

// Documented tooling paths under _relay/ that public docs may name; any other _relay/ path is private.
const ALLOWED_RELAY = /_relay\/goal-loop\//
const DOC_FORBIDDEN: Array<[string, RegExp]> = [
  ['the private AI Second Brain workspace', /AI Second Brain/],
  ['the private request board', /METIS-REQUEST-BOARD/]
]

describe('public docs hygiene (audit2 A3)', () => {
  for (const file of markdownFiles(join(ROOT, 'docs'))) {
    const rel = file.slice(ROOT.length + 1)
    it(`${rel} does not reference the private program workspace`, () => {
      const text = readFileSync(file, 'utf8')
      const hits = DOC_FORBIDDEN.filter(([, re]) => re.test(text)).map(([label]) => label)
      for (const m of text.matchAll(/\S*_relay\/\S*/g)) {
        if (!ALLOWED_RELAY.test(m[0])) hits.push(`private path ${m[0]}`)
      }
      expect(hits).toEqual([])
    })
  }
})

// N-6: real-looking personal identifiers must not creep back into unit-test fixtures. Home-directory fixtures use
// placeholder names only, and the only company-domain addresses allowed are the two generic placeholders below.
const PLACEHOLDER_HOME = new Set([
  'example-owner',
  'someone',
  'example',
  'x',
  'o',
  'me',
  'owner',
  'janedoe',
  'jo',
  'real-owner',
  'private',
  'Shared',
  'user',
  'name',
  'username',
  'test',
  'tester',
  'alice',
  'bob',
  'foo',
  'runner'
])
const PLACEHOLDER_MAIL = new Set(['user@mantu.com', 'a@mantu.com'])

function personalIdentifierHits(text: string): string[] {
  const hits: string[] = []
  for (const m of text.matchAll(/\/Users\/([A-Za-z][A-Za-z0-9._-]*)\//g)) {
    if (!PLACEHOLDER_HOME.has(m[1])) hits.push(`home directory of ${m[1]}`)
  }
  for (const m of text.matchAll(/[A-Za-z0-9._+-]+@mantu\.com/gi)) {
    if (!PLACEHOLDER_MAIL.has(m[0].toLowerCase())) hits.push(`company address ${m[0]}`)
  }
  return hits
}

function testFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...testFiles(full))
    else if (/\.test\.tsx?$/.test(entry.name)) out.push(full)
  }
  return out
}

describe('test fixtures carry no personal identifiers (N-6)', () => {
  it('the scanner flags a real-looking home directory and company address', () => {
    expect(personalIdentifierHits('/Users/tonyw/Documents/x')).toEqual(['home directory of tonyw'])
    expect(personalIdentifierHits('jane.doe@mantu.com')).toEqual(['company address jane.doe@mantu.com'])
    expect(personalIdentifierHits('/Users/someone/x user@mantu.com')).toEqual([])
  })

  it('no src test fixture names a real-looking person', () => {
    const offenders: string[] = []
    for (const file of testFiles(join(ROOT, 'src'))) {
      const hits = personalIdentifierHits(readFileSync(file, 'utf8'))
      if (hits.length) offenders.push(`${file.slice(ROOT.length + 1)}: ${[...new Set(hits)].join(', ')}`)
    }
    expect(offenders).toEqual([])
  })
})

describe('public repository hygiene (R-04)', () => {
  for (const file of FILES) {
    it(`${file} has no personal names or private plan references`, () => {
      const text = readFileSync(join(ROOT, file), 'utf8')
      const hits = FORBIDDEN.filter(([, re]) => re.test(text)).map(([label]) => label)
      expect(hits).toEqual([])
    })
  }
})

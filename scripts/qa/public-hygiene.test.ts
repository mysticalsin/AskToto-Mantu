import { readFileSync } from 'node:fs'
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

describe('public repository hygiene (R-04)', () => {
  for (const file of FILES) {
    it(`${file} has no personal names or private plan references`, () => {
      const text = readFileSync(join(ROOT, file), 'utf8')
      const hits = FORBIDDEN.filter(([, re]) => re.test(text)).map(([label]) => label)
      expect(hits).toEqual([])
    })
  }
})

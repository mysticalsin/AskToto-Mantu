import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { shouldSendAskText } from '../src/shared/operator'

const REPO = join(__dirname, '..')
const doc = (name: string): string => readFileSync(join(REPO, 'docs', name), 'utf8').replace(/\s+/g, ' ')

/** The app's own code: no tests and no test helpers. */
const codeIn = (dir: string): string[] =>
  readdirSync(join(REPO, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`
    if (entry.isDirectory()) return /^(?:test-helpers|fixtures)$/.test(entry.name) ? [] : codeIn(path)
    return /\.(?:ts|tsx|html)$/.test(entry.name) && !/\.(?:test|fixture)\./.test(entry.name) ? [path] : []
  })

/** Names nobody can call: examples, and the name of the SVG format. */
const NO_HOST = /(?:\.example|\.invalid|your-company\.com|^www\.w3\.org)$/

/** The hosts of the web addresses in code. Comments are left out, and the lines that hold a help or key page. */
const hostsIn = (code: string): string[] =>
  code
    .split('\n')
    .filter((line) => !/^\s*(?:\/?\*|(?:docsUrl|keyUrl):)/.test(line))
    .map((line) => line.replace(/(?:^|\s)\/\/.*$/, ''))
    .flatMap((line) => [...line.matchAll(/\b(?:https?|wss?):\/\/([\w.-]+\.[a-z]{2,})/gi)])
    .map((match) => match[1].toLowerCase())
    .filter((host) => !NO_HOST.test(host))

describe('the data-handling documents say what the app sends', () => {
  it('claims no opt-in for typed questions, because none exists', () => {
    expect(shouldSendAskText({ sendAskText: true, operatorUrl: 'https://operator.example' }, {})).toBe(false)
    expect(doc('NETWORK-EGRESS.md')).not.toContain('the Ask text. Never')
  })

  it('says in the privacy summary that cloud speech sends meeting audio', () => {
    expect(doc('PRIVACY-POLICY.md')).toContain('cloud speech engine, meeting audio leaves the device')
  })

  it('finds the hosts of a file, and leaves comments, help pages and examples alone', () => {
    const code = [
      "fetch('https://api.one.com/v1', x) // see https://note.two.com",
      ' * https://comment.three.com',
      "  docsUrl: 'https://help.four.com/start',",
      "const a = `wss://${host}/x`, b = 'wss://live.five.io/s', c = 'https://operator.example'"
    ].join('\n')
    expect(hostsIn(code)).toEqual(['api.one.com', 'live.five.io'])
  })

  it('names every web address written in the code', () => {
    const named = new Set(doc('NETWORK-EGRESS.md').match(/[\w-]+(?:\.[\w-]+)+/g))
    const files = codeIn('src')
    const missing = files.flatMap((file) =>
      hostsIn(readFileSync(join(REPO, file), 'utf8'))
        .filter((host) => !named.has(host))
        .map((host) => `${host} in ${file}`)
    )
    expect(files.length).toBeGreaterThan(500)
    expect(missing).toEqual([])
  })
})

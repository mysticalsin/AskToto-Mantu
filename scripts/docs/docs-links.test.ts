/**
 * docs-links.test.ts: the documentation names only things that exist.
 *
 * A page that names a deleted file, script or page sends the reader to nothing. Every relative link and picture of the
 * public pages is checked. In the pages people work from, every `npm run …`, every script started with node or vitest and
 * every file path in backticks (in src, scripts, docs, intelligence, resources, build and native) is too.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'

const REPO = join(__dirname, '..', '..')
const read = (rel: string): string => readFileSync(join(REPO, rel), 'utf8').replace(/\r\n/g, '\n')
const inRepo = (rel: string): boolean => existsSync(join(REPO, rel))

const markdownIn = (dir: string): string[] =>
  readdirSync(join(REPO, dir), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? markdownIn(`${dir}/${entry.name}`)
      : entry.name.endsWith('.md')
        ? [`${dir}/${entry.name}`]
        : []
  )

const PUBLIC_PAGES = ['README.md', 'AGENTS.md', 'SECURITY.md', ...markdownIn('docs')]

/** Pages with commands and file names people follow today. Plans, records and the Operator pages name other things too. */
const WORKING_PAGES = [
  'README.md',
  'AGENTS.md',
  'docs/ADMIN-GUIDE.md',
  'docs/DEVELOPMENT.md',
  'docs/ENTERPRISE-READINESS.md',
  'docs/runbooks/diagnostics.md',
  'docs/runbooks/disaster-recovery.md',
  'docs/runbooks/operations.md',
  'docs/runbooks/qa.md',
  'docs/runbooks/update.md'
]

/** Built by a command, so not in the repository. */
const BUILT = /^(?:intelligence\/dist|out|release|resources\/[\w-]+\/(?:darwin|win32))/

const matches = (text: string, pattern: RegExp): string[] => [...text.matchAll(pattern)].map((match) => match[1] ?? '')

function deadLinks(page: string, text: string, exists: (rel: string) => boolean): string[] {
  const prose = text.replace(/^```[\s\S]*?^```/gm, '')
  const targets = [
    ...matches(prose.replace(/`[^`\n]*`/g, ''), /\]\(([^)\s]+)\)/g),
    ...matches(prose, /<img[^>]*\ssrc="([^"]+)"/g)
  ]
  return targets
    .filter((target) => !/^(?:[a-z]+:|#)/i.test(target))
    .map((target) => decodeURI(target.replace(/#.*$/, '')))
    .filter((target) => !exists(join(dirname(page), target).replaceAll('\\', '/')))
}

const deadPaths = (text: string, exists: (rel: string) => boolean): string[] =>
  [
    ...matches(text, /`((?:src|scripts|docs|intelligence|resources|build|native)\/[\w./-]+\.\w+)`/g),
    ...matches(text, /\b(?:node|vitest run) ((?:src|scripts)\/[\w./-]+\.\w+)/g)
  ].filter((path) => !BUILT.test(path) && !exists(path))

const deadScripts = (text: string, scripts: Record<string, string>): string[] =>
  matches(text, /npm run ([a-z][\w:-]*)/g).filter((name) => !(name in scripts))

describe('the documentation names only things that exist', () => {
  it('finds a dead link, picture, path and script, and leaves the web, anchors and examples alone', () => {
    const exists = (rel: string): boolean => rel === 'docs/A.md'
    const text = [
      '[a](A.md) [b](B.md#part) [web](https://example.com/x.md) [here](#part) `[example](nothing.md)`',
      '<img src="none.png">',
      '```bash\n[code](code.md)\n```'
    ].join('\n')
    expect(deadLinks('docs/README.md', text, exists)).toEqual(['B.md', 'none.png'])
    expect(deadPaths('`docs/A.md` `scripts/gone.mjs` `intelligence/dist/index.html`', exists)).toEqual([
      'scripts/gone.mjs'
    ])
    expect(deadPaths('```bash\nnode scripts/old.mjs --list\nnpx vitest run scripts/old.spec.js\n```', exists)).toEqual([
      'scripts/old.mjs',
      'scripts/old.spec.js'
    ])
    expect(deadScripts('npm run build, then npm run gone:now.', { build: 'x' })).toEqual(['gone:now'])
  })

  it('every link and picture of a public page leads to a file or a folder', () => {
    const dead = PUBLIC_PAGES.flatMap((page) =>
      deadLinks(page, read(page), inRepo).map((target) => `${page}: ${target}`)
    )
    expect(dead).toEqual([])
  })

  it('every command and file named in a page people work from exists', () => {
    const scripts = (JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts
    const dead = WORKING_PAGES.flatMap((page) => {
      const text = read(page)
      return [...deadPaths(text, inRepo), ...deadScripts(text, scripts)].map((name) => `${page}: ${name}`)
    })
    expect(dead).toEqual([])
  })
})

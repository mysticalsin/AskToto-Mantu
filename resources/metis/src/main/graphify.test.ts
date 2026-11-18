import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { app } from 'electron'

vi.mock('electron')

// pickBackend reads the store directly (the engine pin, the stored keys, the org allowlist). Stub the
// whole module — the real one opens the keychain and the userData dir, neither of which the test sandbox
// may touch. vitest hoists vi.mock() above the static imports, so graphify.ts sees the stub.
const store = vi.hoisted(() => ({
  settings: {} as Settings,
  keys: {} as Record<string, string>,
  allowed: null as string[] | null
}))
vi.mock('./store', () => ({
  getSettings: () => store.settings,
  getApiKey: (p: string) => store.keys[p] || '',
  hasApiKey: (p: string) => (store.keys[p] || '').length > 0,
  getAllowedProviders: () => store.allowed
}))

// Whether Claude Code is installed on this machine is the one thing pickBackend probes (known install paths,
// then `which claude`). Pin it, so the result never depends on the machine running the tests.
const cli = vi.hoisted(() => ({ present: false }))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    existsSync: (p: string) => (/[\\/]claude(\.exe|\.cmd)?$/.test(String(p)) ? cli.present : actual.existsSync(p))
  }
})
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  const execFile = (
    _file: string,
    _args: string[],
    _opts: unknown,
    done: (error: Error | null, out?: string) => void
  ) => (cli.present ? done(null, '') : done(new Error('not found')))
  return { ...actual, execFile }
})

import {
  computeRelated,
  windowsPythonDirs,
  graphifyRefusalReason,
  graphifySourceDir,
  pickBackend,
  purgeGraphArtifacts,
  spawnEnv
} from './graphify'

// Graph shaped like real graphify output: each concept node is owned by ONE note (its source_file),
// and the other note links to the same concept node cross-file. This is how shared people/topics
// connect notes that never reference each other directly.
const graph = {
  nodes: [
    { id: 'bnp_note', label: 'BNP Paribas RFP', file_type: 'document', source_file: '/notes/2026-06-01_bnp.md' },
    {
      id: 'owens_note',
      label: 'Owens-Corning extension',
      file_type: 'document',
      source_file: '/notes/2026-06-02_owens.md'
    },
    { id: 'tony', label: 'Metis Maintainers', file_type: 'concept', source_file: '/notes/2026-06-01_bnp.md' },
    { id: 'cyber', label: 'Mantu cybersecurity team', file_type: 'concept', source_file: '/notes/2026-06-02_owens.md' },
    { id: 'lonely', label: 'Unrelated topic', file_type: 'concept', source_file: '/notes/2026-06-09_other.md' }
  ],
  links: [
    { source: 'bnp_note', target: 'tony', relation: 'references' },
    { source: 'owens_note', target: 'tony', relation: 'references' },
    { source: 'bnp_note', target: 'cyber', relation: 'shares_data_with' },
    { source: 'owens_note', target: 'cyber', relation: 'references' }
  ]
}

describe('computeRelated', () => {
  it('connects two notes through a shared person (1-hop, my concept) and team (2-hop, neighbour concept)', () => {
    const r = computeRelated(graph, '/notes/2026-06-01_bnp.md')
    expect(r.ok).toBe(true)
    // BNP owns "Example"; it links to "cyber" (owned by Owens) → both are topics of this note.
    expect(r.topics).toEqual(expect.arrayContaining(['Metis Maintainers', 'Mantu cybersecurity team']))
    // Owens connects to BNP via both shared concepts.
    const owens = r.notes.find((n) => n.title === 'Owens-Corning extension')
    expect(owens).toBeTruthy()
    expect(owens!.via.length).toBeGreaterThan(0)
    expect(owens!.file).toBe('2026-06-02_owens.md')
  })

  it('is symmetric — querying the other note finds the first', () => {
    const r = computeRelated(graph, '/notes/2026-06-02_owens.md')
    expect(r.notes.map((n) => n.title)).toContain('BNP Paribas RFP')
  })

  it('returns empty (not error) for a note absent from the graph', () => {
    const r = computeRelated(graph, '/notes/nonexistent.md')
    expect(r.ok).toBe(true)
    expect(r.notes).toEqual([])
    expect(r.topics).toEqual([])
  })
})

describe('windowsPythonDirs — python.org per-user installer PATH fallback', () => {
  const savedLocalAppData = process.env.LOCALAPPDATA
  let tmpDir: string

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'asktoto-winpy-'))
    process.env.LOCALAPPDATA = tmpDir
  })
  afterEach(() => {
    if (savedLocalAppData === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = savedLocalAppData
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('returns [] when Programs\\Python does not exist', () => {
    expect(windowsPythonDirs()).toEqual([])
  })

  it('picks the newest versioned subfolder (not the container dir itself) plus its Scripts dir', () => {
    const base = join(tmpDir, 'Programs', 'Python')
    mkdirSync(join(base, 'Python310'), { recursive: true })
    mkdirSync(join(base, 'Python312'), { recursive: true })
    mkdirSync(join(base, 'Python311'), { recursive: true })
    expect(windowsPythonDirs()).toEqual([join(base, 'Python312'), join(base, 'Python312', 'Scripts')])
  })

  it('ignores non-version-named siblings under Programs\\Python', () => {
    const base = join(tmpDir, 'Programs', 'Python')
    mkdirSync(join(base, 'Python39'), { recursive: true })
    mkdirSync(join(base, 'Launcher'), { recursive: true })
    expect(windowsPythonDirs()).toEqual([join(base, 'Python39'), join(base, 'Python39', 'Scripts')])
  })
})

// Task MI-5 — graphify inheritance: the encryption/graph deadlock is removed exactly when the user has
// consented to publish the plaintext wiki mirror. Pure routing decisions, no child process involved.
describe('graphifyRefusalReason / graphifySourceDir (Task MI-5 — graphify inheritance)', () => {
  const s = (overrides: Partial<Settings>): Settings =>
    ({ meetingsFolder: '/meetings', encryptTranscripts: false, publishBrainPages: false, ...overrides }) as Settings

  it('unencrypted: never refuses, always scans the meetings folder directly (unchanged pre-MI-5 behavior)', () => {
    expect(graphifyRefusalReason(s({ encryptTranscripts: false }))).toBeNull()
    expect(graphifySourceDir(s({ encryptTranscripts: false }))).toBe('/meetings')
    // QA #10: with publishing ON, the graph is built from the confidential-free wiki mirror even when
    // unencrypted — the raw meetings folder still contains confidential meetings; the mirror excludes them.
    expect(graphifySourceDir(s({ encryptTranscripts: false, publishBrainPages: true }))).toBe(join('/meetings', 'wiki'))
  })

  it('encrypted + publishBrainPages off: refuses outright (the old deadlock, unchanged)', () => {
    const settings = s({ encryptTranscripts: true, publishBrainPages: false })
    expect(graphifyRefusalReason(settings)).toMatch(/encrypted/i)
    // The refusal is checked by buildGraph BEFORE ever calling graphifySourceDir in this branch, but the
    // pure function itself still degrades to the (unreadable) meetings folder rather than throwing.
    expect(graphifySourceDir(settings)).toBe('/meetings')
  })

  it('encrypted + publishBrainPages on: never refuses, routes the build at the plaintext wiki/ mirror', () => {
    const settings = s({ encryptTranscripts: true, publishBrainPages: true })
    expect(graphifyRefusalReason(settings)).toBeNull()
    expect(graphifySourceDir(settings)).toBe(join('/meetings', 'wiki'))
  })
})

// MQA-058 — the auto-rebuild runs in the background over the WHOLE meetings folder, so it must never stream every
// transcript to a vendor the user never picked, silently. The company app takes that all the way: the only
// extraction backend is the local Claude Code CLI, which holds its own sign-in. No stored or exported key picks a
// vendor, whatever the engine setting says, and none is ever handed to the runner.
describe('pickBackend — only Claude Code, never a personal key (MQA-058)', () => {
  beforeEach(() => {
    store.settings = { graphifyBackend: 'auto' } as Settings
    store.keys = { anthropic: 'sk-ant', openai: 'sk-openai' }
    store.allowed = null
    cli.present = false
  })

  it.each([
    'openai',
    'claude',
    'auto'
  ] as const)('engine "%s" with a stored key present yields no backend when Claude Code is not installed', async (pref) => {
    store.settings = { graphifyBackend: pref } as Settings
    expect(await pickBackend()).toBeNull()
  })

  it.each([
    'claude',
    'auto'
  ] as const)('engine "%s" picks Claude Code with no key when it is installed', async (pref) => {
    store.settings = { graphifyBackend: pref } as Settings
    cli.present = true
    expect(await pickBackend()).toEqual({ backend: 'claude-cli' })
  })

  it('engine "openai" is the user choice of another vendor: it yields no backend even when Claude Code is installed', async () => {
    store.settings = { graphifyBackend: 'openai' } as Settings
    cli.present = true
    expect(await pickBackend()).toBeNull()
  })

  it('an org allowlist that omits claude-cli fails closed even when Claude Code is installed', async () => {
    cli.present = true
    store.allowed = ['openai']
    expect(await pickBackend()).toBeNull()
  })
})

describe('spawnEnv — the runner never inherits a key', () => {
  const saved = process.env.GRAPHIFY_API_KEY
  afterEach(() => {
    if (saved === undefined) delete process.env.GRAPHIFY_API_KEY
    else process.env.GRAPHIFY_API_KEY = saved
  })

  it('drops GRAPHIFY_API_KEY from the app environment and keeps the rest', () => {
    process.env.GRAPHIFY_API_KEY = 'sk-synthetic-personal'
    const env = spawnEnv()
    expect(env).not.toHaveProperty('GRAPHIFY_API_KEY')
    expect(env.PATH).toBeTruthy()
    expect(env.HOME ?? env.USERPROFILE).toBe(process.env.HOME ?? process.env.USERPROFILE)
  })
})

// MQA-170 — "purge the CLEARTEXT graph" has to clear everything Metis's runner wrote under
// userData/graph, not just the two filenames the app itself names. resources/graphify_runner.py chdirs
// INTO that directory so graphify's own graphify-out/manifest.json lands there, and that manifest keys
// every scanned note by its plaintext `slug(title)` filename — exactly the meeting titles opaqueNamePart
// exists to hide once at-rest encryption is on.
describe('purgeGraphArtifacts — the whole graph directory Metis owns (MQA-170)', () => {
  let userData: string

  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'asktoto-graphpurge-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? userData : `/tmp/asktoto-${name}`
    )
  })
  afterEach(() => {
    // Restore the module mock's own default (see __mocks__/electron.ts) rather than a hardcoded literal —
    // that default is itself sandboxed per-run under ASKTOTO_TEST_SANDBOX_ROOT.
    const sandbox = process.env.ASKTOTO_TEST_SANDBOX_ROOT ?? '/tmp/asktoto-test-fallback'
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      join(sandbox, name === 'userData' ? 'userdata' : name)
    )
    rmSync(userData, { recursive: true, force: true })
  })

  /** One successful build's worth of artifacts: the two files the app names plus the runner's manifest,
   *  seeded with a real meeting filename so a leak is unmistakable. */
  function seedBuiltGraph(): { json: string; html: string; manifest: string } {
    const dir = join(userData, 'graph')
    mkdirSync(join(dir, 'graphify-out'), { recursive: true })
    const json = join(dir, 'graph.json')
    const html = join(dir, 'graph.html')
    const manifest = join(dir, 'graphify-out', 'manifest.json')
    writeFileSync(json, '{"nodes":[],"links":[]}', 'utf8')
    writeFileSync(html, '<html></html>', 'utf8')
    writeFileSync(
      manifest,
      JSON.stringify({ '/meetings/2026-08-19_143000-acme-q3-renewal-pushback.md': { mtime: 1, hash: 'abc' } }),
      'utf8'
    )
    return { json, html, manifest }
  }

  it('MQA-170 — removes the runner manifest that lists every meeting by its plaintext title, not just graph.json/graph.html', () => {
    const { json, html, manifest } = seedBuiltGraph()

    const purged = purgeGraphArtifacts()

    expect(existsSync(manifest)).toBe(false)
    expect(existsSync(join(userData, 'graph', 'graphify-out'))).toBe(false)
    expect(existsSync(json)).toBe(false)
    expect(existsSync(html)).toBe(false)
    expect(purged).toBe(true)
  })

  it('MQA-170 — reports whether anything was actually purged, so a caller cannot audit-log a purge that never happened', () => {
    expect(purgeGraphArtifacts()).toBe(false)
    seedBuiltGraph()
    expect(purgeGraphArtifacts()).toBe(true)
    expect(purgeGraphArtifacts()).toBe(false)
  })
})

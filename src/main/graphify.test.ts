import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { app } from 'electron'
import { recordExhausted, resetAllProviderHealth } from './llm/provider-health'

vi.mock('electron')

// graphify.ts runs its interpreter probes and the runner through promisify(execFile). Wiring the custom
// promisify symbol lets a test resolve each call deterministically and hold the runner mid-build.
const h = vi.hoisted(() => ({ execFileImpl: vi.fn() }))
vi.mock('node:child_process', async () => {
  const { promisify } = await import('node:util')
  const execFile: unknown = vi.fn()
  ;(execFile as Record<symbol, unknown>)[promisify.custom] = h.execFileImpl
  return { execFile, spawn: vi.fn() }
})

// pickBackend reads the store directly (the engine pin, the stored keys, the org allowlist). Stub the
// whole module — the real one opens the keychain and the userData dir, neither of which the test sandbox
// may touch. vitest hoists vi.mock() above the static imports, so graphify.ts sees the stub.
const store = vi.hoisted(() => ({
  settings: {} as Settings,
  keys: {} as Record<string, string>,
  allowed: null as string[] | null,
  locked: [] as string[]
}))
vi.mock('./store', () => ({
  getSettings: () => store.settings,
  getApiKey: (p: string) => store.keys[p] || '',
  hasApiKey: (p: string) => (store.keys[p] || '').length > 0,
  getAllowedProviders: () => store.allowed,
  getLockedKeys: () => store.locked
}))

import {
  computeRelated,
  relatedNotes,
  windowsPythonDirs,
  graphifyRefusalReason,
  graphifySourceDir,
  pickBackend,
  purgeGraphArtifacts,
  pruneGraphData,
  pruneDeletedMeetingFromGraph,
  renderNativeGraphHtml,
  buildGraph,
  graphifyStatus,
  scheduleRebuild,
  syncGraphFromBrain
} from './graphify'
import { writeGraph } from './brain/store'
import { BrainGraphSchema } from '@shared/brain'
import { useStorageForTests } from './infra/storage/meetings-storage'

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

  it('show connections with no graph gives the refusal, not an order to build one that cannot be built', () => {
    const userData = mkdtempSync(join(tmpdir(), 'graphify-related-'))
    vi.mocked(app.getPath).mockReturnValue(userData)
    store.settings = s({ encryptTranscripts: true })
    expect(relatedNotes('a.md').error).toMatch(/encryption.*Publish meeting intelligence/)
    store.locked = ['publishBrainPages']
    expect(relatedNotes('a.md').error).toMatch(/Your organization turned "Publish meeting intelligence" off\.$/)
    store.locked = []
    store.settings = s({ encryptTranscripts: false })
    expect(relatedNotes('a.md').error).toBe('No graph yet — build it first.')
    rmSync(userData, { recursive: true, force: true })
  })
})

// MQA-058 — Settings sells the three engines as exclusive contracts ("Claude · uses your Anthropic key"),
// with 'auto' as the separate opt-in to the cascade. A pinned engine whose key is gone must therefore fail
// closed: the auto-rebuild runs in the background over the WHOLE meetings folder, so falling through would
// stream every transcript to a vendor the user never picked, silently.
describe('pickBackend — an explicit engine pick never falls through to another vendor (MQA-058)', () => {
  beforeEach(() => {
    store.settings = { graphifyBackend: 'auto' } as Settings
    store.keys = {}
    store.allowed = null
  })

  it('backend "openai" with the OpenAI key removed yields no backend, not the stored Anthropic key', async () => {
    store.settings = { graphifyBackend: 'openai' } as Settings
    store.keys = { anthropic: 'sk-ant-still-here' }
    expect(await pickBackend()).toBeNull()
  })

  it('backend "claude" with the Anthropic key removed yields no backend, not the stored OpenAI key', async () => {
    store.settings = { graphifyBackend: 'claude' } as Settings
    store.keys = { openai: 'sk-openai-still-here' }
    expect(await pickBackend()).toBeNull()
  })

  it('an org allowlist that blocks the pinned vendor fails closed instead of swapping vendor', async () => {
    store.settings = { graphifyBackend: 'claude' } as Settings
    store.keys = { anthropic: 'sk-ant', openai: 'sk-openai' }
    store.allowed = ['openai']
    expect(await pickBackend()).toBeNull()
  })

  it('still honors an explicit pick whose key is present', async () => {
    store.settings = { graphifyBackend: 'openai' } as Settings
    store.keys = { anthropic: 'sk-ant', openai: 'sk-openai' }
    expect(await pickBackend()).toEqual({ backend: 'openai', apiKey: 'sk-openai' })
  })

  it('"auto" still cascades to a stored key (claude-cli off the allowlist here, so no CLI probe runs)', async () => {
    store.settings = { graphifyBackend: 'auto' } as Settings
    store.keys = { anthropic: 'sk-ant' }
    store.allowed = ['anthropic', 'openai']
    expect(await pickBackend()).toEqual({ backend: 'claude', apiKey: 'sk-ant' })
  })
})

/** One successful build's worth of artifacts: the two files the app names plus the runner's manifest,
 *  seeded with a real meeting filename so a leak is unmistakable. */
function seedBuiltGraph(userData: string): { json: string; html: string; manifest: string } {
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

  it('MQA-170 — removes the runner manifest that lists every meeting by its plaintext title, not just graph.json/graph.html', () => {
    const { json, html, manifest } = seedBuiltGraph(userData)

    const purged = purgeGraphArtifacts()

    expect(existsSync(manifest)).toBe(false)
    expect(existsSync(join(userData, 'graph', 'graphify-out'))).toBe(false)
    expect(existsSync(json)).toBe(false)
    expect(existsSync(html)).toBe(false)
    expect(purged).toBe(true)
  })

  it('MQA-170 — reports whether anything was actually purged, so a caller cannot audit-log a purge that never happened', () => {
    expect(purgeGraphArtifacts()).toBe(false)
    seedBuiltGraph(userData)
    expect(purgeGraphArtifacts()).toBe(true)
    expect(purgeGraphArtifacts()).toBe(false)
  })
})

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

// T34 — the runner publishes graph.json, graph.html and its manifest only at the end, from the notes it
// read at the start. A purge (meeting delete, retention sweep, Delete everything, erasure) that lands while
// it works must win: the build may not republish what the purge just removed.
describe('a graph build that outlives a purge (T34)', () => {
  let userData: string
  let runnerStarted: ReturnType<typeof deferred>
  let runnerRelease: ReturnType<typeof deferred>
  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'asktoto-graphbuild-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? userData : `/tmp/asktoto-${name}`
    )
    ;(app as unknown as { getAppPath: () => string }).getAppPath = vi.fn(() => join(userData, 'app'))
    store.settings = {
      graphifyEnabled: true,
      publishBrainPages: true,
      meetingsFolder: join(userData, 'meetings'),
      graphifyBackend: 'openai'
    } as Settings
    store.keys = { anthropic: 'sk-ant', openai: 'sk-openai' }
    store.allowed = ['anthropic', 'openai']
    runnerStarted = deferred()
    runnerRelease = deferred()
    h.execFileImpl.mockReset()
    h.execFileImpl.mockImplementation(async (_file: string, args?: string[]) => {
      if (String(args?.[0]).endsWith('graphify_runner.py')) {
        runnerStarted.resolve()
        await runnerRelease.promise
        seedBuiltGraph(userData)
        return { stdout: '{"ok":true}\n', stderr: '' }
      }
      return { stdout: '', stderr: '' }
    })
  })
  afterEach(() => {
    const sandbox = process.env.ASKTOTO_TEST_SANDBOX_ROOT ?? '/tmp/asktoto-test-fallback'
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      join(sandbox, name === 'userData' ? 'userdata' : name)
    )
    rmSync(userData, { recursive: true, force: true })
  })

  it('a meeting deleted while the build runs is not republished by that build', async () => {
    const build = buildGraph(false)
    await runnerStarted.promise
    seedBuiltGraph(userData)
    expect(purgeGraphArtifacts()).toBe(true)
    expect(existsSync(join(userData, 'graph', 'graph.json'))).toBe(false)
    runnerRelease.resolve()
    const status = await build
    expect(existsSync(join(userData, 'graph', 'graph.json'))).toBe(false)
    expect(existsSync(join(userData, 'graph', 'graph.html'))).toBe(false)
    expect(existsSync(join(userData, 'graph', 'graphify-out'))).toBe(false)
    expect(status.hasGraph).toBe(false)
    expect(status.error).toBeNull()
    expect(status.building).toBe(false)
  })

  it('a build with no purge during it keeps what the runner wrote', async () => {
    const build = buildGraph(false)
    await runnerStarted.promise
    runnerRelease.resolve()
    const status = await build
    expect(existsSync(join(userData, 'graph', 'graph.json'))).toBe(true)
    expect(status.hasGraph).toBe(true)
    expect(status.error).toBeNull()
    expect((await graphifyStatus()).hasGraph).toBe(true)
  })

  it('a graph written from the meetings after a failed rebuild is not called the older one', async () => {
    h.execFileImpl.mockImplementation(async (_file: string, args?: string[]) => ({
      stdout: String(args?.[0]).endsWith('graphify_runner.py') ? '{"ok":false,"error":"made-up failure"}\n' : '',
      stderr: ''
    }))
    expect((await buildGraph(false)).error).toBe('The graph could not be built. Select Rebuild now to try again.')

    await writeGraph(
      store.settings,
      BrainGraphSchema.parse({ nodes: [{ id: 'meeting:a', type: 'meeting', label: 'A' }] })
    )
    expect(await syncGraphFromBrain(store.settings)).toBe(true)
    expect((await graphifyStatus()).error).toBeNull()
  })

  it('the first build is discarded too when the purge found nothing to remove', async () => {
    const build = buildGraph(false)
    await runnerStarted.promise
    expect(purgeGraphArtifacts()).toBe(false)
    runnerRelease.resolve()
    const status = await build
    expect(existsSync(join(userData, 'graph', 'graph.json'))).toBe(false)
    expect(status.hasGraph).toBe(false)
  })
})

describe('pickBackend skips usage-capped CLI providers', () => {
  beforeEach(() => {
    resetAllProviderHealth()
    store.settings = { graphifyBackend: 'auto' } as Settings
    store.keys = { anthropic: 'sk-ant-live' }
    store.allowed = null
  })
  afterEach(() => {
    resetAllProviderHealth()
  })

  it('skips claude-cli when usage-capped and falls through to stored Anthropic key', async () => {
    recordExhausted('claude-cli', 'usage-cap', { resetAt: Date.now() + 3600_000, message: 'Usage limit reached' })
    expect(await pickBackend()).toEqual({ backend: 'claude', apiKey: 'sk-ant-live' })
  })
})

describe('pruneGraphData and pruneDeletedMeetingFromGraph', () => {
  let userData: string

  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'asktoto-graphprune-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? userData : `/tmp/asktoto-${name}`
    )
  })
  afterEach(() => {
    const sandbox = process.env.ASKTOTO_TEST_SANDBOX_ROOT ?? '/tmp/asktoto-test-fallback'
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      join(sandbox, name === 'userData' ? 'userdata' : name)
    )
    rmSync(userData, { recursive: true, force: true })
  })

  it('strips the deleted meeting, matching source_file nodes, and newly isolated multi-hop concepts while keeping surviving meetings', () => {
    const multiHop = {
      nodes: [
        { id: 'meeting:a-md', label: 'Alpha', file_type: 'document', source_file: '/notes/a.md' },
        { id: 'meeting:b-md', label: 'Bravo', file_type: 'document', source_file: '/notes/b.md' },
        { id: 'account:zeta', label: 'Zeta', file_type: 'concept' },
        { id: 'sector:retail', label: 'retail', file_type: 'concept' },
        { id: 'account:acme', label: 'Acme', file_type: 'concept' },
        { id: 'sector:banking', label: 'banking', file_type: 'concept' }
      ],
      links: [
        { source: 'account:zeta', target: 'meeting:a-md', relation: 'discussed-in' },
        { source: 'account:zeta', target: 'sector:retail', relation: 'in-sector' },
        { source: 'account:acme', target: 'meeting:a-md', relation: 'discussed-in' },
        { source: 'account:acme', target: 'meeting:b-md', relation: 'discussed-in' },
        { source: 'account:acme', target: 'sector:banking', relation: 'in-sector' }
      ]
    }
    const { graph: pruned } = pruneGraphData(multiHop, 'a.md')
    expect(pruned.nodes.map((n) => n.id)).toEqual(['meeting:b-md', 'account:acme', 'sector:banking'])
    expect(pruned.links).toEqual([
      { source: 'account:acme', target: 'meeting:b-md', relation: 'discussed-in' },
      { source: 'account:acme', target: 'sector:banking', relation: 'in-sector' }
    ])
  })

  it('updates graph.json and graph.html on disk, deletes runner manifest, and purges when empty', async () => {
    const dir = join(userData, 'graph')
    mkdirSync(join(dir, 'graphify-out'), { recursive: true })
    const jsonPath = join(dir, 'graph.json')
    const htmlPath = join(dir, 'graph.html')
    writeFileSync(jsonPath, JSON.stringify(graph), 'utf8')
    writeFileSync(htmlPath, renderNativeGraphHtml(graph), 'utf8')
    writeFileSync(join(dir, 'graphify-out', 'manifest.json'), '{"2026-06-01_bnp.md":{}}', 'utf8')

    await pruneDeletedMeetingFromGraph('2026-06-01_bnp.md')
    expect(existsSync(join(dir, 'graphify-out'))).toBe(false)
    expect(existsSync(jsonPath)).toBe(true)
    const afterFirst = JSON.parse(readFileSync(jsonPath, 'utf8'))
    expect(afterFirst.nodes.map((n: { id: string }) => n.id)).toEqual(['owens_note', 'cyber'])
    expect(readFileSync(htmlPath, 'utf8')).toContain('Owens-Corning extension')
    expect(readFileSync(htmlPath, 'utf8')).not.toContain('2026-06-01_bnp.md')

    await pruneDeletedMeetingFromGraph('2026-06-02_owens.md')
    expect(existsSync(jsonPath)).toBe(false)
    expect(existsSync(htmlPath)).toBe(false)
  })
})

// A check that gets no answer must never read as "nothing is confidential".
describe('a graph asked for while the disk does not say which meetings are confidential', () => {
  let folder: string
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'asktoto-graphsilent-'))
    store.settings = {
      graphifyEnabled: true,
      graphifyAutoRebuild: true,
      publishBrainPages: false,
      meetingsFolder: folder
    } as Settings
    const busy = async (): Promise<never> => {
      throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    }
    useStorageForTests({
      fs: { readdir: busy, readFile: busy, readFileBounded: busy, realpath: busy, stat: busy, lstat: busy }
    })
    h.execFileImpl.mockReset()
    h.execFileImpl.mockResolvedValue({ stdout: '', stderr: '' })
  })
  afterEach(() => {
    vi.useRealTimers()
    useStorageForTests()
    rmSync(folder, { recursive: true, force: true })
  })

  it('schedules nothing and still lets the save that asked go on', async () => {
    vi.useFakeTimers()
    const settled = vi.fn()

    await scheduleRebuild(undefined, settled)
    expect(settled).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.execFileImpl).not.toHaveBeenCalled()
  })

  it('says why a manual rebuild did not build', async () => {
    const status = await buildGraph(false)

    expect(status.error).toContain('could not read which meetings are confidential')
    expect(status.building).toBe(false)
    expect((await graphifyStatus()).error).toBe(status.error)
    // Publishing builds from the wiki, which holds no confidential meeting.
    store.settings = { ...store.settings, publishBrainPages: true }
    expect((await graphifyStatus()).error).toBeNull()
    expect(h.execFileImpl.mock.calls.filter(([, args]) => String(args?.[0]).endsWith('graphify_runner.py'))).toEqual([])
  })
})

describe('what stands in the way of a graph', () => {
  let folder: string
  const getPath = app.getPath as ReturnType<typeof vi.fn>
  /** What Node gives for a program that exits with an error: the whole command and what the tool wrote. */
  const failing = (how: { code?: number; killed?: boolean; stdout: string }): void => {
    h.execFileImpl.mockImplementation(async (_file: string, args?: string[]) => {
      if (!String(args?.[0]).endsWith('graphify_runner.py')) return { stdout: '', stderr: '' }
      throw Object.assign(new Error(`Command failed: python3 ${args?.join(' ')}\n[graphify] chunk 1/1 failed`), how)
    })
  }
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'asktoto-graphway-'))
    getPath.mockImplementation((name: string) => join(folder, name))
    ;(app as unknown as { getAppPath: () => string }).getAppPath = vi.fn(() => join(folder, 'app'))
    store.settings = {
      graphifyEnabled: true,
      publishBrainPages: true,
      meetingsFolder: join(folder, 'meetings'),
      graphifyBackend: 'openai'
    } as Settings
    store.keys = { openai: 'sk-openai' }
    store.allowed = ['openai']
    h.execFileImpl.mockReset()
  })
  afterEach(() => {
    const sandbox = process.env.ASKTOTO_TEST_SANDBOX_ROOT ?? '/tmp/asktoto-test-fallback'
    getPath.mockImplementation((name: string) => join(sandbox, name === 'userData' ? 'userdata' : name))
    store.locked = []
    rmSync(folder, { recursive: true, force: true })
  })

  it('is said before the first press, and is gone once the settings allow a graph', async () => {
    h.execFileImpl.mockResolvedValue({ stdout: '', stderr: '' })
    store.settings = { ...store.settings, encryptTranscripts: true, publishBrainPages: false }
    expect((await graphifyStatus()).error).toMatch(/Turn on "Publish meeting intelligence"/)
    expect((await buildGraph(false)).error).toMatch(/Turn on "Publish meeting intelligence"/)
    store.locked = ['publishBrainPages']
    expect((await graphifyStatus()).error).toMatch(/Your organization turned "Publish meeting intelligence" off\.$/)

    store.locked = []
    store.settings = { ...store.settings, publishBrainPages: true }
    expect((await graphifyStatus()).error).toBeNull()
  })

  it.each([
    ['No notes found to graph yet.', /^There are no notes to build a graph from yet\.$/],
    ['notes folder not found: /made-up/wiki', /^There are no notes to build a graph from yet\.$/],
    ['extraction produced no nodes', /^The AI returned nothing the graph could be built from\./],
    ['extraction failed (claude-cli): /made-up/a-private-title.md', /^The AI returned nothing the graph/],
    ['graphify import failed: /made-up/site-packages', /^The knowledge-graph tool is installed but did not start\./]
  ])('is read from the last line of a run that exits with 1: %s', async (error, sentence) => {
    failing({ code: 1, stdout: `reading notes\n${JSON.stringify({ ok: false, error })}\n` })
    const said = (await buildGraph(false)).error
    expect(said).toMatch(sentence)
    expect(said).not.toContain('/made-up')
  })

  it.each([
    ['a run that ends without a word', { code: 1, stdout: '' }, 'The graph could not be built. Select Rebuild now'],
    ['a last line that is no result', { code: 1, stdout: 'Segmentation fault' }, 'The graph could not be built.'],
    ['a run stopped at its time limit', { killed: true, stdout: '{"ok":' }, 'Building the graph took too long']
  ])('names no folder and no command: %s', async (_what, how, sentence) => {
    failing(how)
    const said = (await buildGraph(false)).error
    expect(said).toContain(sentence)
    expect(said).not.toMatch(/Command failed|graphify_runner|chunk/)
  })

  it('leaves nothing to say when the graph is then written from the meetings', async () => {
    failing({ code: 1, stdout: '{"ok":false,"error":"extraction produced no nodes"}\n' })
    await writeGraph(
      store.settings,
      BrainGraphSchema.parse({ nodes: [{ id: 'meeting:a', type: 'meeting', label: 'A' }] })
    )
    const status = await buildGraph(true)
    expect(status.error).toBeNull()
    expect(status.hasGraph).toBe(true)
  })
})

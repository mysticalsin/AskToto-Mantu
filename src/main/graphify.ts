import { app } from 'electron'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFileSync, readdirSync, existsSync, statSync, rmSync, mkdirSync, writeFileSync, renameSync } from 'node:fs'
import { join, basename, delimiter } from 'node:path'
import { homedir } from 'node:os'
import { system32Path } from './windows-system-root'
import { getSettings, getApiKey, hasApiKey, getAllowedProviders } from './store'
import { cappedNotice } from './llm/capped-notice'
import { resolveMeetingsFolder } from './transcripts'
import { readConfidentialMeetings } from './brain/publish'
import { brainDir } from './brain/brain-root'
import { listMeetingExtractions, readGraph, readIndex, readMeetingExtraction, slugify } from './brain/store'
import type { GraphStatus, GraphRelated, Settings } from '@shared/ipc'

const exec = promisify(execFile)

/**
 * Bridge to the external `graphify` knowledge-graph tool. Métis spawns resources/graphify_runner.py
 * (with the interpreter that can import graphify) to turn the markdown notes folder into a graph
 * (graph.json + graph.html) under userData/graph. The graph is then surfaced in-app: "Open graph"
 * launches graph.html, and "Related notes" reads graph.json neighbours.
 *
 * Extraction reuses what the user already has — by default the local Claude Code CLI (`claude-cli`
 * backend, no API key), else their stored Claude/OpenAI key. No Gemini key required.
 */

// macOS/Linux GUI apps launch with a minimal PATH (no ~/.local/bin). Augment it so `graphify`, the
// resolved python, and `claude` (for the claude-cli backend) are findable in packaged builds too.
const IS_WIN = process.platform === 'win32'
/** `where` on Windows (validated System32 path so a planted where.exe in the cwd cannot be hijacked),
 *  `which` on macOS/Linux. */
const locateCmd = (): string => (IS_WIN ? system32Path('where.exe') : 'which')

/** The python.org per-user Windows installer never places python.exe directly in
 *  %LOCALAPPDATA%\Programs\Python — only in a version-numbered subfolder underneath it (e.g.
 *  ...\Python\Python312\python.exe). Returns that newest subfolder plus its Scripts dir (where
 *  pip-installed console scripts land), or [] if the base dir doesn't exist / has no version dirs. */
// exported for unit tests (graphify.test.ts) — the newest-version-dir selection is a pure function
export function windowsPythonDirs(): string[] {
  const base = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Programs', 'Python')
  try {
    const newest = readdirSync(base)
      .filter((d) => /^Python\d+$/i.test(d))
      .sort()
      .reverse()[0]
    if (!newest) return []
    const dir = join(base, newest)
    return [dir, join(dir, 'Scripts')]
  } catch {
    return []
  }
}

const EXTRA_BINS = IS_WIN
  ? [
      ...windowsPythonDirs(),
      join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'npm'),
      join(homedir(), '.local', 'bin')
    ]
  : [
      join(homedir(), '.local', 'bin'),
      join(homedir(), '.local', 'share', 'uv', 'tools', 'graphifyy', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin'
    ]
function augmentedPath(): string {
  const cur = (process.env.PATH || '').split(delimiter)
  const merged = [...cur, ...EXTRA_BINS.filter((p) => !cur.includes(p) && existsSync(p))]
  return merged.join(delimiter)
}
const spawnEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  ...process.env,
  PATH: augmentedPath(),
  ...extra
})
/** exec() options merger: always sets windowsHide (a console-subsystem child — `python`, `where`,
 *  `uv` — would otherwise flash a console window on Windows on every status poll/rebuild) alongside
 *  the PATH-augmented env from spawnEnv(). */
function execOpts<T extends Record<string, unknown>>(
  opts: T,
  envExtra: Record<string, string> = {}
): T & { env: NodeJS.ProcessEnv; windowsHide: true } {
  return { ...opts, env: spawnEnv(envExtra), windowsHide: true }
}

function runnerPath(): string {
  // Packaged: extraResources copies it next to process.resourcesPath. Dev: <projectRoot>/resources.
  const packaged = join(process.resourcesPath || '', 'graphify_runner.py')
  if (existsSync(packaged)) return packaged
  return join(app.getAppPath(), 'resources', 'graphify_runner.py')
}

function outDir(): string {
  return join(app.getPath('userData'), 'graph')
}
function graphJsonPath(): string {
  return join(outDir(), 'graph.json')
}
function graphHtmlPath(): string {
  return join(outDir(), 'graph.html')
}
/** graphify's own working directory: the runner chdirs into outDir(), and graphify writes its manifest
 *  (and any cache) to `graphify-out/` relative to that cwd — see resources/graphify_runner.py. */
function runnerOutDir(): string {
  return join(outDir(), 'graphify-out')
}

// --- Python interpreter resolution (cached) -------------------------------------------------------

// Only a POSITIVE interpreter path is ever cached (never a null miss), so installing python/graphifyy
// after launch is picked up on the next probe instead of needing an app restart.
let cachedPython: string | undefined

async function canImport(py: string): Promise<boolean> {
  try {
    await exec(py, ['-c', 'import graphify'], execOpts({ timeout: 15000 }))
    return true
  } catch {
    return false
  }
}

async function detectPython(): Promise<string | null> {
  if (cachedPython !== undefined) return cachedPython
  // 1. (POSIX only) read the shebang of the `graphify` launcher — its interpreter has graphify.
  //    Windows uses a .exe shim with no shebang, so skip straight to interpreter probing there.
  if (!IS_WIN) {
    for (const probe of [
      () => exec('which', ['graphify'], execOpts({})).then((r) => r.stdout.trim().split('\n')[0]),
      async () => {
        const direct = join(homedir(), '.local', 'bin', 'graphify')
        return existsSync(direct) ? direct : ''
      }
    ]) {
      try {
        const gbin = await probe()
        if (gbin && existsSync(gbin)) {
          const she = readFileSync(gbin, 'utf8')
            .split('\n')[0]
            .replace(/^#!\s*/, '')
            .trim()
          if (she && /^[\w./-]+$/.test(she) && (await canImport(she))) return (cachedPython = she)
        }
      } catch {
        /* try next */
      }
    }
  }
  // 2. Existing uv tool interpreter (cross-platform). `uv tool run graphifyy ...` is intentionally
  // forbidden here: uv may provision the package on demand, which would mutate/download dependencies
  // after Métis is installed. `tool list --offline` is read-only and only exposes an environment that
  // the user already installed explicitly.
  try {
    const listed = await exec('uv', ['tool', 'list', '--show-paths', '--offline', '--no-config'], execOpts({}))
    const toolDir = listed.stdout.match(/^graphifyy\s+\S+\s+\((.+)\)\s*$/m)?.[1]
    const py = toolDir ? join(toolDir, IS_WIN ? 'Scripts' : 'bin', IS_WIN ? 'python.exe' : 'python') : ''
    if (py && existsSync(py) && (await canImport(py))) return (cachedPython = py)
  } catch {
    /* fall through */
  }
  // 3. Bare interpreters — Windows ships `python`/`py`, POSIX ships `python3`.
  for (const c of IS_WIN ? ['python', 'py', 'python3'] : ['python3', 'python']) {
    if (await canImport(c)) return (cachedPython = c)
  }
  return null // miss is NOT cached → a later call re-probes once the tool is installed
}

// --- Backend selection ("reuse Dust/Claude", never Gemini) ---------------------------------------

async function hasClaudeCli(): Promise<boolean> {
  const candidates = IS_WIN
    ? [
        join(process.env.LOCALAPPDATA || '', 'Programs', 'claude', 'claude.exe'),
        join(process.env.APPDATA || '', 'npm', 'claude.cmd')
      ]
    : [join(homedir(), '.local', 'bin', 'claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude']
  for (const p of candidates) {
    if (p && existsSync(p)) return true
  }
  try {
    await exec(locateCmd(), ['claude'], execOpts({}))
    return true
  } catch {
    return false
  }
}

/** Pick the extraction backend + (optional) API key. Prefers the local Claude Code CLI (no key). */
// exported for unit tests (graphify.test.ts) — the engine-choice routing is what MQA-058 regressed on
export async function pickBackend(): Promise<{ backend: string; apiKey?: string } | null> {
  const s = getSettings()
  const pref = s.graphifyBackend
  // Honor the org allowedProviders policy: graphify streams the full transcript to its backend, so a
  // pinned data-residency policy must gate the backend choice the same way the interactive ask path does.
  const allowed = getAllowedProviders()
  const ok = (pid: string): boolean => !allowed || allowed.includes(pid)
  // An explicit engine pick is exclusive, not a first preference — Settings offers 'auto' as the separate
  // opt-in to the cascade below. Falling through when the pinned vendor is unusable (key deleted/revoked,
  // or blocked by the org allowlist) would ship the whole meetings folder to a vendor the user never chose,
  // silently: the auto-rebuild runs in the background and the engine name is never surfaced in the UI. Fail
  // closed so buildGraph reports the actionable "No extraction backend." instead. (MQA-058)
  if (pref === 'claude') {
    return hasApiKey('anthropic') && ok('anthropic') ? { backend: 'claude', apiKey: getApiKey('anthropic') } : null
  }
  if (pref === 'openai') {
    return hasApiKey('openai') && ok('openai') ? { backend: 'openai', apiKey: getApiKey('openai') } : null
  }
  // auto: local Claude Code -> stored Claude key -> stored OpenAI key (skipping usage-capped providers)
  if (ok('claude-cli') && !cappedNotice('claude-cli', 'Claude Code · CLI') && (await hasClaudeCli())) {
    return { backend: 'claude-cli' }
  }
  if (hasApiKey('anthropic') && ok('anthropic') && !cappedNotice('anthropic', 'Anthropic')) {
    return { backend: 'claude', apiKey: getApiKey('anthropic') }
  }
  if (hasApiKey('openai') && ok('openai') && !cappedNotice('openai', 'OpenAI')) {
    return { backend: 'openai', apiKey: getApiKey('openai') }
  }
  return null
}

// --- Status / build -------------------------------------------------------------------------------

let building = false
let activeGraphBuild: Promise<GraphStatus> | null = null
let buildFenceCount = 0
let buildFenceWait: Promise<void> | null = null
let releaseBuildFenceWait: (() => void) | null = null
let lastError: string | null = null
// Bumped by every purge, read by the build in flight so it can discard what it wrote.
let graphPurgeGeneration = 0

export async function graphifyStatus(): Promise<GraphStatus> {
  const s = getSettings()
  const python = await detectPython()
  const backend = python ? await pickBackend() : null
  let lastBuiltAt: number | undefined
  let nodes: number | undefined
  let edges: number | undefined
  try {
    const gp = graphJsonPath()
    if (existsSync(gp)) {
      lastBuiltAt = statSync(gp).mtimeMs
      const g = JSON.parse(readFileSync(gp, 'utf8'))
      nodes = Array.isArray(g.nodes) ? g.nodes.length : undefined
      edges = Array.isArray(g.links) ? g.links.length : undefined
    }
  } catch {
    /* no graph yet */
  }
  return {
    enabled: s.graphifyEnabled,
    installed: !!python,
    backend: backend?.backend ?? null,
    building,
    hasGraph: existsSync(graphJsonPath()),
    lastBuiltAt,
    nodes,
    edges,
    error: lastError
  }
}

/**
 * Task MI-5 — whether graphify must refuse outright: transcripts are encrypted and there is no readable
 * plaintext substitute to point it at. When `publishBrainPages` is on, `graphifySourceDir` below routes
 * the build at the plaintext `wiki/` mirror instead (canonical, CRM-corrected names) and the build
 * proceeds normally — this is what removes the old encryption/graph deadlock. Pure so the routing
 * decision is unit-testable without invoking any child process (detectPython/pickBackend do real
 * subprocess I/O).
 */
export function graphifyRefusalReason(s: Settings): string | null {
  if (s.encryptTranscripts && !s.publishBrainPages) {
    return 'Knowledge graph is unavailable while at-rest encryption is on (your notes are encrypted on disk). Turn on "Publish meeting intelligence" in Settings to build it from the plaintext wiki mirror instead.'
  }
  return null
}

/** Task MI-5 — the directory graphify should scan: the plaintext `wiki/` mirror when transcripts are
 *  encrypted AND the user has explicitly consented to publish it (`publishBrainPages`), otherwise the
 *  meetings folder directly (unchanged pre-MI-5 behavior). Pure, same testability rationale as
 *  graphifyRefusalReason above. */
export function graphifySourceDir(s: Settings): string {
  // Prefer the plaintext wiki/ mirror whenever publishing is on: it is readable even under at-rest
  // encryption AND it excludes confidential meetings (the raw folder does neither). Fall back to the raw
  // meetings folder only when nothing is published — and confidentialGraphRefusal() blocks that fallback
  // whenever any meeting is confidential, so a confidential note is never fed into the graph. (QA #10)
  return s.publishBrainPages ? join(resolveMeetingsFolder(s), 'wiki') : resolveMeetingsFolder(s)
}

/** Non-pure companion to graphifyRefusalReason (it does file I/O, so it cannot live in that pure
 *  function): refuse to build when a confidential meeting would reach the graph. The published wiki/
 *  mirror excludes confidential meetings; the raw meetings folder does not. So whenever publishing is OFF
 *  (source = raw folder) and any meeting is flagged confidential, a build would extract that confidential
 *  content into the Dust-readable knowledge graph. Refuse until the user turns publishing on (which builds
 *  from the confidential-free mirror instead). (QA #10) */
async function confidentialGraphRefusal(s: Settings): Promise<string | null> {
  if (s.publishBrainPages) return null // source is the wiki mirror, which already excludes confidential
  if ((await readConfidentialMeetings(s)).size === 0) return null
  return 'Some meetings are marked confidential, but the knowledge graph is built from your meetings folder, which still includes them. Turn on "Publish meeting intelligence" in Settings so the graph is built from the confidential-free published mirror instead.'
}

/** Build (or incrementally update) the notes graph. Returns the final status. */
export function buildGraph(incremental = false): Promise<GraphStatus> {
  if (buildFenceCount > 0) return (buildFenceWait || Promise.resolve()).then(() => buildGraph(incremental))
  // Preserve the explicit Rebuild command's existing behavior while another build is active: return
  // the current status immediately. The active promise remains available to deletion fences below.
  if (activeGraphBuild) return graphifyStatus()
  const operation = runGraphBuild(incremental)
  activeGraphBuild = operation
  const clear = (): void => {
    if (activeGraphBuild === operation) activeGraphBuild = null
  }
  void operation.then(clear, clear)
  return operation
}

/** Hold graph publication out of a source-file deletion window and join any build already in flight. */
export async function acquireGraphBuildFence(): Promise<() => void> {
  if (buildFenceCount === 0) {
    buildFenceWait = new Promise<void>((resolve) => {
      releaseBuildFenceWait = resolve
    })
  }
  buildFenceCount += 1
  const currentBuild = activeGraphBuild
  if (currentBuild)
    await currentBuild.then(
      () => undefined,
      () => undefined
    )
  let released = false
  return () => {
    if (released) return
    released = true
    buildFenceCount -= 1
    if (buildFenceCount === 0) {
      const release = releaseBuildFenceWait
      releaseBuildFenceWait = null
      buildFenceWait = null
      release?.()
    }
  }
}

async function runGraphBuild(incremental: boolean): Promise<GraphStatus> {
  if (building) return graphifyStatus()
  // When at-rest encryption is on with no plaintext substitute available, the saved notes are ciphertext
  // that graphify can't read — a manual Rebuild would produce a garbage graph. scheduleRebuild() already
  // skips for this reason; guard the shared entrypoint too so the Rebuild button can't bypass it.
  const refusal = graphifyRefusalReason(getSettings())
  if (refusal) {
    lastError = refusal
    return graphifyStatus()
  }
  // Set the lock SYNCHRONOUSLY before any await — detectPython()/pickBackend() do child-process I/O
  // that yields to the event loop, so a second caller (rebuild double-click + the debounced timer)
  // could otherwise pass the `if (building)` check and spawn a concurrent build into the same outDir.
  // This must precede the asynchronous confidentiality check too: a transcript discard joins a build
  // already admitted by the debounce timer before it removes that build's source file.
  building = true
  const generationAtStart = graphPurgeGeneration
  lastError = null
  try {
    // Confidentiality fail-closed: never feed a confidential meeting into the graph (QA #10).
    const confidentialRefusal = await confidentialGraphRefusal(getSettings())
    if (confidentialRefusal) {
      lastError = confidentialRefusal
    } else {
      const python = await detectPython()
      const picked = python ? await pickBackend() : null
      if (!python) {
        if (incremental && (await materializeNativeGraphFromBrain(getSettings()))) {
          lastError = null
        } else {
          lastError = 'graphify is not installed. Run: pip install graphifyy (or: uv tool install graphifyy).'
        }
      } else if (!picked) {
        if (incremental && (await materializeNativeGraphFromBrain(getSettings()))) {
          lastError = null
        } else {
          lastError = 'No extraction backend. Install Claude Code, or add a Claude/OpenAI key in Settings → AI.'
        }
      } else {
        const notes = graphifySourceDir(getSettings())
        // Graph extraction is explicitly exempt from the CLI/Anthropic interactive guardrail (see
        // shared/providers.ts applyInteractiveGuardrail) — it's a bounded, infrequent background job where
        // extraction quality matters more than per-call cost, so it's allowed to reach for Opus. 'openai'
        // gets no override (no Anthropic Opus equivalent) — unchanged, whatever graphifyy's own default is.
        const modelArg =
          picked.backend === 'claude-cli' ? 'opus' : picked.backend === 'claude' ? 'claude-opus-4-8' : undefined
        const args = [
          'build',
          '--input',
          notes,
          '--out',
          outDir(),
          '--backend',
          picked.backend,
          ...(modelArg ? ['--model', modelArg] : [])
        ]
        if (incremental) args.push('--incremental')
        const { stdout } = await exec(
          python,
          [runnerPath(), ...args],
          execOpts(
            { timeout: 10 * 60_000, maxBuffer: 16 * 1024 * 1024 },
            picked.apiKey ? { GRAPHIFY_API_KEY: picked.apiKey } : {}
          )
        )
        const line = stdout.trim().split('\n').filter(Boolean).pop() || '{}'
        const res = JSON.parse(line) as { ok: boolean; error?: string }
        if (!res.ok) {
          if (incremental && (await materializeNativeGraphFromBrain(getSettings()))) {
            lastError = null
          } else {
            lastError = res.error || 'Graph build failed.'
          }
        }
      }
    }
  } catch (e) {
    lastError = e instanceof Error ? e.message : String(e)
  } finally {
    // A purge that landed while the runner worked (a meeting delete, the retention sweep, Delete everything
    // or an erasure) wins: the build read notes that are gone, so what it wrote is removed and not reported.
    if (graphPurgeGeneration !== generationAtStart) {
      purgeGraphArtifacts()
      lastError = null
    }
    building = false
  }
  return graphifyStatus()
}

// --- Debounced auto-rebuild (after each saved note) ----------------------------------------------

let rebuildTimer: NodeJS.Timeout | null = null
const REBUILD_DEBOUNCE_MS = 2_500
interface ScheduledRebuild {
  assertAdmission?: () => void
  settle: () => void
}
const scheduledRebuilds: ScheduledRebuild[] = []

function settleScheduledRebuilds(rebuilds: ScheduledRebuild[]): void {
  for (const rebuild of rebuilds) rebuild.settle()
}

function fireScheduledRebuild(): void {
  rebuildTimer = null
  const rebuilds = scheduledRebuilds.splice(0)
  if (!rebuilds.length) return
  // A build is already running — keep every receipt joined to the next build or a closed admission
  // check, rather than reporting settlement while an earlier build can still publish its graph.
  if (building || buildFenceCount > 0) {
    scheduledRebuilds.unshift(...rebuilds)
    rebuildTimer = setTimeout(fireScheduledRebuild, 5_000)
    return
  }

  let hasAdmittedRequest = false
  for (const rebuild of rebuilds) {
    try {
      rebuild.assertAdmission?.()
      hasAdmittedRequest = true
    } catch {
      // A sealed/discarded receipt cannot start a new build. If another request remains admitted,
      // however, join the shared build too because it still scans the same source folder.
    }
  }
  if (!hasAdmittedRequest) {
    settleScheduledRebuilds(rebuilds)
    return
  }
  // buildGraph takes its lock synchronously before its first await, and this promise covers its full
  // runner lifecycle. Disregard waits for this callback before deleting the source transcript.
  void buildGraph(true).then(
    () => settleScheduledRebuilds(rebuilds),
    () => settleScheduledRebuilds(rebuilds)
  )
}

/** Called after a note/meeting is saved. Coalesces a burst of saves into one incremental rebuild.
 *  onSettled is receipt ownership: it fires after the shared build finishes or the request is safely
 *  refused, so Disregard can join all graph publication that could include its source transcript. */
export async function scheduleRebuild(assertAdmission?: () => void, onSettled?: () => void): Promise<void> {
  let settled = false
  const settle = (): void => {
    if (settled) return
    settled = true
    onSettled?.()
  }
  try {
    assertAdmission?.()
    const s = getSettings()
    if (!s.graphifyEnabled || !s.graphifyAutoRebuild) {
      settle()
      return
    }
    // Encrypted transcripts are unreadable by the graphify runner UNLESS publishBrainPages routes the
    // build at the plaintext wiki/ mirror instead — see graphifyRefusalReason/graphifySourceDir above.
    if (graphifyRefusalReason(s)) {
      settle()
      return
    }
    if (await confidentialGraphRefusal(s)) {
      settle()
      return // don't auto-build a graph that would include a confidential meeting (QA #10)
    }
    assertAdmission?.()
    scheduledRebuilds.push({ assertAdmission, settle })
    if (rebuildTimer) clearTimeout(rebuildTimer)
    rebuildTimer = setTimeout(fireScheduledRebuild, REBUILD_DEBOUNCE_MS)
  } catch (error) {
    settle()
    throw error
  }
}

// --- Related notes (read graph.json neighbours) --------------------------------------------------

interface GNode {
  id: string
  label: string
  file_type?: string
  source_file?: string
  node_type?: string
  community?: string
}
interface GLink {
  source: string
  target: string
  relation?: string
  confidence?: string
  source_file?: string
}
interface NativeGraphPayload {
  source?: string
  nodes: GNode[]
  links: GLink[]
  [key: string]: unknown
}

function writeAtomicUtf8(targetPath: string, content: string): void {
  const dir = outDir()
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  const tmp = `${targetPath}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, content, 'utf8')
  renameSync(tmp, targetPath)
}

function linkEndpointId(endpoint: unknown): string {
  if (typeof endpoint === 'string') return endpoint
  if (endpoint && typeof endpoint === 'object' && 'id' in endpoint) {
    return String((endpoint as { id: unknown }).id ?? '')
  }
  return ''
}

function isDocumentNode(n?: GNode): boolean {
  return !!n && (n.file_type === 'document' || n.file_type === 'paper')
}

/**
 * Pure deterministic graph prune for one deleted meeting:
 * removes the meeting document node (`meeting:<slug>`), every node/link whose `source_file`
 * basename matches `safeName`, and every concept/entity node that is no longer reachable from
 * any surviving document node (or isolated with degree 0 in a document-free graph).
 */
export function pruneGraphData<T extends { nodes: GNode[]; links: GLink[] }>(
  graph: T,
  safeName: string
): { graph: T; removedNodes: number; removedLinks: number } {
  const base = basename(safeName)
  const meetingId = `meeting:${slugify(base)}`
  const nodes = Array.isArray(graph.nodes) ? graph.nodes : []
  const links = Array.isArray(graph.links) ? graph.links : []
  const hadDocs = nodes.some((n) => isDocumentNode(n))

  const removedIds = new Set<string>()
  for (const n of nodes) {
    if (n.id === meetingId || (n.source_file && basename(n.source_file) === base)) {
      removedIds.add(n.id)
    }
  }

  const origById = new Map(nodes.map((n) => [n.id, n]))
  const hadDirectDocLink = new Set<string>()
  if (hadDocs) {
    for (const l of links) {
      const u = linkEndpointId(l.source)
      const v = linkEndpointId(l.target)
      const nu = origById.get(u)
      const nv = origById.get(v)
      if (!nu || !nv) continue
      if (isDocumentNode(nu) && !isDocumentNode(nv)) hadDirectDocLink.add(v)
      if (isDocumentNode(nv) && !isDocumentNode(nu)) hadDirectDocLink.add(u)
    }
  }

  const filterLinks = (drop: Set<string>): GLink[] =>
    links.filter((l) => {
      if (l.source_file && basename(l.source_file) === base) return false
      const u = linkEndpointId(l.source)
      const v = linkEndpointId(l.target)
      return !!u && !!v && !drop.has(u) && !drop.has(v)
    })

  let remainingLinks = filterLinks(removedIds)

  // Drop any non-document node (person, deal, account, topic) that was directly linked to a
  // deleted meeting document and now has zero remaining direct links to any surviving document.
  // Indirect nodes (e.g. sector linked only via account) remain eligible for BFS reachability below.
  if (hadDocs && removedIds.size > 0) {
    const stillHasDirectDocLink = new Set<string>()
    for (const l of remainingLinks) {
      const u = linkEndpointId(l.source)
      const v = linkEndpointId(l.target)
      const nu = origById.get(u)
      const nv = origById.get(v)
      if (!nu || !nv) continue
      if (isDocumentNode(nu) && !isDocumentNode(nv)) stillHasDirectDocLink.add(v)
      if (isDocumentNode(nv) && !isDocumentNode(nu)) stillHasDirectDocLink.add(u)
    }
    let added = false
    for (const id of hadDirectDocLink) {
      if (!removedIds.has(id) && !stillHasDirectDocLink.has(id)) {
        removedIds.add(id)
        added = true
      }
    }
    if (added) remainingLinks = filterLinks(removedIds)
  }

  const remainingNodes = nodes.filter((n) => !removedIds.has(n.id))
  const byId = new Map(remainingNodes.map((n) => [n.id, n]))

  // Build undirected adjacency over surviving nodes
  const adj = new Map<string, Set<string>>()
  for (const l of remainingLinks) {
    const u = linkEndpointId(l.source)
    const v = linkEndpointId(l.target)
    if (!byId.has(u) || !byId.has(v)) continue
    let su = adj.get(u)
    if (!su) {
      su = new Set()
      adj.set(u, su)
    }
    su.add(v)
    let sv = adj.get(v)
    if (!sv) {
      sv = new Set()
      adj.set(v, sv)
    }
    sv.add(u)
  }

  let keptIds: Set<string>
  if (hadDocs) {
    keptIds = new Set<string>()
    const queue: string[] = []
    for (const n of remainingNodes) {
      if (isDocumentNode(n)) {
        keptIds.add(n.id)
        queue.push(n.id)
      }
    }
    while (queue.length > 0) {
      const cur = queue.shift()!
      const neighbors = adj.get(cur)
      if (!neighbors) continue
      for (const next of neighbors) {
        if (!keptIds.has(next)) {
          keptIds.add(next)
          queue.push(next)
        }
      }
    }
  } else {
    keptIds = new Set<string>()
    for (const n of remainingNodes) {
      if ((adj.get(n.id)?.size ?? 0) > 0) keptIds.add(n.id)
    }
  }

  const nextNodes = remainingNodes.filter((n) => keptIds.has(n.id))
  const nextLinks = remainingLinks.filter((l) => keptIds.has(linkEndpointId(l.source)) && keptIds.has(linkEndpointId(l.target)))
  return {
    graph: { ...graph, nodes: nextNodes, links: nextLinks },
    removedNodes: nodes.length - nextNodes.length,
    removedLinks: links.length - nextLinks.length
  }
}

/** Self-contained offline interactive HTML5 canvas viewer for the knowledge graph. */
export function renderNativeGraphHtml(graph: { nodes: GNode[]; links: GLink[] }): string {
  const safeJson = JSON.stringify({ nodes: graph.nodes, links: graph.links }).replace(/</g, '\\u003c')
  const csp =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'"
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>Mantu Intelligence Knowledge Graph</title>
<style>
  :root {
    --bg: hsl(222 28% 8%);
    --panel: hsl(222 24% 12%);
    --border: hsl(220 18% 22%);
    --text: hsl(210 25% 94%);
    --muted: hsl(215 16% 64%);
    --meeting: hsl(212 92% 62%);
    --person: hsl(156 68% 52%);
    --account: hsl(34 94% 60%);
    --deal: hsl(278 82% 68%);
    --sector: hsl(190 78% 56%);
    --topic: hsl(342 78% 64%);
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; background: var(--bg); color: var(--text); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; overflow: hidden; }
  .layout { display: grid; grid-template-columns: 280px 1fr; height: 100vh; }
  .sidebar { background: var(--panel); border-right: 1px solid var(--border); padding: 16px; display: flex; flex-direction: column; gap: 12px; overflow: auto; }
  h1 { font-size: 15px; margin: 0; font-weight: 600; letter-spacing: 0.01em; }
  .stats { font-size: 12px; color: var(--muted); }
  input { width: 100%; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--border); background: var(--bg); color: var(--text); font-size: 13px; }
  .legend { display: flex; flex-wrap: wrap; gap: 8px; font-size: 11px; color: var(--muted); }
  .legend span { display: inline-flex; align-items: center; gap: 5px; }
  .dot { width: 9px; height: 9px; border-radius: 50%; display: inline-block; }
  .inspector { border-top: 1px solid var(--border); padding-top: 12px; font-size: 12px; }
  .inspector h2 { font-size: 13px; margin: 0 0 6px; }
  .inspector ul { margin: 6px 0 0; padding-left: 16px; color: var(--muted); }
  .inspector li { margin-bottom: 4px; }
  canvas { width: 100%; height: 100%; display: block; cursor: grab; }
  canvas:active { cursor: grabbing; }
</style>
</head>
<body>
<div class="layout">
  <aside class="sidebar">
    <h1>Knowledge Graph</h1>
    <div class="stats" id="stats"></div>
    <input id="search" type="search" placeholder="Filter nodes..." autocomplete="off">
    <div class="legend">
      <span><i class="dot" style="background:var(--meeting)"></i>Meeting</span>
      <span><i class="dot" style="background:var(--person)"></i>Person</span>
      <span><i class="dot" style="background:var(--account)"></i>Account</span>
      <span><i class="dot" style="background:var(--deal)"></i>Deal</span>
      <span><i class="dot" style="background:var(--sector)"></i>Sector</span>
      <span><i class="dot" style="background:var(--topic)"></i>Topic</span>
    </div>
    <div class="inspector" id="inspector"><div class="stats">Click a node to inspect connections.</div></div>
  </aside>
  <canvas id="canvas"></canvas>
</div>
<script>
const DATA = ${safeJson};
const COLORS = {
  meeting: 'hsl(212 92% 62%)',
  person: 'hsl(156 68% 52%)',
  account: 'hsl(34 94% 60%)',
  deal: 'hsl(278 82% 68%)',
  sector: 'hsl(190 78% 56%)',
  topic: 'hsl(342 78% 64%)',
  concept: 'hsl(190 78% 56%)'
};
const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');
const statsEl = document.getElementById('stats');
const searchEl = document.getElementById('search');
const inspectorEl = document.getElementById('inspector');

const nodes = DATA.nodes.map((n, i) => {
  const angle = (i / Math.max(1, DATA.nodes.length)) * Math.PI * 2;
  const radius = 140 + (i % 5) * 42;
  const kind = n.node_type || (n.file_type === 'document' ? 'meeting' : (n.id.includes(':') ? n.id.split(':')[0] : 'concept'));
  return { ...n, kind, x: Math.cos(angle) * radius, y: Math.sin(angle) * radius, vx: 0, vy: 0 };
});
const byId = new Map(nodes.map((n) => [n.id, n]));
const links = DATA.links.map((l) => ({
  source: byId.get(typeof l.source === 'string' ? l.source : l.source?.id),
  target: byId.get(typeof l.target === 'string' ? l.target : l.target?.id),
  relation: l.relation || 'related'
})).filter((l) => l.source && l.target);

statsEl.textContent = nodes.length + ' nodes · ' + links.length + ' links';

let panX = 0, panY = 0, scale = 1, selected = null, filter = '', dragging = false, dragX = 0, dragY = 0;

function resize() {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = canvas.clientWidth * dpr;
  canvas.height = canvas.clientHeight * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener('resize', resize);
resize();

for (let step = 0; step < 120; step++) {
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j];
      const dx = b.x - a.x, dy = b.y - a.y;
      const d2 = Math.max(25, dx * dx + dy * dy);
      const f = 1800 / d2;
      const dist = Math.sqrt(d2);
      a.vx -= (dx / dist) * f; a.vy -= (dy / dist) * f;
      b.vx += (dx / dist) * f; b.vy += (dy / dist) * f;
    }
  }
  for (const l of links) {
    const dx = l.target.x - l.source.x, dy = l.target.y - l.source.y;
    const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
    const f = (dist - 110) * 0.03;
    l.source.vx += (dx / dist) * f; l.source.vy += (dy / dist) * f;
    l.target.vx -= (dx / dist) * f; l.target.vy -= (dy / dist) * f;
  }
  for (const n of nodes) {
    n.vx = (n.vx - n.x * 0.008) * 0.82;
    n.vy = (n.vy - n.y * 0.008) * 0.82;
    n.x += n.vx; n.y += n.vy;
  }
}

function toScreen(n) {
  return { x: canvas.clientWidth / 2 + panX + n.x * scale, y: canvas.clientHeight / 2 + panY + n.y * scale };
}

function draw() {
  ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
  const query = filter.trim().toLowerCase();
  const activeIds = selected ? new Set([selected.id]) : null;
  if (selected) {
    for (const l of links) {
      if (l.source.id === selected.id) activeIds.add(l.target.id);
      if (l.target.id === selected.id) activeIds.add(l.source.id);
    }
  }
  ctx.lineWidth = 1;
  for (const l of links) {
    const a = toScreen(l.source), b = toScreen(l.target);
    const dim = activeIds && (!activeIds.has(l.source.id) || !activeIds.has(l.target.id));
    ctx.strokeStyle = dim ? 'hsla(215 18% 45% / 0.12)' : 'hsla(215 24% 68% / 0.38)';
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
  }
  ctx.font = '11px -apple-system, BlinkMacSystemFont, sans-serif';
  for (const n of nodes) {
    const p = toScreen(n);
    const matches = !query || n.label.toLowerCase().includes(query) || n.kind.toLowerCase().includes(query);
    const dim = !matches || (activeIds && !activeIds.has(n.id));
    const r = n.kind === 'meeting' ? 8 : 6;
    ctx.globalAlpha = dim ? 0.2 : 1;
    ctx.fillStyle = COLORS[n.kind] || COLORS.concept;
    ctx.beginPath(); ctx.arc(p.x, p.y, selected && selected.id === n.id ? r + 2 : r, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'hsl(210 25% 92%)';
    ctx.fillText(n.label.slice(0, 36), p.x + r + 5, p.y + 4);
  }
  ctx.globalAlpha = 1;
}

function showInspector(node) {
  if (!node) {
    inspectorEl.innerHTML = '<div class="stats">Click a node to inspect connections.</div>';
    return;
  }
  const connected = links
    .filter((l) => l.source.id === node.id || l.target.id === node.id)
    .map((l) => ({ other: l.source.id === node.id ? l.target : l.source, rel: l.relation }));
  const h2 = document.createElement('h2');
  h2.textContent = node.label;
  const meta = document.createElement('div');
  meta.className = 'stats';
  meta.textContent = node.kind + (node.source_file ? ' · ' + node.source_file : '');
  const ul = document.createElement('ul');
  for (const item of connected) {
    const li = document.createElement('li');
    li.textContent = item.rel + ' -> ' + item.other.label;
    ul.appendChild(li);
  }
  inspectorEl.replaceChildren(h2, meta, ul);
}

searchEl.addEventListener('input', () => { filter = searchEl.value; draw(); });
canvas.addEventListener('mousedown', (e) => {
  const rect = canvas.getBoundingClientRect();
  const x = e.clientX - rect.left, y = e.clientY - rect.top;
  const hit = nodes.find((n) => {
    const p = toScreen(n);
    return Math.hypot(p.x - x, p.y - y) <= 12;
  });
  if (hit) { selected = hit; showInspector(hit); draw(); return; }
  selected = null; showInspector(null); draw();
  dragging = true; dragX = e.clientX; dragY = e.clientY;
});
window.addEventListener('mousemove', (e) => {
  if (!dragging) return;
  panX += e.clientX - dragX; panY += e.clientY - dragY;
  dragX = e.clientX; dragY = e.clientY;
  draw();
});
window.addEventListener('mouseup', () => { dragging = false; });
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  scale = Math.max(0.3, Math.min(3, scale * (e.deltaY < 0 ? 1.1 : 0.9)));
  draw();
}, { passive: false });
draw();
</script>
</body>
</html>
`
}

async function buildNativeGraphFromBrain(s: Settings): Promise<NativeGraphPayload> {
  const brainGraph = readGraph(s)
  const idx = readIndex(s)
  const confidential = await readConfidentialMeetings(s)

  // Map `meeting:<slug>` -> source file basename from index and stored extractions
  const meetingFileByNodeId = new Map<string, string>()
  for (const key of Object.keys(idx.ingested)) {
    meetingFileByNodeId.set(`meeting:${slugify(key)}`, basename(key))
  }
  const topicsByMeetingId = new Map<string, string[]>()
  for (const slug of listMeetingExtractions(s)) {
    const x = readMeetingExtraction(s, slug)
    if (!x) continue
    const file = x.source_file ? basename(x.source_file) : ''
    const nodeId = file ? `meeting:${slugify(file)}` : `meeting:${slug}`
    if (file) meetingFileByNodeId.set(nodeId, file)
    if (Array.isArray(x.topics) && x.topics.length > 0) {
      topicsByMeetingId.set(nodeId, x.topics)
    }
  }

  const excludedMeetings = new Set<string>()
  const nodes: GNode[] = []
  const nodeIds = new Set<string>()
  const pushNode = (node: GNode): void => {
    if (nodeIds.has(node.id)) return
    nodeIds.add(node.id)
    nodes.push(node)
  }

  for (const n of brainGraph.nodes) {
    if (n.type === 'meeting') {
      const file = meetingFileByNodeId.get(n.id) ?? n.label
      if (confidential.has(basename(file))) {
        excludedMeetings.add(n.id)
        continue
      }
      pushNode({
        id: n.id,
        label: n.label,
        file_type: 'document',
        source_file: file,
        node_type: 'meeting',
        community: 'meeting'
      })
    } else {
      pushNode({
        id: n.id,
        label: n.label,
        file_type: 'concept',
        node_type: n.type,
        community: n.type
      })
    }
  }

  const links: GLink[] = []
  const linkKeys = new Set<string>()
  const pushLink = (link: GLink): void => {
    const key = `${link.source}|${link.target}|${link.relation ?? ''}`
    if (linkKeys.has(key)) return
    linkKeys.add(key)
    links.push(link)
  }

  for (const e of brainGraph.edges) {
    if (excludedMeetings.has(e.from) || excludedMeetings.has(e.to)) continue
    if (!nodeIds.has(e.from) || !nodeIds.has(e.to)) continue
    pushLink({ source: e.from, target: e.to, relation: e.rel, confidence: e.confidence })
  }

  for (const [meetingId, topics] of topicsByMeetingId) {
    if (excludedMeetings.has(meetingId) || !nodeIds.has(meetingId)) continue
    for (const rawTopic of topics) {
      const label = rawTopic.trim()
      if (!label) continue
      const topicId = `topic:${slugify(label)}`
      pushNode({ id: topicId, label, file_type: 'concept', node_type: 'topic', community: 'topic' })
      pushLink({ source: meetingId, target: topicId, relation: 'discusses', confidence: 'EXTRACTED' })
    }
  }

  // Keep only nodes reachable from surviving non-confidential meeting documents
  if (nodes.length === 0) return { source: 'metis-brain', nodes: [], links: [] }
  const pruned = pruneGraphData({ source: 'metis-brain', nodes, links }, '__none__')
  return pruned.graph
}

/**
 * Materialize `userData/graph/graph.json` and interactive `userData/graph/graph.html` directly from
 * `.brain/graph.json` (plus meeting extraction topics) with zero Python or external LLM dependency.
 * Respects encryption/confidentiality guards and concurrent purge generations.
 */
export async function materializeNativeGraphFromBrain(s: Settings = getSettings()): Promise<boolean> {
  if (graphifyRefusalReason(s)) return false
  const gen = graphPurgeGeneration
  if (await confidentialGraphRefusal(s)) return false
  if (graphPurgeGeneration !== gen) return false
  const payload = await buildNativeGraphFromBrain(s)
  if (graphPurgeGeneration !== gen) return false
  if (payload.nodes.length === 0) return false
  writeAtomicUtf8(graphJsonPath(), JSON.stringify(payload, null, 2))
  writeAtomicUtf8(graphHtmlPath(), renderNativeGraphHtml(payload))
  if (graphPurgeGeneration !== gen) {
    purgeGraphArtifacts()
    return false
  }
  return true
}

/**
 * Keep `userData/graph/graph.json` + `graph.html` synchronized with `.brain/graph.json` after
 * every meeting ingest or edit. Preserves a richer external `graphify` build if one already
 * includes all current meetings; otherwise writes the native brain graph immediately.
 */
export async function syncGraphFromBrain(s: Settings = getSettings()): Promise<boolean> {
  if (graphifyRefusalReason(s)) return false
  if (await confidentialGraphRefusal(s)) return false
  const gp = graphJsonPath()
  if (existsSync(gp)) {
    try {
      const existing = JSON.parse(readFileSync(gp, 'utf8')) as NativeGraphPayload
      if (existing.source !== 'metis-brain' && Array.isArray(existing.nodes) && existing.nodes.length > 0) {
        const brainGraph = readGraph(s)
        const existingDocs = new Set(
          existing.nodes
            .filter((n) => isDocumentNode(n))
            .map((n) => (n.source_file ? basename(n.source_file) : n.id))
        )
        const idx = readIndex(s)
        const allRepresented = brainGraph.nodes
          .filter((n) => n.type === 'meeting')
          .every((n) => {
            const match = Object.keys(idx.ingested).find((k) => `meeting:${slugify(k)}` === n.id)
            return existingDocs.has(match ? basename(match) : n.id)
          })
        if (allRepresented) return false
      }
    } catch {
      /* corrupt existing graph.json: overwrite cleanly from brain */
    }
  }
  return materializeNativeGraphFromBrain(s)
}

/**
 * Deterministically remove one deleted (or newly confidential) meeting from `userData/graph/graph.json`
 * and regenerate `graph.html`, keeping every surviving meeting intact. Purges all graph artifacts when
 * zero nodes remain, and removes `graphify-out/` so its manifest cannot leak the deleted meeting title.
 */
export async function pruneDeletedMeetingFromGraph(safeName: string, s: Settings = getSettings()): Promise<void> {
  const base = basename(safeName)
  if (!base) return
  graphPurgeGeneration += 1
  try {
    if (existsSync(runnerOutDir())) rmSync(runnerOutDir(), { recursive: true, force: true })
  } catch (e) {
    console.warn('[graphify] pruneDeletedMeetingFromGraph: could not remove runner dir', e)
  }
  const gp = graphJsonPath()
  if (!existsSync(gp)) return
  try {
    const parsed = JSON.parse(readFileSync(gp, 'utf8')) as NativeGraphPayload
    const sourceGraph =
      parsed.source === 'metis-brain' && existsSync(brainDir(s)) ? await buildNativeGraphFromBrain(s) : parsed
    const { graph: next } = pruneGraphData(sourceGraph, base)
    if (next.nodes.length === 0) {
      purgeGraphArtifacts()
      return
    }
    writeAtomicUtf8(gp, JSON.stringify(next, null, 2))
    writeAtomicUtf8(graphHtmlPath(), renderNativeGraphHtml(next))
  } catch (e) {
    console.warn('[graphify] pruneDeletedMeetingFromGraph: could not prune graph, purging instead', e)
    purgeGraphArtifacts()
  }
}

/**
 * For a given note file, surface (a) its topics — concept nodes it contains plus concepts it links to —
 * and (b) related notes — other note files connected through those shared concepts (1- or 2-hop) or by a
 * direct edge. This is what makes the connections between notes legible inside Métis.
 *
 * Pure over a parsed graph so it's unit-testable without Electron; `relatedNotes` wraps it with file IO.
 */
export function computeRelated(g: { nodes: GNode[]; links: GLink[] }, noteFile: string): GraphRelated {
  const base = basename(noteFile)
  const byId = new Map(g.nodes.map((n) => [n.id, n]))
  const sf = (n?: GNode): string => (n?.source_file ? basename(n.source_file) : '')
  const isNote = (n?: GNode): boolean => !!n && (n.file_type === 'document' || n.file_type === 'paper')
  const isConcept = (n?: GNode): boolean => !!n && !isNote(n)

  const mine = new Set(g.nodes.filter((n) => sf(n) === base).map((n) => n.id))
  if (mine.size === 0) return { ok: true, topics: [], notes: [] }

  const topicIds = new Set<string>()
  for (const id of mine) if (isConcept(byId.get(id))) topicIds.add(id) // concepts this note contains

  const related = new Map<string, { title: string; via: Set<string> }>()
  const addNote = (n: GNode | undefined, via?: string): void => {
    if (!isNote(n) || !n!.source_file || sf(n) === base) return
    const key = sf(n)
    const cur = related.get(key) || { title: n!.label, via: new Set<string>() }
    if (via) cur.via.add(via)
    related.set(key, cur)
  }

  // 1-hop from my nodes.
  const neighborConcepts = new Set<string>()
  for (const l of g.links) {
    const uMine = mine.has(l.source)
    const vMine = mine.has(l.target)
    if (uMine === vMine) continue
    const mineNode = byId.get(uMine ? l.source : l.target)
    const other = byId.get(uMine ? l.target : l.source)
    if (!other) continue
    if (isNote(other)) addNote(other, isConcept(mineNode) ? mineNode!.label : l.relation || 'related')
    else {
      neighborConcepts.add(other.id)
      topicIds.add(other.id)
    }
  }

  // 2-hop: other notes that also link to one of my neighbour concepts.
  for (const cId of neighborConcepts) {
    const topic = byId.get(cId)
    for (const l of g.links) {
      const otherId = l.source === cId ? l.target : l.target === cId ? l.source : null
      if (!otherId || mine.has(otherId)) continue
      addNote(byId.get(otherId), topic?.label)
    }
  }

  return {
    ok: true,
    topics: [...topicIds]
      .map((id) => byId.get(id)?.label)
      .filter((x): x is string => !!x)
      .slice(0, 12),
    notes: [...related.entries()]
      .map(([file, r]) => ({ file, title: r.title, via: [...r.via].slice(0, 3) }))
      .slice(0, 12)
  }
}

export function relatedNotes(noteFile: string): GraphRelated {
  const gp = graphJsonPath()
  if (!existsSync(gp)) return { ok: false, error: 'No graph yet — build it first.', topics: [], notes: [] }
  try {
    return computeRelated(JSON.parse(readFileSync(gp, 'utf8')), noteFile)
  } catch {
    return { ok: false, error: 'Graph file unreadable.', topics: [], notes: [] }
  }
}

export function graphHtml(): string | null {
  return existsSync(graphHtmlPath()) ? graphHtmlPath() : null
}

/**
 * Delete every plaintext graph artifact Metis owns under userData/graph: graph.json, graph.html, and the
 * runner's own `graphify-out/` (resources/graphify_runner.py chdirs into this directory precisely so
 * graphify's manifest lands here, and that manifest keys every scanned note by its plaintext
 * `slug(title)` filename plus mtime + MD5 — the meeting titles opaqueNamePart exists to hide).
 *
 * Called when at-rest encryption is toggled ON, and from the full "Delete all Metis data" wipe. Once
 * notes are encrypted on disk the graph can no longer be (re)built, but previously-built CLEARTEXT
 * artifacts would otherwise linger on disk — graph.json holds every meeting's topics/entities,
 * graph.html renders them, manifest.json names them — leaking exactly the meeting content the
 * encryption is meant to protect. Best-effort: never throws (a failed unlink must not crash the
 * settings write that triggered it). Returns whether anything was actually removed, so a caller only
 * audit-logs `graph.purged` for a purge that really happened. It also marks any build in flight as stale.
 */
export function purgeGraphArtifacts(): boolean {
  graphPurgeGeneration += 1
  let removed = false
  for (const p of [graphJsonPath(), graphHtmlPath(), runnerOutDir()]) {
    try {
      if (!existsSync(p)) continue
      rmSync(p, { recursive: true, force: true })
      removed = true
    } catch (e) {
      console.warn('[graphify] purgeGraphArtifacts: could not remove', p, e)
    }
  }
  return removed
}

import { execFile, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/ipc'
import { wikiDir } from './brain/wiki-files'
import { runnerLine } from './graph-outcome'
import { removeStrayGraphCache } from './graph-scope'

/** The parts of graphify the runner calls. Like the real one it reads GRAPHIFY_OUT once and keeps its cache there. */
const GRAPHIFY: Record<string, string> = {
  '__init__.py': 'import os\nOUT = os.environ.get("GRAPHIFY_OUT", "graphify-out")\n',
  'detect.py':
    'def detect(root):\n    return {"files": {"document": [str(p) for p in root.glob("*.md")]}}\n' +
    'detect_incremental = detect\ndef save_manifest(files):\n    pass\n',
  'build.py':
    'class Graph:\n    def number_of_nodes(self):\n        return 1\n    def number_of_edges(self):\n        return 0\n' +
    'def build_from_json(extraction):\n    return Graph()\nbuild_merge = build_from_json\n',
  'cluster.py': 'def cluster(graph):\n    return []\n',
  'export.py': 'def to_json(*a, **k):\n    pass\nto_html = to_obsidian = to_json\n',
  'llm.py':
    'from graphify import OUT\ndef extract_corpus_parallel(files, root, **k):\n    cache = root.resolve() / OUT / "cache"\n' +
    '    cache.mkdir(parents=True)\n    (cache / "stat-index.json").write_text(str([str(f) for f in files]))\n    return {}\n'
}

const python = ['python3', 'python'].find((name) => spawnSync(name, ['--version']).status === 0)

let folder: string
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'metis-graph-scope-'))
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

describe('a run of the graph tool that fails', () => {
  it.skipIf(!python)('says why on its last line, although it exits with 1', async () => {
    mkdirSync(join(folder, 'lib', 'graphify'), { recursive: true })
    for (const [name, text] of Object.entries(GRAPHIFY)) writeFileSync(join(folder, 'lib', 'graphify', name), text)
    mkdirSync(join(folder, 'notes'))
    const run = promisify(execFile)(
      python!,
      [
        resolve('resources/graphify_runner.py'),
        'build',
        '--input',
        join(folder, 'notes'),
        '--out',
        join(folder, 'out')
      ],
      { encoding: 'utf8', env: { ...process.env, PYTHONPATH: join(folder, 'lib') } }
    )
    await expect(run).rejects.toMatchObject({ code: 1 })
    expect(JSON.parse(await runnerLine(run))).toEqual({ ok: false, error: 'No notes found to graph yet.' })
  })
})

describe('the cache graphify keeps of the notes it read', () => {
  it.skipIf(!python)('is written beside the graph, not into the folder with the notes', () => {
    const [lib, notes, out] = ['lib', 'notes', 'out'].map((name) => join(folder, name)) as [string, string, string]
    mkdirSync(join(lib, 'graphify'), { recursive: true })
    for (const [name, text] of Object.entries(GRAPHIFY)) writeFileSync(join(lib, 'graphify', name), text)
    mkdirSync(notes)
    writeFileSync(join(notes, 'call.md'), '# Call')
    const runner = resolve('resources/graphify_runner.py')
    const run = spawnSync(python!, [runner, 'build', '--input', notes, '--out', out], {
      encoding: 'utf8',
      env: { ...process.env, PYTHONPATH: lib, GRAPHIFY_OUT: undefined }
    })
    expect(run.stdout + run.stderr).toContain('"ok": true')
    expect(existsSync(join(notes, 'graphify-out'))).toBe(false)
    expect(existsSync(join(out, 'graphify-out', 'cache', 'stat-index.json'))).toBe(true)
  })

  it('is removed at start where an earlier version left it, and never from a graphify folder of the person', async () => {
    const s = { ...DEFAULT_SETTINGS, meetingsFolder: folder }
    const left = join(wikiDir(s), 'graphify-out')
    const own = join(folder, 'graphify-out')
    for (const dir of [left, own]) {
      mkdirSync(join(dir, 'cache'), { recursive: true })
      writeFileSync(join(dir, 'cache', 'stat-index.json'), '{"call.md":1}')
    }
    writeFileSync(join(own, 'graph.json'), '{}')
    await removeStrayGraphCache(s)
    expect(existsSync(left)).toBe(false)
    expect(existsSync(join(own, 'cache', 'stat-index.json'))).toBe(true)
    rmSync(join(own, 'graph.json'))
    await removeStrayGraphCache(s)
    expect(existsSync(own)).toBe(false)
  })
})

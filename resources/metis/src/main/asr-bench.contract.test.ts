import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { judgeAccent } from '../../scripts/asr-bench/accent-ceilings'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const corpus = join(root, 'test-fixtures/asr-bench')

function readJson(file: string): { [key: string]: unknown } {
  return JSON.parse(readFileSync(file, 'utf8')) as { [key: string]: unknown }
}

function microWer(rows: { errors?: number; refWords?: number }[]): number {
  const errors = rows.reduce((sum, row) => sum + Number(row.errors || 0), 0)
  const words = rows.reduce((sum, row) => sum + Number(row.refWords || 0), 0)
  return words === 0 ? 1 : errors / words
}

describe('asr bench gate', () => {
  it('keeps the ceilings in one file and tells the lead to ratchet them down only', () => {
    const thresholds = readJson(join(corpus, 'thresholds.json'))
    expect(String(thresholds._comment)).toMatch(/ratchet/i)
    expect(thresholds.cleanEnglishWer).toBe(0.12)
    expect(thresholds.cleanFrenchWer).toBe(0.18)
  })

  it('commits at least 24 clips, each 5 to 30 seconds, under 8 MB', () => {
    const manifest = readJson(join(corpus, 'manifest.json')) as {
      clips: { id: string; file: string; reference: string; category: string; seconds: number; smoke: boolean }[]
    }
    expect(manifest.clips.length).toBeGreaterThanOrEqual(24)
    let bytes = 0
    for (const clip of manifest.clips) {
      expect(clip.seconds).toBeGreaterThanOrEqual(5)
      expect(clip.seconds).toBeLessThanOrEqual(30)
      expect(clip.reference.trim().length).toBeGreaterThan(0)
      const size = statSync(join(corpus, clip.file)).size
      expect(size).toBeGreaterThan(0)
      bytes += size
    }
    expect(bytes).toBeLessThan(8 * 1024 * 1024)
    const smoke = manifest.clips.filter((clip) => clip.smoke)
    expect(smoke.filter((clip) => clip.category === 'clean-en').length).toBeGreaterThan(0)
    expect(smoke.filter((clip) => clip.category === 'clean-fr').length).toBeGreaterThan(0)
    expect(smoke).toHaveLength(4)
  })

  it('stays inside the smoke ceilings and returns text for every committed clip', async () => {
    const out = mkdtempSync(join(tmpdir(), 'asr-bench-gate-'))
    const child = spawn(
      process.execPath,
      [join(root, 'scripts/asr-bench/run.mjs'), '--corpus', corpus, '--out', out, '--no-aa'],
      { cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] }
    )
    let stderr = ''
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk)
    })
    const code = await new Promise<number | null>((resolve) => child.on('close', resolve))
    try {
      expect(code, stderr).toBe(0)
      const report = readJson(join(out, 'asr-bench-report.json')) as {
        clips: { id: string; empty: boolean; errors: number; refWords: number; category: string }[]
      }
      expect(report.clips.every((clip) => clip.empty === false)).toBe(true)
      const manifest = readJson(join(corpus, 'manifest.json')) as {
        clips: { id: string; category: string; smoke: boolean }[]
      }
      const thresholds = readJson(join(corpus, 'thresholds.json'))
      const ids = (category: string) =>
        manifest.clips.filter((clip) => clip.smoke && clip.category === category).map((clip) => clip.id)
      const wer = (category: string) => microWer(report.clips.filter((clip) => ids(category).includes(clip.id)))
      expect(wer('clean-en')).toBeLessThanOrEqual(Number(thresholds.cleanEnglishWer))
      expect(wer('clean-fr')).toBeLessThanOrEqual(Number(thresholds.cleanFrenchWer))
      for (const id of ['fr-ca-fast', 'en-in-clean']) {
        const row = report.clips.find((clip) => clip.id === id)
        expect(row, id).toBeTruthy()
        const verdict = judgeAccent(id, Number(row?.errors), Number(row?.refWords))
        expect(verdict.verdict, verdict.reason).toBe('pass')
      }
      expect(readFileSync(join(out, 'asr-bench-report.md'), 'utf8')).toMatch(/A\/A was not run|A\/A spread/)
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  }, 600_000)
})

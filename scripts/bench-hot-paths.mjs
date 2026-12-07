#!/usr/bin/env node
/**
 * Reproducible micro-benchmark for Métis 4-core / 8 GB hot paths:
 * 1. OKF cross-meeting graph construction: O(K^2) unbounded vs O(12 * K) bounded fast path (500 meetings)
 * 2. Rust native `okf-organizer` end-to-end execution (generate + self-clean 60-entity Second Brain)
 */
import { performance } from 'node:perf_hooks'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function benchOkfCrossLinks(nMeetings) {
  const keys = Array.from({ length: nMeetings }, (_, i) => `meeting-${i}.md`)
  const titles = new Map(keys.map((k, i) => [k, `Meeting ${i}`]))

  // Legacy O(K^2) all-pairs set insert before slicing to 12
  const t0 = performance.now()
  const oldMap = new Map(keys.map((k) => [k, new Set()]))
  for (const a of keys) {
    for (const b of keys) {
      if (a !== b) oldMap.get(a).add(titles.get(b))
    }
  }
  const oldMs = performance.now() - t0

  // Optimized O(12 * K) early-exit cap matching output slice(0, 12)
  const t1 = performance.now()
  const newMap = new Map(keys.map((k) => [k, new Set()]))
  for (let i = 0; i < keys.length; i++) {
    const rel = newMap.get(keys[i])
    if (rel.size >= 12) continue
    for (let j = 0; j < keys.length; j++) {
      if (i === j) continue
      rel.add(titles.get(keys[j]))
      if (rel.size >= 12) break
    }
  }
  const newMs = performance.now() - t1

  // Verify exact top-12 equivalence across all meetings
  for (const k of keys) {
    const a = [...oldMap.get(k)].slice(0, 12).join('|')
    const b = [...newMap.get(k)].slice(0, 12).join('|')
    if (a !== b) throw new Error(`Equivalence mismatch for ${k}`)
  }

  return {
    meetings: nMeetings,
    beforeMs: Number(oldMs.toFixed(2)),
    afterMs: Number(newMs.toFixed(2)),
    speedupX: Number((oldMs / Math.max(0.01, newMs)).toFixed(1))
  }
}

function benchRustOkfBinary() {
  const bin = join(process.cwd(), 'native', 'okf-organizer', 'target', 'release', 'okf-organizer')
  if (!existsSync(bin)) return { skipped: true }
  const dir = mkdtempSync(join(tmpdir(), 'metis-okf-bench-'))
  try {
    const payload = {
      generatedAt: new Date().toISOString(),
      people: Array.from({ length: 20 }, (_, i) => ({
        name: `Person ${i}`,
        role: 'VP',
        organization: `Org ${i % 5}`,
        meetings: [`Meeting ${i}`]
      })),
      organizations: Array.from({ length: 5 }, (_, i) => ({
        name: `Org ${i}`,
        domain: 'technology',
        people: [`Person ${i}`],
        projects: [`Deal ${i}`]
      })),
      projects: Array.from({ length: 10 }, (_, i) => ({
        name: `Deal ${i}`,
        organization: `Org ${i % 5}`,
        stage: 'Proposal',
        value: '250000 EUR'
      })),
      decisions: Array.from({ length: 15 }, (_, i) => ({
        title: `Action item ${i}`,
        date: '2026-11-30',
        owner: `Person ${i}`,
        status: 'open',
        meeting: `Meeting ${i}`
      })),
      meetings: Array.from({ length: 20 }, (_, i) => ({
        title: `Meeting ${i}`,
        date: '2026-11-30',
        summary: `Summary for meeting ${i}`,
        people: [`Person ${i}`],
        organizations: [`Org ${i % 5}`],
        projects: [`Deal ${i % 10}`],
        topics: ['Architecture', 'Cloud'],
        relatedMeetings: [`Meeting ${(i + 1) % 20}`]
      }))
    }
    const input = join(dir, 'in.json')
    writeFileSync(input, JSON.stringify(payload), 'utf8')
    const t0 = performance.now()
    const out = execFileSync(bin, ['--out', join(dir, 'Second-Brain'), '--input', input], { encoding: 'utf8' })
    const wallMs = Number((performance.now() - t0).toFixed(2))
    return { wallMs, receipt: JSON.parse(out.trim()) }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

console.log(
  JSON.stringify(
    {
      okfCrossLinks500: benchOkfCrossLinks(500),
      rustOkf60Entities: benchRustOkfBinary()
    },
    null,
    2
  )
)

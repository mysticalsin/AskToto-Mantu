/**
 * packaged-model-claims.contract.test.ts — MQA-146.
 *
 * MQA-319 restores the compact default to the installer, without bundling the optional larger model.
 * Claims must distinguish those two cases. In particular, old tests must not simply skip every
 * document assertion when the builder starts including weights again.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'

const REPO = join(__dirname, '..', '..')
const read = (rel: string): string => readFileSync(join(REPO, rel), 'utf8').replace(/\r\n/g, '\n')

const builder = read('electron-builder.yml')

/** True when the builder copies the weights directory rather than only the licence file. */
const weightsArePackaged = /^\s*-\s*from:\s*resources\/local-llm\/models\s*$/m.test(builder)

describe('MQA-146/319 — local-model provenance follows the actual installer', () => {
  it('requires the compact weights and license in the builder rather than skipping disclosure checks', () => {
    expect(weightsArePackaged).toBe(true)
    expect(builder).toMatch(/resources\/local-llm\/LICENSE\.QWEN3\.5-APACHE-2\.0\.txt/)
  })

  it('the sidecar genuinely IS bundled, so that half of the claim stays true', () => {
    expect(builder).toMatch(/resources\/llama/)
  })
})

/**
 * MQA-243 — the same claim, every document that makes it.
 *
 * Discovered by grep, not by a test: the packaging claim above lived in three live documents and only
 * one of them was guarded. The list is enumerated rather than globbed over docs/ because most of what
 * is under there is a dated record — plans, design notes, past QA runs, the bug ledger itself — and
 * those are supposed to say what was true when they were written. These three describe the product as
 * it ships today, so they are the ones that must not lie about it.
 */
describe('MQA-243/319 — live documents distinguish the bundled default and optional download', () => {
  const LIVE_DOCS = [
    'docs/compliance/data-flow-onepager.md',
    'docs/compliance/legitimate-interest-assessment.md',
    'docs/asktoto-architecture.md',
    'docs/ENTERPRISE-DEPLOY-WINDOWS.md'
  ] as const

  it('the guarded list is non-empty — an empty sweep would pass silently forever', () => {
    // The failure mode this whole block exists to prevent is a check that quietly measures nothing.
    expect(LIVE_DOCS.length).toBeGreaterThanOrEqual(3)
  })

  for (const rel of LIVE_DOCS) {
    const doc = read(rel).replace(/\*\*/g, '').replace(/\s+/g, ' ')

    it(`${rel} states that the compact default is bundled and does not claim an automatic upgrade`, () => {
      expect(doc).toMatch(/Qwen3\.5 0\.8B default is bundled/i)
      expect(doc).not.toMatch(
        /chosen by host RAM|whichever the host.s RAM supports|selects the largest registered model|picks the largest registered model|4B that any machine with 8 GB/i
      )
    })

    it(`${rel} discloses optional 4B download, immutable pins, and offline default availability`, () => {
      expect(doc).toMatch(/optional Qwen3\.5 4B[\s\S]{0,180}(?:download|fetch)/i)
      expect(doc).toMatch(/explicit/i)
      expect(doc).toMatch(/immutable|commit-pinned/)
      expect(doc).toMatch(/SHA-256/)
      expect(doc).toMatch(/offline|air-gapped|no outbound internet/i)
    })
  }
})

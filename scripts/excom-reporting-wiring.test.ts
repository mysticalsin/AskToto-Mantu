import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { embedOperatorEnrollToken } from './embed-operator-enroll-token.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

const ROOT = join(__dirname, '..')

describe('ExCom / Operator Cloudflare dashboard reporting wiring', () => {
  for (const pipeline of ['pipelines/mac-installer.yml', 'pipelines/windows-installer.yml']) {
    it(`${pipeline} accepts operatorUrl and forwards ExCom Operator env vars to lean-release`, () => {
      const yml = readFileSync(join(ROOT, pipeline), 'utf8')
      expect(yml).toContain('name: operatorUrl')
      expect(yml).toContain('METIS_OPERATOR_URL')
      expect(yml).toContain('METIS_OPERATOR_ENROLL_URL')
      expect(yml).toContain('METIS_OPERATOR_ENROLL_TOKEN')
      expect(yml).toContain('scripts/lean-release.mjs')
    })
  }

  it('embedOperatorEnrollToken falls back to METIS_OPERATOR_URL when METIS_OPERATOR_ENROLL_URL is omitted', () => {
    const outDir = mkdtempSync(join(tmpdir(), 'metis-op-embed-'))
    try {
      const result = embedOperatorEnrollToken({
        outDir,
        log: () => undefined,
        env: {
          METIS_OPERATOR_ENROLL_TOKEN: 'METIS-ENR-1.kid01.secretvalue123456',
          METIS_OPERATOR_URL: 'https://excom-operator.example.workers.dev/'
        }
      })
      expect(result.wrote).toBe(true)
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  })
})

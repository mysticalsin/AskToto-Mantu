import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.dirname(fileURLToPath(import.meta.url))

describe('license-server review guards', () => {
  it('binds the simple compose port to localhost and does not trust a proxy', () => {
    const yml = readFileSync(path.join(root, 'docker-compose.yml'), 'utf8')
    assert.match(yml, /127\.0\.0\.1:8420:8420/)
    assert.doesNotMatch(yml, /['"]8420:8420['"]/)
    assert.doesNotMatch(yml, /TRUST_PROXY/)
  })

  it('warns when the admin-token placeholder is quoted', () => {
    const sh = readFileSync(path.join(root, 'deploy/run.sh'), 'utf8')
    assert.match(sh, /admin_token_value/)
    assert.match(sh, /change-me-to-a-long-random-secret/)
    assert.doesNotMatch(sh, /grep -q '\^LICENSE_ADMIN_TOKEN=change-me/)
  })
})

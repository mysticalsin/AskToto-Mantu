import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BaseSettingsSchema } from './ipc'

const read = (path: string): string => readFileSync(join(__dirname, '../..', path), 'utf8')
const doc = read('docs/POLICY-KEYS.md')

/** First column of every table row under a heading, up to the next heading of the same level. */
function documented(heading: string): string[] {
  const start = doc.indexOf(`\n## ${heading}\n`)
  const end = doc.indexOf('\n## ', start + 4)
  return [...doc.slice(start, end < 0 ? undefined : end).matchAll(/^\| `([A-Za-z0-9]+)` \|/gm)].map((m) => m[1])
}

/** Keys of the policy file that are not settings, each with the file that reads it. */
const RULES: Record<string, string> = {
  locked: 'src/main/fresh-lean-speech-defaults.ts',
  lockedKeys: 'src/main/fresh-lean-speech-defaults.ts',
  allowedProviders: 'src/main/fresh-lean-speech-defaults.ts',
  localSpeechPack: 'src/main/fresh-lean-speech-defaults.ts',
  egressAllowlist: 'src/main/net/egress-policy.ts',
  requireAuth: 'src/main/auth-enforcement.ts',
  allowNoSso: 'src/main/auth-enforcement.ts',
  allowDebugSwitches: 'src/main/launch-guard.ts',
  azure: 'src/main/auth-config.ts',
  disableAutoUpdate: 'src/main/updater.ts',
  updateFeedUrl: 'src/main/updater.ts',
  escrowPubKey: 'src/main/transcripts.ts',
  operatorReporting: 'src/main/operator-reporting-policy.ts',
  customMcp: 'src/main/features/custom-mcp/policy.ts'
}

describe('docs/POLICY-KEYS.md', () => {
  it('lists every setting a policy can give a default to, once, and nothing else', () => {
    expect(documented('Settings').sort()).toEqual(Object.keys(BaseSettingsSchema.shape).sort())
  })

  it('lists every policy rule, and each one is still read where expected', () => {
    expect(documented('Policy rules').sort()).toEqual(Object.keys(RULES).sort())
    for (const [key, file] of Object.entries(RULES)) expect(read(file), key).toContain(key)
  })
})

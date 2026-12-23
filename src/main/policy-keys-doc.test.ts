import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const admin = vi.hoisted(() => ({ raw: null as string | null }))
vi.mock('./win-security', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./win-security')>()),
  readTrustedAdminManaged: () => admin.raw
}))
vi.mock('electron')

import { BaseSettingsSchema } from '@shared/ipc'
import { azureFromManagedContent } from './auth-config'
import { adminFlag } from './auth-enforcement'
import { readCustomMcpPolicy } from './features/custom-mcp/policy'
import { ManagedPolicyAuthority } from './fresh-lean-speech-defaults'
import { parseEgressAllowlist } from './net/egress-policy'
import { operatorReportingPolicyFromAdminContent } from './operator-reporting-policy'
import { escrowFromManagedContent } from './transcripts'
import { configDisablesAutoUpdate, configUpdateFeedUrl } from './updater'

const doc = readFileSync(join(__dirname, '../../docs/POLICY-KEYS.md'), 'utf8').replace(/\r\n/g, '\n')

/** First column of every table row under a heading, up to the next heading of the same level. */
function documented(heading: string): string[] {
  const start = doc.indexOf(`\n## ${heading}\n`)
  const end = doc.indexOf('\n## ', start + 4)
  return [...doc.slice(start, end < 0 ? undefined : end).matchAll(/^\| `([A-Za-z0-9]+)` \|/gm)].map((m) => m[1])
}

const policy = (value: object): string => JSON.stringify(value)
const flag = (key: 'requireAuth' | 'allowNoSso' | 'allowDebugSwitches'): boolean => {
  admin.raw = policy({ [key]: true })
  return adminFlag(key)
}

/** Every key of the policy file that is not a setting, each shown to be read by the code that enforces it. */
const RULES: Record<string, () => unknown> = {
  locked: () => new ManagedPolicyAuthority().parseLocked(policy({ locked: ['mode'] }), 'admin').length,
  lockedKeys: () => new ManagedPolicyAuthority().parseLocked(policy({ lockedKeys: ['mode'] }), 'admin').length,
  allowedProviders: () => new ManagedPolicyAuthority().parseAllowed(policy({ allowedProviders: [] }), 'admin'),
  localSpeechPack: () =>
    new ManagedPolicyAuthority().parseLocalSpeechPack(policy({ localSpeechPack: 'blocked' }), 'admin'),
  egressAllowlist: () => parseEgressAllowlist(policy({ egressAllowlist: [] })),
  requireAuth: () => flag('requireAuth'),
  allowNoSso: () => flag('allowNoSso'),
  allowDebugSwitches: () => flag('allowDebugSwitches'),
  azure: () =>
    azureFromManagedContent(policy({ azure: { clientId: 'a', tenantId: 'b', allowedDomain: 'c' } })).clientId,
  disableAutoUpdate: () => configDisablesAutoUpdate(policy({ disableAutoUpdate: true })),
  updateFeedUrl: () => configUpdateFeedUrl(policy({ updateFeedUrl: 'https://updates.example.com' })),
  escrowPubKey: () => escrowFromManagedContent(policy({ escrowPubKey: 'key' })),
  operatorReporting: () => !operatorReportingPolicyFromAdminContent(policy({ operatorReporting: false })).allowed,
  customMcp: () => readCustomMcpPolicy(policy({ customMcp: { killSwitch: true } }), null).killSwitch
}

describe('docs/POLICY-KEYS.md', () => {
  it('lists every setting a policy can give a default to, once, and nothing else', () => {
    expect(documented('Settings').sort()).toEqual(Object.keys(BaseSettingsSchema.shape).sort())
  })

  it('lists every policy rule, and the code reads each one', () => {
    expect(documented('Policy rules').sort()).toEqual(Object.keys(RULES).sort())
    for (const [key, read] of Object.entries(RULES)) expect(read(), key).toBeTruthy()
  })
})

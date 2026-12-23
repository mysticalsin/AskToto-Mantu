/**
 * The settings that are a person's own, kept apart per memory partition so that a change of account on the same
 * computer shows nothing of the former one. The partition that owns the existing data (see memory-partition) keeps
 * using the top-level keys; every other one has its own entry under `accountProfiles`. Nothing is moved or deleted.
 */
import type { Settings } from '@shared/ipc'
import { memoryAccess } from './memory-partition/memory-access'

const PERSONAL_KEYS: readonly (keyof Settings)[] = [
  'profile',
  'contextDocs',
  'modePrompts',
  'customModes',
  'systemPrompt',
  'asrCorrections',
  'teamTranscriptFolders',
  'usageStats',
  'timeSaved'
]

type Raw = Record<string, unknown>

/** 'legacy', another partition's id, or null while no partition is open (nobody's own settings apply then). */
export function accountScope(): string | null {
  const access = memoryAccess()
  if (access.status !== 'ok') return null
  return access.legacy ? 'legacy' : access.partitionId
}

const profilesOf = (raw: Raw): Record<string, Raw> => (raw.accountProfiles ?? {}) as Record<string, Raw>

const without = (raw: Raw, keys: readonly string[]): Raw =>
  Object.fromEntries(Object.entries(raw).filter(([key]) => !keys.includes(key)))

/**
 * The scope personal settings are read and saved under: a signed-out person has a place of their own, so what they
 * type is kept. Null while a signed-in account is not open yet.
 */
export function profileScope(): string | null {
  return accountScope() ?? (memoryAccess().status === 'signed-out' ? 'signed-out' : null)
}

/** The user layer as `scope` may see it. */
export function settingsForAccount(stored: Raw, scope: string | null): Raw {
  if (scope === 'legacy') return without(stored, ['accountProfiles'])
  const shared = without(stored, ['accountProfiles', ...PERSONAL_KEYS])
  return scope === null ? shared : { ...shared, ...profilesOf(stored)[scope] }
}

/** The patch to merge into the stored file when `scope` saves `patch`. A personal value with no owner is dropped. */
export function writeForAccount(stored: Raw, patch: Raw, scope: string | null): Raw {
  if (scope === 'legacy') return patch
  const shared = without(patch, PERSONAL_KEYS)
  const own = without(patch, Object.keys(shared))
  if (scope === null || Object.keys(own).length === 0) return shared
  const profiles = profilesOf(stored)
  return { ...shared, accountProfiles: { ...profiles, [scope]: { ...profiles[scope], ...own } } }
}

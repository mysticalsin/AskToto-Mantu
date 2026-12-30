/** The settings rows of the data-store inventory: the live file is kept, damaged copies and old profiles are erased. */
/** The start of every copy a settings recovery sets aside. */
export const DAMAGED_SETTINGS_PREFIX = 'settings.json.damaged-'
/** The start of every folder a profile recovery puts a locked profile into. */
export const RECOVERY_FOLDER_PREFIX = '.metis-recovery-'

// Typed where the inventory spreads them: importing its type here would make an import cycle.
export const SETTINGS_STORES = [
  {
    id: 'settings',
    label: 'Settings',
    dataClass: 'receipt',
    location: 'user-data',
    encryptedAtRest: 'always',
    scope: 'device',
    erase: 'retain',
    exportable: false,
    recreatedBy: [],
    reason: 'reset-is-profile-recovery',
    names: ['settings.json'],
    owner: 'store.ts'
  },
  {
    // A copy of a hand-edited or legacy file can be plain text, with the profile and resume in it.
    id: 'settings-damaged',
    label: 'Damaged settings copies',
    dataClass: 'memory',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    erase: 'delete',
    exportable: false,
    phase: 4,
    recreatedBy: ['settings recovery']
  },
  {
    // What "Create new local profile" replaced. Its files are sealed, but on a Mac their key can lie beside them.
    id: 'locked-profiles',
    label: 'Locked profiles set aside',
    dataClass: 'memory',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    erase: 'delete',
    exportable: false,
    phase: 4,
    recreatedBy: ['profile recovery']
  }
] as const

export type SettingsStoreId = (typeof SETTINGS_STORES)[number]['id']

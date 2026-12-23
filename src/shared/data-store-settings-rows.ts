/** The settings rows of the data-store inventory: the live file is kept, its damaged copies are erased. */
/** The start of every copy a settings recovery sets aside. */
export const DAMAGED_SETTINGS_PREFIX = 'settings.json.damaged-'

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
  }
] as const

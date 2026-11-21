import { z } from 'zod'

/** Phase-1 stub. The real catalog replaces this after the red run. */
export const LOCAL_PIM_STATES = [
  'off',
  'ready',
  'empty',
  'permission-denied',
  'app-missing',
  'app-not-running',
  'timeout',
  'unsupported',
  'new-outlook',
  'error'
] as const

export const LOCAL_PIM_ACCESS = ['unknown', 'full', 'denied', 'not-determined', 'write-only', 'unsupported'] as const

export const LOCAL_PIM_IPC = Object.freeze({
  read: 'local-pim:read',
  requestAccess: 'local-pim:request-access'
})

export const LOCAL_PIM_FIELDS = { agenda: [] as string[], tasks: [] as string[], notRead: [] as string[] }

export const LOCAL_PIM_COPY = {
  off: 'WRONG',
  ready: 'WRONG',
  empty: 'WRONG',
  'permission-denied': 'WRONG',
  'app-missing': 'WRONG',
  'app-not-running': 'WRONG',
  timeout: 'WRONG',
  unsupported: 'WRONG',
  'new-outlook': 'WRONG',
  error: 'WRONG'
}

export const LOCAL_PIM_SECTION_COPY = {
  agendaEmpty: 'WRONG',
  tasksEmpty: 'WRONG',
  agendaTitle: 'WRONG',
  tasksTitle: 'WRONG',
  allow: 'WRONG'
}

export const LOCAL_PIM_SETTINGS_COPY = { label: 'WRONG', desc: 'WRONG' }

export const LocalPimSnapshotSchema = z.any()

export function localPimMessage(): string {
  return 'WRONG'
}

export function localPimSnapshot(state: (typeof LOCAL_PIM_STATES)[number]) {
  return {
    state,
    agenda: [],
    tasks: [],
    agendaAccess: 'unknown' as const,
    taskAccess: 'unknown' as const,
    message: 'WRONG'
  }
}

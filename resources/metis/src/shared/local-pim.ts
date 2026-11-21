import { z } from 'zod'

/**
 * Local agenda and to-dos (phase 1). Read-only, on this computer, off until the person turns it on.
 * The message catalog is static: it never includes an event or task title.
 */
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
export type LocalPimState = (typeof LOCAL_PIM_STATES)[number]

export const LOCAL_PIM_ACCESS = ['unknown', 'full', 'denied', 'not-determined', 'write-only', 'unsupported'] as const
export type LocalPimAccess = (typeof LOCAL_PIM_ACCESS)[number]

export const LOCAL_PIM_SOURCE = ['exchange', 'local', 'caldav', 'other'] as const
export type LocalPimSourceKind = (typeof LOCAL_PIM_SOURCE)[number]

export const LOCAL_PIM_VIA = ['eventkit', 'outlook-mac', 'outlook-win'] as const
export type LocalPimVia = (typeof LOCAL_PIM_VIA)[number]

export const LOCAL_PIM_IPC = Object.freeze({
  read: 'local-pim:read',
  requestAccess: 'local-pim:request-access'
})

/** Fields a read is allowed to keep. Anything else is dropped by the parser. */
export const LOCAL_PIM_FIELDS = Object.freeze({
  agenda: ['title', 'start', 'end', 'allDay', 'calendar', 'sourceKind', 'location'],
  tasks: ['title', 'due', 'list', 'sourceKind'],
  notRead: ['notes', 'body', 'attendees', 'email', 'steps', 'token', 'organizer', 'attachments']
})

export const LOCAL_PIM_COPY: Record<LocalPimState, string> = {
  off: 'Local agenda and to-dos are off. Nothing is read until you turn them on in Settings, under Privacy.',
  ready: 'On this computer only. Not sent anywhere, and not signed in to Microsoft.',
  empty: 'Nothing on the agenda, and no open to-dos, for the accounts this computer can see.',
  'permission-denied':
    'Access was refused. On a Mac, allow Calendar, Reminders, or Automation for Métis in System Settings, under Privacy and Security. On Windows, answer the Outlook prompt yourself. Métis will not grant access for you.',
  'app-missing':
    'Outlook is not available. The new Outlook has no local calendar or task interface, and Microsoft To Do has none either. Add the account to the system Calendar, or use classic Outlook on Windows.',
  'app-not-running':
    'Classic Outlook is installed but not open. Open it, then try again. Métis will not launch it.',
  timeout: 'Reading the local agenda took too long and was stopped. Nothing was saved.',
  unsupported: 'This system has no supported local agenda or to-do interface.',
  'new-outlook':
    'The new Outlook has no local calendar or task interface. Métis will not sign in to Microsoft to reach it.',
  error: 'The local agenda could not be read. Nothing was saved.'
}

export const LOCAL_PIM_SECTION_COPY = Object.freeze({
  agendaTitle: 'Agenda',
  tasksTitle: 'To-dos',
  agendaEmpty: 'No events in this window.',
  tasksEmpty: 'No open to-dos.',
  allow: 'Allow access'
})

export const LOCAL_PIM_SETTINGS_COPY = Object.freeze({
  label: 'Local agenda and to-dos',
  desc: 'Off until you turn it on. Reads the agenda and open to-dos from the system Calendar, Reminders, or classic Outlook on this computer. It does not sign in to Microsoft, and it does not send the titles anywhere.'
})

export const LocalPimAgendaSchema = z
  .object({
    title: z.string().max(180),
    start: z.string().max(40),
    end: z.string().max(40),
    allDay: z.boolean(),
    calendar: z.string().max(80),
    sourceKind: z.enum(LOCAL_PIM_SOURCE),
    location: z.string().max(80),
    via: z.enum(LOCAL_PIM_VIA)
  })
  .strict()
export type LocalPimAgendaItem = z.infer<typeof LocalPimAgendaSchema>

export const LocalPimTaskSchema = z
  .object({
    title: z.string().max(180),
    due: z.string().max(40),
    list: z.string().max(80),
    sourceKind: z.enum(LOCAL_PIM_SOURCE),
    via: z.enum(LOCAL_PIM_VIA)
  })
  .strict()
export type LocalPimTaskItem = z.infer<typeof LocalPimTaskSchema>

export const LocalPimSnapshotSchema = z
  .object({
    state: z.enum(LOCAL_PIM_STATES),
    agenda: z.array(LocalPimAgendaSchema).max(24),
    tasks: z.array(LocalPimTaskSchema).max(40),
    agendaAccess: z.enum(LOCAL_PIM_ACCESS),
    taskAccess: z.enum(LOCAL_PIM_ACCESS),
    message: z.string().max(400)
  })
export type LocalPimSnapshot = z.infer<typeof LocalPimSnapshotSchema>

export const LocalPimAccessSchema = z
  .object({
    agenda: z.enum(['full', 'denied', 'not-determined', 'write-only', 'unsupported']),
    tasks: z.enum(['full', 'denied', 'not-determined', 'write-only', 'unsupported'])
  })
  .strict()
export type LocalPimAccessResult = z.infer<typeof LocalPimAccessSchema>

export function localPimMessage(state: LocalPimState): string {
  return LOCAL_PIM_COPY[state]
}

export function localPimSnapshot(state: LocalPimState): LocalPimSnapshot {
  return {
    state,
    agenda: [],
    tasks: [],
    agendaAccess: 'unknown',
    taskAccess: 'unknown',
    message: LOCAL_PIM_COPY[state]
  }
}

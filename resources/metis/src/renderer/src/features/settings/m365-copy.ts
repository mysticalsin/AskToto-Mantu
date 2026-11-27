import type { M365StatusName, M365StatusViewDto, M365ViewError } from '@shared/m365'

/**
 * Plain-language copy for the Microsoft 365 connect card (CAP-30). Closed vocabulary only: nothing from Entra,
 * Graph or the network is ever shown. SharePoint is deliberately absent (owner decision (c)).
 */

export type M365Source = 'mail' | 'calendar' | 'files'
export type M365Action = 'connect' | 'disconnect' | 'copy_admin_link'

export const SOURCE_TOGGLES: ReadonlyArray<{ source: M365Source; label: string; scope: string; hint: string }> = [
  { source: 'mail', label: 'Email', scope: 'Mail.Read', hint: 'Read-only access to your own mailbox.' },
  { source: 'calendar', label: 'Calendar', scope: 'Calendars.Read', hint: 'Read-only access to your own calendar.' },
  {
    source: 'files',
    label: 'OneDrive files',
    scope: 'Files.Read',
    hint: 'Read-only access to files in your own OneDrive.'
  }
]

/** Shown before the first connect, next to the scope list. */
export const CONSENT_CARD = {
  title: 'Before you connect Microsoft 365',
  lines: [
    'Métis asks Microsoft for read-only access to your own data, and only for the sources you switch on below.',
    'In this version Ask does not search Microsoft 365. Connecting only signs you in to Microsoft, and nothing from Microsoft 365 is sent to an AI provider.',
    'Métis also asks for sign-in and offline access (openid, profile, offline_access) so you are not asked to sign in again every hour. Disconnecting removes what Métis saved.',
    'Métis never sends, edits or deletes anything in Microsoft 365, and never asks for access to other people’s mailboxes or to shared SharePoint sites.',
    'You can disconnect at any time. Your organisation can also block this.'
  ]
} as const

/** The exact scope names that will be requested for the current toggles (the sign-in and offline-access scopes are always included). */
export function consentScopes(sel: Record<M365Source, boolean>): string[] {
  return [
    'openid',
    'profile',
    'offline_access',
    'User.Read',
    ...SOURCE_TOGGLES.filter((t) => sel[t.source]).map((t) => t.scope)
  ]
}

export function selectedSources(sel: Record<M365Source, boolean>): Record<M365Source, boolean> {
  return { mail: sel.mail === true, calendar: sel.calendar === true, files: sel.files === true }
}

const ERROR_TEXT: Record<M365ViewError, string> = {
  needs_admin_consent: 'Your organisation’s administrator has to approve this first.',
  user_declined: 'You declined the request, so nothing was connected.',
  mfa_required: 'Microsoft asked for extra verification that was not completed. Try again.',
  blocked_by_conditional_access: 'Your organisation’s sign-in rules block this device or location.',
  app_not_in_tenant: 'Métis is not set up in your organisation’s Microsoft tenant yet. Ask your administrator.',
  expired: 'Your Microsoft session ended. Connect again to continue.',
  transient: 'Microsoft could not be reached. Check your connection and try again.',
  scope_refused: 'That request was refused because it is outside what Métis is allowed to ask for.',
  busy: 'Another connection attempt is already running.',
  timeout: 'The browser step took too long. Try again.',
  cancelled: 'The connection was cancelled.',
  account_mismatch: 'The Microsoft account must be the one you are signed in to Métis with.',
  disconnect_failed: 'Métis could not remove the saved Microsoft sign-in, so you are still connected. Try again.'
}

interface StatusCopy {
  title: string
  body: string
  actions: M365Action[]
}

const BASE: Record<M365StatusName, StatusCopy> = {
  not_configured: {
    title: 'Not set up',
    body: 'Add your organisation’s IDs in Settings → Meetings. Nothing is connected until those are saved.',
    actions: []
  },
  not_connected: {
    title: 'Not connected',
    body: 'Connect Microsoft 365 to sign in with your work account. Ask does not use it in this version.',
    actions: ['connect']
  },
  needs_admin_consent: {
    title: 'Needs administrator approval',
    body: 'Your administrator must approve Métis for these read-only permissions. Copy the link below and send it to them, then connect again.',
    actions: ['copy_admin_link', 'connect']
  },
  blocked_by_policy: {
    title: 'Not turned on by your organisation',
    body: 'Microsoft 365 stays off until your organisation’s administrator turns it on for Métis.',
    actions: []
  },
  expired: {
    title: 'Connection expired',
    body: 'Your Microsoft session ended. Connect again to keep using it.',
    actions: ['connect']
  },
  connected: {
    title: 'Connected',
    body: 'Connected with the read-only access you chose. Ask does not use Microsoft 365 in this version, so nothing is read yet.',
    actions: ['disconnect']
  }
}

export function statusCopy(
  view: Pick<M365StatusViewDto, 'status' | 'error'> & { grantedScopes?: string[] }
): StatusCopy {
  const base = BASE[view.status] ?? BASE.not_connected
  const extra = view.error && Object.hasOwn(ERROR_TEXT, view.error) ? ERROR_TEXT[view.error] : null
  // An error only adds a reason; it never replaces the state's own explanation or its actions.
  return {
    title: base.title,
    body: extra && view.status !== 'needs_admin_consent' ? `${base.body} ${extra}` : base.body,
    actions: [...base.actions]
  }
}

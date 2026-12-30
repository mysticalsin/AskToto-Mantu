/**
 * Settings › Privacy "Your data" (G83): one row per kind of data Métis keeps, saying what it reads, where it is stored,
 * whether it leaves this Mac, how long it is kept and how to remove it. Copy only: nothing here reads a file, and the
 * renderer shows no path. `userDataEntries`, `routerCapabilities` and `speechEngines` exist for the inventory test,
 * which fails when main writes a userData entry, or ships a capability or engine, that no row discloses.
 * Every row cites the modules its claims come from; a field the evidence does not support says "Not yet stated".
 */
import { z } from 'zod'
import { ROUTER_CAPABILITIES } from '../shared/capability-router'
import { SpeechEngineIdSchema } from '../shared/contracts/capability'
import { PrivacyClassSchema } from '../shared/contracts/privacy-class'
import { COACH_CONSENT_RETENTION_DAYS } from '../shared/live-coach/consent'
import { OPERATOR_REPORTING_DETAIL, OPERATOR_REPORTING_DISCLOSURE } from '../shared/operator'

export const LEAVES_DEVICE = ['never', 'on-your-action', 'when-you-turn-it-on', 'synced-by-your-cloud-folder'] as const
export type LeavesDevice = (typeof LEAVES_DEVICE)[number]

export const DISCLOSURE_KINDS = ['personal', 'secret', 'app-component'] as const
export type DisclosureKind = (typeof DISCLOSURE_KINDS)[number]

/** Badge words for the collapsed row; always shown as text, never as colour alone. */
export const LEAVES_DEVICE_LABEL: Readonly<Record<LeavesDevice, string>> = Object.freeze({
  never: 'On this Mac only',
  'on-your-action': 'When you ask',
  'when-you-turn-it-on': 'When you turn it on',
  'synced-by-your-cloud-folder': 'Synced by your cloud folder'
})

export const DISCLOSURE_KIND_LABEL: Readonly<Record<DisclosureKind, string>> = Object.freeze({
  personal: 'Your content',
  secret: 'Sign-in and keys',
  'app-component': 'App components'
})

export const DataDisclosureSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/),
    kind: z.enum(DISCLOSURE_KINDS),
    title: z.string().min(1).max(40),
    reads: z.string().min(1).max(160),
    storedAt: z.string().min(1).max(120),
    privacyClass: PrivacyClassSchema,
    leavesDevice: z.enum(LEAVES_DEVICE),
    leavesDeviceDetail: z.string().max(320),
    retention: z.string().min(1).max(160),
    howToDelete: z.string().min(1).max(160),
    userDataEntries: z.array(z.string().min(1)).default([]),
    meetingsFolder: z.boolean().default(false),
    routerCapabilities: z.array(z.enum(ROUTER_CAPABILITIES)).default([]),
    speechEngines: z.array(SpeechEngineIdSchema).default([]),
    // Module specifiers from the repository root, without extension, e.g. 'src/main/speaker-id'.
    evidence: z.array(z.string().regex(/^src\/[A-Za-z0-9/_.-]+$/)).min(1)
  })
  .strict()
  .superRefine((row, ctx) => {
    if ((row.leavesDevice === 'never') !== (row.leavesDeviceDetail === '')) {
      ctx.addIssue({ code: 'custom', message: 'leavesDeviceDetail is empty exactly when leavesDevice is never' })
    }
    if (row.kind === 'secret' && row.privacyClass !== 'P4') {
      ctx.addIssue({ code: 'custom', message: 'secret rows are P4' })
    }
    if (row.meetingsFolder && row.leavesDevice !== 'synced-by-your-cloud-folder') {
      ctx.addIssue({ code: 'custom', message: 'the meetings folder row is synced by the owner cloud folder' })
    }
  })

export type DataDisclosure = z.infer<typeof DataDisclosureSchema>

/** Mirrors LIVE_MEETING_JOURNAL_RETENTION (main/features/meetings/journal-recovery); a test pins the two together. */
export const LIVE_MEETING_JOURNAL_RETENTION_COPY = 'Unsaved live-meeting journals: up to 14 days, at most 10.'

const NOT_YET_STATED = 'Not yet stated.'
const ON_THIS_MAC = 'Métis app data on this Mac.'

const ROWS: readonly z.input<typeof DataDisclosureSchema>[] = [
  {
    id: 'meeting-transcripts',
    kind: 'personal',
    title: 'Meeting transcripts',
    reads: 'What is said in meetings you record, as text, with the title and notes you add.',
    storedAt: 'Your Métis Meetings folder (in OneDrive when Métis finds it, otherwise Documents).',
    privacyClass: 'P2',
    leavesDevice: 'synced-by-your-cloud-folder',
    leavesDeviceDetail:
      'Métis writes the files to your meetings folder. If that folder is in OneDrive, your OneDrive app syncs it; Métis does not upload it.',
    retention: `Saved meetings follow the retention window in Settings › Meetings. ${LIVE_MEETING_JOURNAL_RETENTION_COPY}`,
    howToDelete:
      'Shorten the retention window in Settings › Meetings (it asks first), delete the files, or Erase in Settings › Meetings › Your data.',
    meetingsFolder: true,
    userDataEntries: ['transcript-receipts', 'export-receipts.jsonl', 'import-jobs', 'meeting-journal'],
    evidence: [
      'src/main/infra/storage/paths',
      'src/main/features/meetings/journal-recovery',
      'src/main/features/meetings/main-save-receipts',
      'src/main/import-job-store',
      'src/shared/contracts/settings-os-state'
    ]
  },
  {
    id: 'unsaved-meetings',
    kind: 'personal',
    title: 'Meetings waiting to be saved',
    reads: 'A meeting your meetings folder refused to save: its transcript, title and notes.',
    storedAt:
      'Métis app data on this computer, kept apart for each account. Encrypted when transcript encryption is on.',
    privacyClass: 'P2',
    leavesDevice: 'never',
    leavesDeviceDetail: '',
    retention:
      'Moved to your meetings folder at a later launch, once the folder accepts it. None under a summary-only policy.',
    howToDelete: 'Erase in Settings › Meetings › Your data deletes the copies of the open account.',
    userDataEntries: ['unsaved-meetings'],
    evidence: ['src/main/features/meetings/unsaved-meeting-keep', 'src/main/features/meetings/kept-meeting-path']
  },
  {
    id: 'speech-audio',
    kind: 'personal',
    title: 'Meeting audio',
    reads: 'Your microphone and system audio while you record, turned into text.',
    storedAt:
      'Text: saved with the meeting. Audio: a short-lived encrypted copy on this device (Settings › Privacy › Meeting audio).',
    privacyClass: 'P2',
    leavesDevice: 'on-your-action',
    leavesDeviceDetail: [
      'The speech model runs on this device. A cloud engine (Deepgram, Cloudflare, or the Operator',
      'speech relay to a nova-3 engine) gets audio only after you accept its prompt. Apple speech uses',
      "the OS. When cloud speech isn't available and the on-device backup is ready, the meeting",
      'continues on this computer.'
    ].join(' '),
    retention:
      'Temporary copy: deleted once the transcript is improved, within 24 hours or at the next launch after a crash. A cloud engine keeps audio under its own terms.',
    howToDelete:
      'Choose on-device speech in Settings › Audio to keep audio here. Turn off Privacy › Meeting audio, or Erase in Settings › Meetings › Your data.',
    userDataEntries: ['meeting-audio'],
    speechEngines: [...SpeechEngineIdSchema.options],
    evidence: [
      'src/main/features/meetings/meeting-audio-spool',
      'src/renderer/src/lib/cloud-speech-consent',
      'src/shared/contracts/stt-provider',
      'src/shared/contracts/capability/index',
      'src/main/cloud-stt/broker-client',
      'src/main/fresh-lean-speech-defaults'
    ]
  },
  {
    id: 'ai-answers',
    kind: 'personal',
    title: 'Questions and AI answers',
    reads: 'The question you ask and the meeting or screen context it needs.',
    storedAt: 'With the meeting it belongs to, when you save that meeting.',
    privacyClass: 'P2',
    leavesDevice: 'on-your-action',
    leavesDeviceDetail:
      'When you ask, the question and its context go to the AI model you set up in Settings › AI. A local model keeps them on this Mac. Screen questions are blocked while Private View is on.',
    retention: 'At a cloud model: kept by that provider under its own terms.',
    howToDelete: 'Delete the meeting. Remove a provider with Settings › AI › Disconnect.',
    routerCapabilities: [...ROUTER_CAPABILITIES],
    evidence: ['src/shared/capability-router', 'src/main/credential-clearers', 'src/shared/contracts/privacy-class']
  },
  {
    id: 'screen-captures',
    kind: 'personal',
    title: 'Screen captures',
    reads: 'Your screen, only when you ask: the Capture button, its shortcut, or Enter with an empty box.',
    storedAt: ON_THIS_MAC,
    privacyClass: 'P2',
    leavesDevice: 'on-your-action',
    leavesDeviceDetail:
      'A screen question sends the capture to the AI model you chose. Nothing is captured while Private View is on.',
    retention: NOT_YET_STATED,
    howToDelete:
      'Turn off "Let Métis see your screen on request" in Settings › Privacy. Erase in Settings › Meetings › Your data deletes saved snapshots.',
    userDataEntries: ['context-snapshots'],
    evidence: ['src/main/features/context-grants/compose']
  },
  {
    id: 'voiceprints',
    kind: 'personal',
    title: 'Speaker voices',
    reads: 'Voice samples of speakers you name, kept as voice signatures to recognise them later.',
    storedAt: 'Métis app data on this Mac, sealed, in a separate file for each account.',
    privacyClass: 'P2',
    leavesDevice: 'never',
    leavesDeviceDetail: '',
    retention: NOT_YET_STATED,
    howToDelete: 'Erase in Settings › Meetings › Your data deletes the voice signatures of the open account.',
    userDataEntries: ['voiceprints.bin', 'voiceprints.json'],
    evidence: ['src/main/speaker-id']
  },
  {
    id: 'meeting-graph',
    kind: 'personal',
    title: 'Meeting graph',
    reads: 'People, topics and links Métis draws from your saved meetings.',
    storedAt: ON_THIS_MAC,
    privacyClass: 'P2',
    leavesDevice: 'never',
    leavesDeviceDetail: '',
    retention: NOT_YET_STATED,
    howToDelete: 'Erase in Settings › Meetings › Your data deletes the graph files with the rest of your data.',
    userDataEntries: ['graph'],
    evidence: ['src/main/graphify']
  },
  {
    id: 'user-memory',
    kind: 'personal',
    title: 'Memory and dictation',
    reads:
      'Facts you ask Métis to remember, your dictation history, personal dictionary, interrupted clip recovery, and local voice insights.',
    storedAt: 'Métis app data on this Mac, sealed separately for each signed-in owner.',
    privacyClass: 'P2',
    leavesDevice: 'never',
    leavesDeviceDetail: '',
    retention: 'Remembered items stay until you delete them. Dictation history: not yet stated.',
    howToDelete:
      'Delete items in Settings › Privacy. Erase in Settings › Meetings › Your data clears dictation history, clips, insights, and dictionary.',
    userDataEntries: ['user-memory', 'dictation-memory', 'dictation-recovery', 'dictation-insights'],
    evidence: [
      'src/main/lifecycle/user-memory-wiring',
      'src/main/features/dictation/dictation-memory',
      'src/main/lifecycle/dictation-assist-wiring'
    ]
  },
  {
    id: 'assistants',
    kind: 'personal',
    title: 'Assistants',
    reads: 'Assistants you create and their instructions.',
    storedAt: 'Métis app data on this Mac, one file for each signed-in owner.',
    privacyClass: 'P2',
    leavesDevice: 'never',
    leavesDeviceDetail: '',
    retention: 'Archived assistants are kept. Removal: not yet stated.',
    howToDelete:
      'Archive the assistant to stop using it. Erase in Settings › Meetings › Your data removes the assistants file.',
    userDataEntries: ['assistants'],
    evidence: ['src/main/lifecycle/assistants-wiring']
  },
  {
    id: 'live-coach-consent',
    kind: 'personal',
    title: 'Live coach consent',
    reads: 'Whether you accepted or refused the live coach for each meeting.',
    storedAt: 'Métis app data on this Mac, sealed, one file for each signed-in owner.',
    privacyClass: 'P2',
    leavesDevice: 'never',
    leavesDeviceDetail: '',
    retention: `Each answer is kept for ${COACH_CONSENT_RETENTION_DAYS} days, then removed.`,
    howToDelete: 'Erase in Settings › Meetings › Your data removes it together with the rest of your data.',
    userDataEntries: ['live-coach'],
    evidence: ['src/main/features/live-coach/consent-store']
  },
  {
    id: 'live-coach-brief',
    kind: 'personal',
    title: 'Live coach pre-call brief',
    reads: 'The last brief built for your next meetings: facts from your own meeting notes, each with its source.',
    storedAt: 'Métis app data on this Mac, sealed, one file for each signed-in owner.',
    privacyClass: 'P2',
    leavesDevice: 'never',
    leavesDeviceDetail: '',
    retention: 'A brief is shown again for one minute at most; older ones are rebuilt. Removal: not yet stated.',
    howToDelete: 'Erase in Settings › Meetings › Your data removes it together with the rest of your data.',
    userDataEntries: ['live-coach-brief'],
    evidence: ['src/main/features/live-coach/brief-cache-store']
  },
  {
    id: 'general-answer-cache',
    kind: 'personal',
    title: 'Remembered answers',
    reads:
      'Questions you ask and their answers, including answers built on your meetings, reused locally without calling the AI model again.',
    storedAt: 'Métis app data on this Mac, sealed, one file for each signed-in owner.',
    privacyClass: 'P2',
    leavesDevice: 'never',
    leavesDeviceDetail: '',
    retention:
      'Kept 7 days at most, up to the cache cap. Answers built on meetings are dropped when retention deletes meetings.',
    howToDelete: 'Clear the answer cache in Settings, or Erase in Settings › Meetings › Your data.',
    userDataEntries: ['general-answer-cache'],
    evidence: ['src/main/features/answer-cache/general-answer-cache-store']
  },
  {
    id: 'onboarding-interview',
    kind: 'personal',
    title: 'Onboarding interview',
    reads: 'Your answers to the setup interview and your setup progress.',
    storedAt: 'Métis app data on this Mac, sealed, one file for each signed-in owner.',
    privacyClass: 'P2',
    leavesDevice: 'never',
    leavesDeviceDetail: '',
    retention: NOT_YET_STATED,
    howToDelete: 'Erase in Settings › Meetings › Your data removes it together with the rest of your data.',
    userDataEntries: ['onboarding'],
    evidence: ['src/main/lifecycle/onboarding-interview-wiring']
  },
  {
    id: 'conversations',
    kind: 'personal',
    title: 'Conversations',
    reads: 'Your questions and Métis answers in each conversation, and unsent drafts.',
    storedAt: 'Métis app data on this Mac, sealed, one file for each signed-in owner.',
    privacyClass: 'P2',
    leavesDevice: 'never',
    leavesDeviceDetail: '',
    retention: 'Drafts expire after 7 days. Conversations: not yet stated.',
    howToDelete: 'Erase in Settings › Meetings › Your data removes it together with the rest of your data.',
    userDataEntries: ['conversations'],
    evidence: ['src/main/lifecycle/conversations-wiring']
  },
  {
    id: 'conversation-workspace',
    kind: 'personal',
    title: 'Conversation list state',
    reads: 'Which conversation is open, what you have read, pins and archive.',
    storedAt: 'Métis app data on this Mac, sealed, one file for each signed-in owner.',
    privacyClass: 'P2',
    leavesDevice: 'never',
    leavesDeviceDetail: '',
    retention: NOT_YET_STATED,
    howToDelete: 'Erase in Settings › Meetings › Your data removes it together with the rest of your data.',
    userDataEntries: ['conversation-workspace'],
    evidence: ['src/main/lifecycle/conversations-wiring']
  },
  {
    id: 'data-rights-receipts',
    kind: 'personal',
    title: 'Data export and erase records',
    reads: 'A record of each export or erase you ran: when, which stores and the counts, never their contents.',
    storedAt:
      'Métis app data on this Mac: one plain-text file shared by every owner here, readable only by your account.',
    privacyClass: 'P2',
    leavesDevice: 'never',
    leavesDeviceDetail: '',
    retention: 'Kept after an erase on purpose, as the proof that it ran.',
    howToDelete: 'Erase keeps these records on purpose, as proof it ran. Métis has no control to remove them.',
    userDataEntries: ['data-rights'],
    evidence: ['src/main/features/data-rights/receipt-log']
  },
  {
    id: 'followup-mail-drafts',
    kind: 'personal',
    title: 'Follow-up email drafts',
    reads: 'The unsent email of a meeting follow-up or recap, so desktop Outlook can open it.',
    storedAt: 'Métis app data on this Mac, only on macOS with Outlook, readable only by your account.',
    privacyClass: 'P2',
    leavesDevice: 'never',
    leavesDeviceDetail: '',
    retention: 'Removed at once if Outlook does not open it, and any left over are removed after 24 hours.',
    howToDelete: 'Métis removes these drafts by itself within 24 hours. Métis has no control to remove them sooner.',
    userDataEntries: ['mail-drafts'],
    evidence: ['src/main/features/followup/followup-mail-draft']
  },
  {
    id: 'connected-tools',
    kind: 'personal',
    title: 'Connected tools',
    reads: 'Your connected tool accounts, and actions you send to them, such as next steps for a CRM.',
    storedAt: ON_THIS_MAC,
    privacyClass: 'P2',
    leavesDevice: 'on-your-action',
    leavesDeviceDetail:
      'An action goes to the tool when you send it and confirm it; a send that fails is reported so you can send it again. Actions from confidential meetings are never sent.',
    retention: 'Actions are not queued. A queue file from an older version is deleted at start.',
    howToDelete: 'Erase in Settings › Meetings › Your data removes connected accounts and any old queue file.',
    userDataEntries: ['connector-accounts', 'mcp-push-queue.json'],
    evidence: ['src/main/features/connectors/account-store', 'src/main/lifecycle/mcp-push-queue-runtime']
  },
  {
    id: 'custom-mcp',
    kind: 'personal',
    title: 'Custom MCP servers',
    reads:
      'Servers you register and their checked tools; keys kept apart. Ask sends your typed question (secrets removed) to them as told below, never meeting content.',
    storedAt: ON_THIS_MAC,
    privacyClass: 'P2',
    leavesDevice: 'on-your-action',
    leavesDeviceDetail:
      'Métis contacts a server when you add, refresh or use it. Outside a live meeting a typed Ask sends your question (secrets removed) to Use for Ask tools and to the company knowledge server while it is on, never meeting content. Changes wait for your confirmation. The network guard does not see a stdio server.',
    retention: 'Kept until you remove the server or erase your data; sign out turns it off.',
    howToDelete: 'Remove the server, or Erase in Settings › Meetings › Your data, which deletes the saved server list.',
    userDataEntries: ['custom-mcp'],
    evidence: ['src/main/features/custom-mcp/registry']
  },
  {
    id: 'desktop-tasks',
    kind: 'personal',
    title: 'Desktop tasks',
    reads: 'Desktop commands you confirm, and what happened when they ran.',
    storedAt: 'Métis app data on this Mac; task history is encrypted.',
    privacyClass: 'P2',
    leavesDevice: 'never',
    leavesDeviceDetail: '',
    retention: NOT_YET_STATED,
    howToDelete: 'Erase in Settings › Meetings › Your data deletes task history and acknowledgements.',
    userDataEntries: ['desktop-action-tasks.bin', 'desktop-action-acks.json'],
    evidence: ['src/main/tasks/desktop-action-task-runtime']
  },
  {
    id: 'usage-and-logs',
    kind: 'personal',
    title: 'Logs and diagnostics',
    reads:
      'How the app is running: errors, timings, crash dumps (they can contain what was in memory), time-saved counts and version records.',
    storedAt: ON_THIS_MAC,
    privacyClass: 'P1',
    leavesDevice: 'on-your-action',
    leavesDeviceDetail: 'Sent only when you create and share a support bundle from Settings.',
    retention: NOT_YET_STATED,
    howToDelete:
      'Erase in Settings › Meetings › Your data removes logs, crash dumps, stall reports and time-saved counts. The security log is kept.',
    userDataEntries: [
      'logs',
      'time-saved.jsonl',
      'update-receipt.json',
      'update-failed-version.json',
      'upgrade-receipts.jsonl',
      'diagnostics',
      'Crashpad',
      'smoke-park-state.json',
      'boot-incomplete.json'
    ],
    evidence: [
      'src/main/logger',
      'src/main/time-saved-log',
      'src/main/infra/observability/stall-bundle',
      'src/main/features/export/diagnostics-bundle'
    ]
  },
  {
    id: 'org-reporting',
    kind: 'personal',
    title: 'Organisation reporting',
    reads: 'Usage and health of the app, never meeting content.',
    storedAt: 'Your organisation settings are kept in Métis app data on this Mac.',
    privacyClass: 'P1',
    leavesDevice: 'when-you-turn-it-on',
    leavesDeviceDetail: `${OPERATOR_REPORTING_DISCLOSURE} ${OPERATOR_REPORTING_DETAIL}`,
    retention: NOT_YET_STATED,
    howToDelete: 'Your organisation controls this; see Organisation reporting in Settings › Privacy.',
    userDataEntries: [
      'managed-config.json',
      'operator-queue.json',
      'model-policy-cache.json',
      'brain-policy-cache.json'
    ],
    evidence: [
      'src/shared/operator',
      'src/main/operator-enrollment-runtime',
      'src/main/operator-queue',
      'src/main/model-policy-client',
      'src/main/brain-policy-client'
    ]
  },
  {
    id: 'app-settings',
    kind: 'personal',
    title: 'Your settings',
    reads: 'Your Métis preferences, such as engines, shortcuts and privacy choices.',
    storedAt: ON_THIS_MAC,
    privacyClass: 'P1',
    leavesDevice: 'never',
    leavesDeviceDetail: '',
    retention: 'Until you reset Métis or delete Métis app data.',
    howToDelete: 'Kept when you erase your data; a reset is a separate profile recovery step.',
    userDataEntries: ['settings.json'],
    evidence: ['src/main/store']
  },
  {
    id: 'sign-in-and-keys',
    kind: 'secret',
    title: 'Your sign-in, license and service keys',
    reads: 'Your sign-in session, license and the keys Métis uses to reach services.',
    storedAt: 'Métis app data on this Mac; the sign-in session is encrypted.',
    privacyClass: 'P4',
    leavesDevice: 'never',
    leavesDeviceDetail: '',
    retention: 'Until you sign out or disconnect.',
    howToDelete: 'Sign out in Settings, or remove a provider key with Settings › AI › Disconnect.',
    userDataEntries: [
      'auth-session.bin',
      'msal-cache.bin',
      'auth-lkg-config.json',
      'auth-configured.flag',
      'license-cache.bin',
      'key-cloudflare.bin',
      '.cloudflare-key-retired',
      'machine-id.txt',
      'identity',
      'identity.json'
    ],
    evidence: [
      'src/main/auth',
      'src/main/license/secret-store',
      'src/main/license/install',
      'src/main/credential-clearers',
      'src/main/lifecycle/owner-session-authority'
    ]
  },
  {
    id: 'startup-probe',
    kind: 'app-component',
    title: 'Startup write check',
    reads:
      'Nothing: an empty file Métis writes and removes at once when a launch quits early, to tell whether its app data folder is writable.',
    storedAt: ON_THIS_MAC,
    privacyClass: 'P0',
    leavesDevice: 'never',
    leavesDeviceDetail: '',
    retention: 'Removed straight after the check.',
    howToDelete: 'Nothing to delete: Métis removes it itself.',
    userDataEntries: ['.startup-probe'],
    evidence: ['src/main/lifecycle/startup-reason']
  },
  {
    id: 'publish-removal',
    kind: 'app-component',
    title: 'Unfinished page removal',
    reads: 'Nothing: an empty file saying that published pages still have to be removed.',
    storedAt: ON_THIS_MAC,
    privacyClass: 'P0',
    leavesDevice: 'never',
    leavesDeviceDetail: '',
    retention: 'Removed once the pages are gone, or when publishing is turned on again.',
    howToDelete: 'Nothing to delete: Métis removes it itself.',
    userDataEntries: ['publish-removal-pending'],
    evidence: ['src/main/brain/published-removal']
  },
  {
    id: 'teams-notice-told',
    kind: 'app-component',
    title: 'Teams notice memory',
    reads:
      'A one-way hash of a Teams chat already given the notes notice, and the time, so that chat is not told again.',
    storedAt: ON_THIS_MAC,
    privacyClass: 'P1',
    leavesDevice: 'never',
    leavesDeviceDetail: '',
    retention: '7 days, then the hash is removed.',
    howToDelete: 'Erase in Settings › Meetings › Your data.',
    userDataEntries: ['teams-notice-told.json'],
    evidence: ['src/main/teams-meeting-notice']
  },
  {
    id: 'teams-presence-active',
    kind: 'app-component',
    title: 'Teams presence active session',
    reads:
      'The thread id and request id of an active Teams presence join so Métis can leave cleanly after a stop or crash.',
    storedAt: ON_THIS_MAC,
    privacyClass: 'P1',
    leavesDevice: 'never',
    leavesDeviceDetail: '',
    retention: 'Removed as soon as the leave request is confirmed.',
    howToDelete: 'Erase in Settings › Meetings › Your data.',
    userDataEntries: ['teams-presence-active.json'],
    evidence: ['src/main/teams-meeting-presence']
  },
  {
    id: 'teams-transcripts-synced',
    kind: 'app-component',
    title: 'Teams transcript sync memory',
    reads:
      'One-way hashes of Teams meeting transcripts already imported, with sync timestamps, so they are not imported twice.',
    storedAt: 'Métis app data on this Mac, in a separate file for each account.',
    privacyClass: 'P1',
    leavesDevice: 'never',
    leavesDeviceDetail: '',
    retention: 'Up to 1,000 recent sync hashes per account, kept until overwritten or erased.',
    howToDelete: 'Erase in Settings › Meetings › Your data deletes the list of the open account.',
    userDataEntries: ['teams-transcripts-synced.json'],
    evidence: ['src/main/teams-transcript-sync']
  },
  {
    id: 'coach-dreaming',
    kind: 'app-component',
    title: 'Coach dreaming state',
    reads: 'Metadata and timestamps for periodic Live Coach pattern consolidation runs.',
    storedAt: ON_THIS_MAC,
    privacyClass: 'P1',
    leavesDevice: 'never',
    leavesDeviceDetail: '',
    retention: 'Kept until overwritten or erased.',
    howToDelete: 'Erase in Settings › Meetings › Your data.',
    userDataEntries: ['coach-dreaming.json'],
    evidence: ['src/main/features/live-coach/coach-dreaming']
  },
  {
    id: 'cli-login-memory',
    kind: 'app-component',
    title: 'CLI login memory',
    reads:
      'Which command-line sign-ins were already offered (provider ids only), plus a usage-limit ' +
      'reset time and the provider plain limit text.',
    storedAt: ON_THIS_MAC,
    privacyClass: 'P1',
    leavesDevice: 'never',
    leavesDeviceDetail: '',
    retention:
      'Kept while that CLI stays signed in, including after Disconnect. ' +
      'Removed when that CLI is signed out or missing. A usage limit drops after its reset time.',
    howToDelete: 'Sign out or remove that CLI to drop its offer. Delete Métis app data to remove both files.',
    userDataEntries: ['cli-autoselect.json', 'cli-limits.json'],
    evidence: ['src/main/cli-autoselect-wiring', 'src/main/llm/cli-limit-store']
  },
  {
    id: 'app-components',
    kind: 'app-component',
    title: 'Speech and AI models',
    reads:
      'Nothing personal: models, tools, on-device speech backup (downloaded automatically from huggingface.co), this PC\u2019s processor and speech speed.',
    storedAt: `${ON_THIS_MAC} Backup off: Settings › Audio "Turn off", admin policy or egress allowlist.`,
    privacyClass: 'P0',
    leavesDevice: 'never',
    leavesDeviceDetail: '',
    retention: 'Until you delete Métis app data.',
    howToDelete: 'Dragging Métis to the Trash does not remove them; delete Métis app data.',
    userDataEntries: [
      'asr-models',
      'speech-speed.json',
      'local-llm',
      'models',
      'speech-packs',
      'voxtral-audio',
      'whisper-sherpa',
      'cohere-sherpa',
      'tinyasr',
      'managed-node',
      'managed-cli',
      'vcredist',
      'skills-overrides',
      'run',
      'component-offload-receipts.json',
      'speech-backup-state.json',
      'speech-speed.json'
    ],
    evidence: [
      'src/shared/tinyasr-packs',
      'src/main/speech-pack-bootstrap',
      'src/main/features/components/speech-pack/auto-backup',
      'src/main/features/components/speech-pack/speech-backup-state',
      'src/main/asr-model-download',
      'src/main/lifecycle/speech-speed-wiring',
      'src/main/voxtral-provisioner',
      'src/main/whisper-device-provisioner',
      'src/main/llm/local-models',
      'src/main/managed-node',
      'src/main/cli-installer',
      'src/main/infra/process/registry'
    ]
  },
  {
    id: 'feedback-reports',
    kind: 'personal',
    title: 'Feedback reports',
    reads: 'The note, screenshot and diagnostics you choose to send.',
    storedAt: 'Encrypted in Métis app data on this Mac until you send or erase it.',
    privacyClass: 'P2',
    leavesDevice: 'on-your-action',
    leavesDeviceDetail: 'A report leaves this Mac only when you choose Send.',
    retention: 'Queued reports: up to 14 days, at most 5.',
    howToDelete: 'Erase in Settings › Meetings › Your data removes queued reports from this Mac.',
    userDataEntries: ['feedback-outbox'],
    evidence: ['src/main/features/feedback/outbox']
  },
  {
    id: 'feedback-tickets',
    kind: 'personal',
    title: 'Feedback tickets',
    reads: 'Redacted feedback ticket records and approved task manifests created when you send a report.',
    storedAt: ON_THIS_MAC,
    privacyClass: 'P2',
    leavesDevice: 'on-your-action',
    leavesDeviceDetail: 'A ticket summary and redacted bundle are shared only when you send the drafted email.',
    retention: NOT_YET_STATED,
    howToDelete: 'Erase in Settings › Meetings › Your data removes local feedback tickets from this Mac.',
    userDataEntries: ['feedback-tickets'],
    evidence: ['src/main/features/feedback/ticket-email-dispatch']
  },
  {
    id: 'local-workflows',
    kind: 'personal',
    title: 'Local workflows, memos and rules',
    reads:
      'Your recap templates, auto-filing rules, voice memos, webhook settings, voice routes, and import dedupe hashes. Voice memos are always saved encrypted.',
    storedAt: ON_THIS_MAC,
    privacyClass: 'P2',
    leavesDevice: 'on-your-action',
    leavesDeviceDetail:
      'Stored locally under app data; webhooks only send when you explicitly enable and configure an endpoint.',
    retention: 'Kept until you delete individual items or clear app data.',
    howToDelete:
      'Delete templates, rules, webhooks, or memos in Settings or History, or Erase in Settings › Meetings › Your data.',
    userDataEntries: [
      'metis-workflows',
      'webhooks.json',
      'webhook-secrets.json',
      'voice-routes.json',
      'meeting-detection.json',
      'imported-hashes.json',
      'webhook-outbox.json',
      'recap-templates.json',
      'auto-filing-rules.json',
      'voice-memos.json'
    ],
    evidence: ['src/main/lifecycle/next-wave-wiring']
  }
]

export const DATA_DISCLOSURES: readonly DataDisclosure[] = Object.freeze(
  ROWS.map((row) => Object.freeze(DataDisclosureSchema.parse(row)))
)

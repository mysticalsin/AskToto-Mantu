/**
 * The data-store inventory (Métis 2.12 G82, CAP-35 / R093).
 *
 * One typed list of every place the desktop app keeps owner data. The erasure orchestrator
 * (main/features/data-rights), the export, the contract test that fails when a persisted store is missing here, and
 * G83's disclosure table all read this list, so a store cannot be added in one place and forgotten in another.
 * Same idea as shared/credential-inventory.ts, which owns credentials: the `credentials` row is erased by running
 * G20's `accountSwitch` cleanup, so they are not listed twice.
 *
 * Policy, labelled ASSUMED until the owner reviews it (every cell is data, so flipping one is a one-line change):
 *  - Kept after erasure: the audit hash chain (content-free), the erasure receipt log (it is the proof), the
 *    identity folder (partition ledger, owner salt, erasure fence: needed to recognise the owner and keep the
 *    fence), and settings (a reset is G20's archive flow).
 *  - Ask and conversation history has no persisted store: turns live in memory and in the encrypted meeting files.
 *  - Not owner data, so not listed: model packs, the managed Node/CLI installs, the licence cache, machine id and
 *    key files, the boot sentinel and sidecar run state.
 *
 * Pure and Electron free.
 */

export type DataStoreId =
  | 'meetings'
  | 'meeting-drafts'
  | 'meeting-journal'
  | 'meeting-audio'
  | 'save-receipts'
  | 'import-jobs'
  | 'dictation-memory'
  | 'dictation-assist'
  | 'brain'
  | 'brain-backup'
  | 'brain-preserved'
  | 'wiki'
  | 'graph'
  | 'assistants'
  | 'user-memory'
  | 'live-coach-consent'
  | 'live-coach-brief'
  | 'general-answer-cache'
  | 'onboarding-interview'
  | 'conversations'
  | 'conversation-workspace'
  | 'context-snapshots'
  | 'connector-accounts'
  | 'custom-mcp'
  | 'desktop-tasks'
  | 'desktop-task-acks'
  | 'voiceprints'
  | 'artifacts-registry'
  | 'operator-outbox'
  | 'feedback-outbox'
  | 'feedback-tickets'
  | 'mcp-push-queue'
  | 'history-cache'
  | 'crash-logs'
  | 'crashpad-minidumps'
  | 'stall-bundles'
  | 'responsiveness-report'
  | 'time-saved-log'
  | 'upgrade-receipts'
  | 'export-receipts'
  | 'main-log'
  | 'credentials'
  | 'audit-log'
  | 'erasure-receipts'
  | 'identity'
  | 'settings'
  | 'memory-server'
  | 'operator-records'
  | 'cloud-sync-copies'
  | 'teams-notice-told'
  | 'teams-presence-active'
  | 'teams-transcripts-synced'
  | 'coach-dreaming'
  | 'metis-workflows'

export type DataClass =
  | 'meeting-content'
  | 'derived-knowledge'
  | 'memory'
  | 'assistant'
  | 'dictation'
  | 'task'
  | 'connector'
  | 'cache'
  | 'journal'
  | 'log'
  | 'receipt'
  | 'biometric'
  | 'outbox'
  | 'credential'
  | 'remote'

export type DataLocation = 'meetings-folder' | 'user-data' | 'partition' | 'memory' | 'remote'
export type DataEncryption = 'always' | 'setting' | 'never'
export type DataScope = 'owner-partition' | 'device' | 'remote-tenant'
/** `delete` is erased by the orchestrator; `retain` is kept on purpose; `external` is outside Métis's reach. */
export type DataErasePolicy = 'delete' | 'retain' | 'external'
export type ErasurePhase = 1 | 2 | 3 | 4 | 5
/**
 * What deleting ONE meeting does to a store (BRAIN-S1). `retract` removes the items derived from that meeting in place,
 * `scrub-or-delete` edits a copy of such data and deletes it when it cannot be edited safely, `regenerate` rewrites a
 * derived mirror from what remains, `external` is outside Métis's reach (listed so the gap is visible).
 */
export type MeetingDeletePolicy = 'retract' | 'scrub-or-delete' | 'regenerate' | 'external'

export interface DataStoreEntry {
  readonly id: DataStoreId
  readonly label: string
  readonly dataClass: DataClass
  readonly location: DataLocation
  readonly encryptedAtRest: DataEncryption
  readonly scope: DataScope
  readonly erase: DataErasePolicy
  /** What deleting a single meeting does here; absent when the store holds nothing derived from one meeting. */
  readonly onMeetingDelete?: MeetingDeletePolicy
  /**
   * What forgetting ONE person (a data-subject request, BRAIN-S4) does here; absent when the store holds nothing
   * derived about people. Same vocabulary as `onMeetingDelete`: the person is retracted in place, scrubbed out of a
   * copy (or the copy deleted), the mirror regenerated, or the store is outside Métis's reach.
   */
  readonly onPersonForget?: MeetingDeletePolicy
  /** Required for `retain` and `external`: the closed code the receipt carries. */
  readonly reason?: string
  readonly exportable: boolean
  /** Required for `delete`. 1 quiesce, 2 sources, 3 derived, 4 caches and logs, 5 remote and credentials. */
  readonly phase?: ErasurePhase
  /** What can write this store again after it was erased: the places the no-resurrection fence guards. */
  readonly recreatedBy: readonly string[]
  /**
   * Names of the persisted files or folders this store is defined by. The contract test checks each name still
   * appears in `owner` (a module path relative to src/main), so a rename cannot leave the inventory behind.
   */
  readonly names?: readonly string[]
  readonly owner?: string
  /** Files or folders under userData the erasure removes whole (device-wide stores). */
  readonly paths?: readonly string[]
  /** Files under userData that belong to one memory partition (`{pid}` is the owner's partition id): only this owner's goes. */
  readonly partitionPaths?: readonly string[]
}

type Row = Omit<DataStoreEntry, 'erase' | 'exportable' | 'recreatedBy'> &
  Partial<Pick<DataStoreEntry, 'erase' | 'exportable' | 'recreatedBy'>>

const row = (e: Row): DataStoreEntry => ({ erase: 'delete', exportable: false, recreatedBy: [], ...e })

export const DATA_STORES: readonly DataStoreEntry[] = [
  row({
    id: 'meetings',
    label: 'Saved meetings and transcripts',
    dataClass: 'meeting-content',
    location: 'meetings-folder',
    encryptedAtRest: 'setting',
    scope: 'owner-partition',
    exportable: true,
    phase: 2,
    recreatedBy: ['cloud sync', 'save receipt replay', 'journal recovery', 'legacy folder copy-forward']
  }),
  row({
    id: 'meeting-drafts',
    label: 'Unsaved meeting drafts',
    dataClass: 'meeting-content',
    location: 'meetings-folder',
    encryptedAtRest: 'setting',
    scope: 'owner-partition',
    phase: 2,
    recreatedBy: ['orphan draft promotion', 'cloud sync']
  }),
  row({
    id: 'meeting-journal',
    label: 'Live meeting journals',
    dataClass: 'journal',
    location: 'user-data',
    encryptedAtRest: 'always',
    scope: 'device',
    phase: 2,
    recreatedBy: ['journal-only promotion'],
    names: ['meeting-journal'],
    owner: 'infra/storage/meeting-journal-purge.ts',
    paths: ['meeting-journal']
  }),
  row({
    id: 'meeting-audio',
    label: 'Temporary meeting audio',
    dataClass: 'meeting-content',
    location: 'user-data',
    phase: 2,
    encryptedAtRest: 'always',
    scope: 'device',
    recreatedBy: ['Listen with the temporary audio setting on'],
    onMeetingDelete: 'scrub-or-delete',
    names: ['meeting-audio'],
    owner: 'features/meetings/meeting-audio-spool.ts',
    paths: ['meeting-audio']
  }),
  row({
    id: 'save-receipts',
    label: 'Saved-transcript receipts',
    dataClass: 'receipt',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    phase: 2,
    recreatedBy: ['save receipt replay'],
    names: ['transcript-receipts'],
    owner: 'features/meetings/main-save-receipts.ts',
    paths: ['transcript-receipts']
  }),
  row({
    id: 'import-jobs',
    label: 'Import jobs',
    dataClass: 'meeting-content',
    location: 'user-data',
    encryptedAtRest: 'always',
    scope: 'device',
    phase: 2,
    recreatedBy: ['import job finishing late'],
    names: ['import-jobs'],
    owner: 'import-job-store.ts',
    paths: ['import-jobs']
  }),
  row({
    id: 'dictation-memory',
    label: 'Dictation journal, personal dictionary and history',
    dataClass: 'dictation',
    location: 'user-data',
    encryptedAtRest: 'always',
    scope: 'owner-partition',
    exportable: true,
    phase: 2,
    recreatedBy: ['dictation recovery'],
    names: ['dictation-memory'],
    owner: 'lifecycle/dictation-memory-wiring.ts',
    paths: ['dictation-memory/journal'],
    partitionPaths: ['dictation-memory/dictionary/{pid}.dd1', 'dictation-memory/history/{pid}.dh1']
  }),
  row({
    id: 'dictation-assist',
    label: 'Interrupted dictation clip recovery and local voice insights',
    dataClass: 'dictation',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    exportable: false,
    phase: 2,
    recreatedBy: ['dictation recovery', 'voice insights'],
    names: ['dictation-recovery', 'dictation-insights'],
    owner: 'lifecycle/dictation-assist-wiring.ts',
    paths: ['dictation-recovery', 'dictation-insights']
  }),
  row({
    id: 'brain',
    onMeetingDelete: 'retract',
    onPersonForget: 'retract',
    label: 'Knowledge store (brain) of this account',
    dataClass: 'derived-knowledge',
    location: 'partition',
    encryptedAtRest: 'setting',
    scope: 'owner-partition',
    exportable: true,
    phase: 3,
    recreatedBy: [
      'ingest of a late or synced-back meeting',
      'corrections conflict copy (scrubbed per meeting)',
      'escrow restore',
      'import job finishing late'
    ]
  }),
  row({
    id: 'brain-backup',
    onMeetingDelete: 'scrub-or-delete',
    onPersonForget: 'scrub-or-delete',
    label: 'Knowledge store backup',
    dataClass: 'derived-knowledge',
    location: 'partition',
    encryptedAtRest: 'setting',
    scope: 'owner-partition',
    phase: 3,
    recreatedBy: ['backup restore on rebuild', 'first v2 write into a v1 brain']
  }),
  row({
    id: 'brain-preserved',
    onMeetingDelete: 'scrub-or-delete',
    onPersonForget: 'scrub-or-delete',
    label: 'Preserved unreadable knowledge store and rebuild escrow',
    dataClass: 'derived-knowledge',
    location: 'partition',
    encryptedAtRest: 'setting',
    scope: 'owner-partition',
    phase: 3,
    recreatedBy: ['escrow restore']
  }),
  row({
    id: 'wiki',
    onMeetingDelete: 'regenerate',
    onPersonForget: 'regenerate',
    label: 'Published wiki pages',
    dataClass: 'derived-knowledge',
    location: 'meetings-folder',
    encryptedAtRest: 'never',
    scope: 'owner-partition',
    phase: 3,
    recreatedBy: ['brain publish']
  }),
  row({
    id: 'graph',
    onMeetingDelete: 'regenerate',
    onPersonForget: 'regenerate',
    label: 'Knowledge graph files',
    dataClass: 'derived-knowledge',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    phase: 3,
    recreatedBy: ['graph rebuild'],
    names: ['graph'],
    owner: 'graphify.ts',
    paths: ['graph']
  }),
  row({
    id: 'onboarding-interview',
    label: 'Your onboarding interview answers',
    dataClass: 'assistant',
    location: 'user-data',
    encryptedAtRest: 'always',
    scope: 'owner-partition',
    exportable: false,
    phase: 3,
    recreatedBy: ['onboarding interview write'],
    names: ['onboarding'],
    owner: 'lifecycle/onboarding-interview-wiring.ts',
    partitionPaths: ['onboarding/{pid}.bin']
  }),
  row({
    id: 'conversations',
    label: 'Your conversations, threads and drafts',
    dataClass: 'meeting-content',
    location: 'user-data',
    encryptedAtRest: 'always',
    scope: 'owner-partition',
    exportable: false,
    phase: 3,
    recreatedBy: ['conversation append', 'draft save'],
    names: ['conversations'],
    owner: 'lifecycle/conversations-wiring.ts',
    paths: ['conversations/ask-attachment-names.json'],
    partitionPaths: ['conversations/{pid}.bin', 'conversations/{pid}']
  }),
  row({
    id: 'conversation-workspace',
    label: 'Your conversation workspace (selection, read state, pins, archive)',
    dataClass: 'memory',
    location: 'user-data',
    encryptedAtRest: 'always',
    scope: 'owner-partition',
    exportable: false,
    phase: 3,
    recreatedBy: ['workspace update'],
    names: ['conversation-workspace'],
    owner: 'lifecycle/conversations-wiring.ts',
    partitionPaths: ['conversation-workspace/{pid}.bin']
  }),
  row({
    id: 'assistants',
    label: 'Your assistants',
    dataClass: 'assistant',
    location: 'user-data',
    encryptedAtRest: 'always',
    scope: 'owner-partition',
    exportable: true,
    phase: 3,
    recreatedBy: ['assistant store write'],
    names: ['assistants'],
    owner: 'lifecycle/assistants-wiring.ts',
    partitionPaths: ['assistants/{pid}.bin']
  }),
  row({
    id: 'user-memory',
    label: 'Preferences and project context Métis remembers',
    dataClass: 'memory',
    location: 'user-data',
    encryptedAtRest: 'always',
    scope: 'owner-partition',
    exportable: true,
    phase: 3,
    recreatedBy: ['user memory write'],
    names: ['user-memory'],
    owner: 'lifecycle/user-memory-wiring.ts',
    partitionPaths: ['user-memory/{pid}.um1']
  }),
  row({
    id: 'live-coach-consent',
    label: 'Live coach consent decisions',
    dataClass: 'memory',
    location: 'user-data',
    encryptedAtRest: 'always',
    scope: 'owner-partition',
    phase: 3,
    recreatedBy: ['live coach consent answer'],
    names: ['live-coach'],
    owner: 'features/live-coach/consent-store.ts',
    partitionPaths: ['live-coach/{pid}.bin']
  }),
  row({
    id: 'live-coach-brief',
    label: 'Live coach pre-call briefs',
    dataClass: 'memory',
    location: 'user-data',
    encryptedAtRest: 'always',
    scope: 'owner-partition',
    phase: 3,
    recreatedBy: ['live coach pre-call brief'],
    names: ['live-coach-brief'],
    owner: 'features/live-coach/brief-cache-store.ts',
    partitionPaths: ['live-coach-brief/{pid}.bin']
  }),
  row({
    id: 'general-answer-cache',
    label: 'Cached general answers (zero-token reuse)',
    dataClass: 'cache',
    location: 'user-data',
    encryptedAtRest: 'always',
    scope: 'owner-partition',
    phase: 4,
    recreatedBy: ['general question answer cache'],
    names: ['general-answer-cache'],
    owner: 'features/answer-cache/general-answer-cache-store.ts',
    partitionPaths: ['general-answer-cache/{pid}.bin']
  }),
  row({
    id: 'context-snapshots',
    label: 'Context snapshots',
    dataClass: 'cache',
    location: 'user-data',
    encryptedAtRest: 'always',
    scope: 'device',
    phase: 3,
    recreatedBy: ['context grant'],
    names: ['context-snapshots'],
    owner: 'features/context-grants/compose.ts',
    paths: ['context-snapshots']
  }),
  row({
    id: 'connector-accounts',
    label: 'Connected accounts',
    dataClass: 'connector',
    location: 'user-data',
    encryptedAtRest: 'always',
    scope: 'device',
    phase: 3,
    recreatedBy: ['connector sign-in'],
    names: ['connector-accounts'],
    owner: 'features/connectors/account-store.ts',
    paths: ['connector-accounts']
  }),
  row({
    id: 'custom-mcp',
    label: 'Custom MCP servers',
    dataClass: 'connector',
    location: 'user-data',
    encryptedAtRest: 'never',
    // The files are named by the owner's scope key (tenant and user), the same keying as connector-accounts, and
    // erased as one folder: no signed-out erasure can find the current scope, so a per-key delete would miss files.
    scope: 'device',
    phase: 3,
    recreatedBy: ['custom MCP server registration'],
    names: ['custom-mcp'],
    owner: 'features/custom-mcp/registry.ts',
    paths: ['custom-mcp']
  }),
  row({
    id: 'desktop-tasks',
    label: 'Desktop action tasks',
    dataClass: 'task',
    location: 'user-data',
    encryptedAtRest: 'always',
    scope: 'device',
    phase: 3,
    recreatedBy: ['task recovery'],
    names: ['desktop-action-tasks.bin'],
    owner: 'tasks/desktop-action-task-runtime.ts',
    paths: ['desktop-action-tasks.bin']
  }),
  row({
    id: 'desktop-task-acks',
    label: 'Desktop action acknowledgements',
    dataClass: 'task',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    phase: 3,
    recreatedBy: ['task recovery'],
    names: ['desktop-action-acks.json'],
    owner: 'tasks/desktop-action-task-runtime.ts',
    paths: ['desktop-action-acks.json']
  }),
  row({
    id: 'voiceprints',
    label: 'Speaker voiceprints',
    dataClass: 'biometric',
    location: 'user-data',
    encryptedAtRest: 'always',
    scope: 'device',
    phase: 3,
    recreatedBy: ['speaker enrolment'],
    names: ['voiceprints.json', 'voiceprints.bin'],
    owner: 'speaker-id.ts',
    // The sealed store, the pre-migration clear file and a half-written temp of either.
    paths: ['voiceprints.bin', 'voiceprints.bin.tmp', 'voiceprints.json', 'voiceprints.json.tmp']
  }),
  row({
    id: 'artifacts-registry',
    label: 'Files produced in answers (registry)',
    dataClass: 'cache',
    location: 'memory',
    encryptedAtRest: 'never',
    scope: 'owner-partition',
    phase: 3,
    recreatedBy: ['export and tool producers']
  }),
  row({
    id: 'operator-outbox',
    label: 'Queued organisation reports',
    dataClass: 'outbox',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    phase: 1,
    recreatedBy: ['operator reporting'],
    names: ['operator-queue.json'],
    owner: 'operator-queue.ts'
  }),
  row({
    id: 'feedback-outbox',
    label: 'Queued feedback reports',
    dataClass: 'outbox',
    location: 'user-data',
    encryptedAtRest: 'always',
    scope: 'device',
    phase: 1,
    recreatedBy: ['a feedback report waiting to send'],
    names: ['feedback-outbox'],
    owner: 'features/feedback/outbox.ts',
    paths: ['feedback-outbox']
  }),
  row({
    id: 'feedback-tickets',
    label: 'Local feedback tickets',
    dataClass: 'outbox',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    phase: 1,
    recreatedBy: ['a feedback ticket materialized for approval'],
    names: ['feedback-tickets'],
    owner: 'features/feedback/ticket-email-dispatch.ts',
    paths: ['feedback-tickets']
  }),
  row({
    id: 'mcp-push-queue',
    label: 'Tool push queue from older versions',
    dataClass: 'outbox',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    phase: 1,
    recreatedBy: ['tool push'],
    names: ['mcp-push-queue.json'],
    owner: 'lifecycle/mcp-push-queue-runtime.ts',
    paths: ['mcp-push-queue.json']
  }),
  row({
    id: 'history-cache',
    label: 'History list cache',
    dataClass: 'cache',
    location: 'memory',
    encryptedAtRest: 'never',
    scope: 'device',
    phase: 4,
    recreatedBy: ['history read']
  }),
  row({
    id: 'crash-logs',
    label: 'Crash logs',
    dataClass: 'log',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    phase: 4,
    recreatedBy: ['a crash'],
    names: ['crash-'],
    owner: 'index.ts'
  }),
  row({
    id: 'crashpad-minidumps',
    label: 'Crash minidumps',
    dataClass: 'log',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    phase: 4,
    recreatedBy: ['a native crash'],
    // Electron's own folder (crashReporter.start with uploadToServer false, src/main/index.ts); the eraser removes the dump
    // files inside its completed, pending, new, attachments and reports folders and leaves the handler's own state.
    names: ['Crashpad']
  }),
  row({
    id: 'stall-bundles',
    label: 'Responsiveness stall bundles',
    dataClass: 'log',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    phase: 4,
    recreatedBy: ['a stall'],
    names: ['diagnostics'],
    owner: 'infra/observability/stall-bundle.ts',
    paths: ['diagnostics/stalls']
  }),
  row({
    id: 'responsiveness-report',
    label: 'Responsiveness report',
    dataClass: 'log',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    phase: 4,
    recreatedBy: ['responsiveness recorder'],
    names: ['responsiveness-report.json'],
    owner: 'infra/observability/responsiveness-recorder.ts',
    paths: ['logs/responsiveness-report.json']
  }),
  row({
    id: 'time-saved-log',
    label: 'Time-saved log',
    dataClass: 'log',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    phase: 4,
    recreatedBy: ['a finished meeting'],
    names: ['time-saved.jsonl'],
    owner: 'time-saved-log.ts',
    paths: ['time-saved.jsonl']
  }),
  row({
    id: 'upgrade-receipts',
    label: 'Upgrade receipts',
    dataClass: 'receipt',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    phase: 4,
    recreatedBy: ['an app upgrade'],
    names: ['upgrade-receipts.jsonl'],
    owner: 'infra/observability/upgrade-receipts.ts',
    paths: ['upgrade-receipts.jsonl']
  }),
  row({
    id: 'export-receipts',
    label: 'Export receipts',
    dataClass: 'receipt',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    phase: 4,
    recreatedBy: ['an export'],
    names: ['export-receipts.jsonl'],
    owner: 'index.ts',
    paths: ['export-receipts.jsonl']
  }),
  row({
    id: 'main-log',
    label: 'Application log',
    dataClass: 'log',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    phase: 4,
    recreatedBy: ['normal operation'],
    names: ['main.log'],
    owner: 'logger.ts'
  }),
  row({
    id: 'credentials',
    label: 'Sign-in tokens and keys',
    dataClass: 'credential',
    location: 'user-data',
    encryptedAtRest: 'always',
    scope: 'device',
    phase: 5,
    recreatedBy: ['signing in']
  }),
  row({
    id: 'audit-log',
    label: 'Audit log (hash chain, no content)',
    dataClass: 'log',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    erase: 'retain',
    reason: 'audit-chain-integrity',
    names: ['audit.log'],
    owner: 'logger.ts'
  }),
  row({
    id: 'erasure-receipts',
    label: 'Erasure receipts',
    dataClass: 'receipt',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    erase: 'retain',
    reason: 'proof-of-erasure',
    names: ['data-rights'],
    owner: 'features/data-rights/receipt-log.ts'
  }),
  row({
    id: 'identity',
    label: 'Account identity records (partition ledger, erasure fence)',
    dataClass: 'receipt',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    erase: 'retain',
    reason: 'recognise-owner-and-keep-fence',
    names: ['identity'],
    owner: 'memory-partition/partition-ledger.ts'
  }),
  row({
    id: 'settings',
    label: 'Settings',
    dataClass: 'receipt',
    location: 'user-data',
    encryptedAtRest: 'always',
    scope: 'device',
    erase: 'retain',
    reason: 'reset-is-profile-recovery',
    names: ['settings.json'],
    owner: 'store.ts'
  }),
  row({
    id: 'memory-server',
    onMeetingDelete: 'external',
    onPersonForget: 'external',
    label: 'Memory server residue',
    dataClass: 'remote',
    location: 'remote',
    encryptedAtRest: 'never',
    scope: 'remote-tenant',
    erase: 'external',
    reason: 'memory-server-owner-delete-missing'
  }),
  row({
    id: 'operator-records',
    onMeetingDelete: 'external',
    onPersonForget: 'external',
    label: 'Organisation (Operator) records',
    dataClass: 'remote',
    location: 'remote',
    encryptedAtRest: 'never',
    scope: 'remote-tenant',
    erase: 'external',
    reason: 'operator-endpoint-missing'
  }),
  row({
    id: 'cloud-sync-copies',
    onMeetingDelete: 'external',
    label: 'Cloud-sync, other-device and recycle-bin copies',
    dataClass: 'remote',
    location: 'remote',
    encryptedAtRest: 'never',
    scope: 'remote-tenant',
    erase: 'external',
    reason: 'cloud-sync-recycle-bin'
  }),
  row({
    id: 'teams-notice-told',
    label: 'Teams notice dedupe',
    dataClass: 'cache',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    phase: 4,
    recreatedBy: ['a Teams notice post'],
    names: ['teams-notice-told.json'],
    owner: 'teams-meeting-notice.ts',
    paths: ['teams-notice-told.json']
  }),
  row({
    id: 'teams-presence-active',
    label: 'Teams presence session',
    dataClass: 'cache',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    phase: 4,
    recreatedBy: ['a Teams presence join'],
    names: ['teams-presence-active.json'],
    owner: 'teams-meeting-presence.ts',
    paths: ['teams-presence-active.json']
  }),
  row({
    id: 'teams-transcripts-synced',
    label: 'Teams transcript sync dedupe',
    dataClass: 'cache',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    phase: 4,
    recreatedBy: ['a Teams transcript sync'],
    names: ['teams-transcripts-synced.json'],
    owner: 'teams-transcript-sync.ts',
    paths: ['teams-transcripts-synced.json']
  }),
  row({
    id: 'coach-dreaming',
    label: 'Coach dreaming consolidation state',
    dataClass: 'derived-knowledge',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    phase: 2,
    recreatedBy: ['nightly coach dreaming pass'],
    names: ['coach-dreaming.json'],
    owner: 'features/live-coach/coach-dreaming.ts',
    paths: ['coach-dreaming.json']
  }),
  row({
    id: 'metis-workflows',
    label: 'Local workflow rules, templates, webhooks, and voice memos',
    dataClass: 'memory',
    location: 'user-data',
    encryptedAtRest: 'never',
    scope: 'device',
    phase: 2,
    recreatedBy: ['saving a workflow rule, template, webhook, or voice memo'],
    names: [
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
    owner: 'lifecycle/next-wave-wiring.ts',
    paths: ['metis-workflows']
  })
]

export const DATA_STORE_IDS: readonly DataStoreId[] = DATA_STORES.map((entry) => entry.id)

export function dataStoresFor(policy: DataErasePolicy): DataStoreEntry[] {
  return DATA_STORES.filter((entry) => entry.erase === policy)
}

/** The `delete` rows of one phase, in inventory order. */
export function erasablePhase(phase: ErasurePhase): DataStoreEntry[] {
  return DATA_STORES.filter((entry) => entry.erase === 'delete' && entry.phase === phase)
}

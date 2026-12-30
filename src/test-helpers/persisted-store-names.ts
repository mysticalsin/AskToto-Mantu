/**
 * One shared scan of src/main for the names of persisted files and folders, and one reviewed registry that says what
 * each is (Métis 2.12 G95, P-04). The inventory completeness test and the disclosure inventory test both read it, so a
 * store cannot satisfy one and slip past the other.
 *
 * Every hit is reviewed against its OWNING MODULE: the registry key is `<module>::<name>`, so a name approved in one
 * module never excuses the same name in another (the old `${scopeKey}.json` allowance did exactly that). A hit is
 * either `store` (the top-level userData entry it lives in, which must be inventoried and disclosed) or `skip`
 * (not owner data, with the reason). Whole modules whose files all live inside one reviewed folder are skipped by prefix.
 *
 * The scan sees quoted names and template literals, and names held in constants: `join(<userData>, NAME)` is resolved
 * to the string `NAME` is declared as, in the same file or, for an imported constant, its unique declaration in src/main.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

export interface PersistedHit {
  /** Path relative to src/main, forward slashes. */
  module: string
  name: string
}

export type NameReview = { store: string } | { skip: string }

const FILE_LITERAL = /['"`]([A-Za-z0-9_.${}-]+\.(?:bin|jsonl?|um1|dd1|dh1|dj1|log|flag|txt|sealed))['"`]/g
const USER_DATA_CONST = /(?:[\w.]*[uU]serData\w*(?:\(\s*\))?|getPath\(\s*'userData'\s*\))\s*,\s*([A-Z][A-Z0-9_]+)\b/g
const CONST_DECL = /\bconst\s+([A-Z][A-Z0-9_]+)\s*=\s*'([^'\\]+)'/g

export function mainSources(mainRoot: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) {
        if (name !== '__fixtures__' && name !== 'node_modules') walk(path)
      } else if (/\.tsx?$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name) && !/^qa-hooks\.tsx?$/.test(name)) {
        out.push(path)
      }
    }
  }
  walk(mainRoot)
  return out
}

/** A store that keeps one file per account puts the account's mark in the name: it is the same store to disclose and erase. */
const ACCOUNT_MARK = /\$\{(?:localMark|currentMark|voiceprintMark)\(\)\}/g

/** Modules whose persisted names all sit inside one folder that another row already covers. */
export const SKIPPED_MODULE_PREFIXES: ReadonlyMap<string, string> = new Map([
  ['brain/', 'files inside the brain root, erased whole by the brain rows'],
  ['features/components/speech-pack/', 'speech model pack files, not owner data'],
  ['asr-bundled-ensure.ts', 'speech model pack files, not owner data'],
  ['asr-manifest.ts', 'speech model pack files, not owner data'],
  ['asr-model-manifest.ts', 'speech model pack files, not owner data'],
  ['parakeet.ts', 'speech model pack files, not owner data']
])

export function scanPersistedNames(mainRoot: string): PersistedHit[] {
  const files = mainSources(mainRoot)
  const texts = new Map(files.map((file) => [file, readFileSync(file, 'utf8').replace(ACCOUNT_MARK, '')]))
  const globalConsts = new Map<string, string | null>()
  for (const text of texts.values()) {
    for (const m of text.matchAll(CONST_DECL)) {
      const [, name, value] = m as unknown as [string, string, string]
      globalConsts.set(name, globalConsts.has(name) && globalConsts.get(name) !== value ? null : value)
    }
  }
  const seen = new Set<string>()
  const hits: PersistedHit[] = []
  const add = (module: string, name: string): void => {
    const key = `${module}::${name}`
    if (seen.has(key)) return
    seen.add(key)
    hits.push({ module, name })
  }
  for (const [file, text] of texts) {
    const module = relative(mainRoot, file).replace(/\\/g, '/')
    for (const m of text.matchAll(FILE_LITERAL)) add(module, m[1] as string)
    const local = new Map<string, string>()
    for (const m of text.matchAll(CONST_DECL)) local.set(m[1] as string, m[2] as string)
    for (const m of text.matchAll(USER_DATA_CONST)) {
      const constName = m[1] as string
      const value = local.get(constName) ?? globalConsts.get(constName)
      if (value) add(module, value)
    }
  }
  return hits
}

const store = (name: string): NameReview => ({ store: name })
const skip = (reason: string): NameReview => ({ skip: reason })

const CREDENTIAL = 'credential file, owned by the credential inventory (G20)'
const MANIFEST = 'a manifest or resource read from the app or an install folder, not written as owner data'
const RESOURCE = 'a public key or resource shipped with the app, read only'

/** `<module>::<name>` → what it is. A new persisted name in any module fails the tests until it is added here. */
export const PERSISTED_NAME_REVIEW: ReadonlyMap<string, NameReview> = new Map<string, NameReview>([
  ['auth-enforcement.ts::managed-config.json', store('managed-config.json')],
  ['auth-speech-boundary.ts::auth-configured.flag', store('auth-configured.flag')],
  ['auth-speech-boundary.ts::auth-lkg-config.json', store('auth-lkg-config.json')],
  ['auth-speech-boundary.ts::managed-config.json', store('managed-config.json')],
  ['auth.ts::auth-configured.flag', store('auth-configured.flag')],
  ['auth.ts::auth-lkg-config.json', store('auth-lkg-config.json')],
  ['auth.ts::auth-session.bin', store('auth-session.bin')],
  ['auth.ts::managed-config.json', store('managed-config.json')],
  ['auth.ts::msal-cache.bin', store('msal-cache.bin')],
  ['boot-sentinel.ts::boot-incomplete.json', store('boot-incomplete.json')],
  ['boot-sentinel.ts::run-alive.json', skip('run liveness state, no content')],
  ['boot-sentinel.ts::run-state.json', skip('run state, no content')],
  ['mac-helper.ts::run-alive.json', skip('run liveness state, no content')],
  ['mac-helper.ts::package.json', skip(MANIFEST)],
  ['cli-autoselect-wiring.ts::cli-autoselect.json', store('cli-autoselect.json')],
  ['cli-connect.ts::auth.json', skip('a home login file; existence only, never opened')],
  ['cli-connect.ts::oauth_creds.json', skip('a home login file; existence only, never opened')],
  ['cli-extra-adapters.ts::oauth_creds.json', skip('a home login file; existence only, never opened')],
  ['cli-installer.ts::current.json', skip(MANIFEST)],
  ['cli-installer.ts::package.json', skip(MANIFEST)],
  ['cli-installer-pinned-deps.ts::npm-shrinkwrap.json', skip(MANIFEST)],
  ['cli-installer-pinned-deps.ts::package.json', skip(MANIFEST)],
  ['credential-clearers.ts::key-bidstack.bin', skip(CREDENTIAL)],
  ['credential-clearers.ts::key-mcp-plane-refresh.bin', skip(CREDENTIAL)],
  ['mcp/mcpSecrets.ts::key-bidstack.bin', skip(CREDENTIAL)],
  ['mcp/mcpSecrets.ts::key-mcp-${connectionId}-client.bin', skip(CREDENTIAL)],
  ['mcp/mcpSecrets.ts::key-mcp-${connectionId}-refresh.bin', skip(CREDENTIAL)],
  ['mcp/mcpSecrets.ts::key-mcp-${connectionId}.bin', skip(CREDENTIAL)],
  ['secrets.ts::secret-key.bin', skip(CREDENTIAL)],
  ['secrets.ts::auth-session.bin', store('auth-session.bin')],
  ['store.ts::dust-refresh.bin', skip(CREDENTIAL)],
  ['store.ts::key-soniox.bin', skip(CREDENTIAL)],
  ['store.ts::key-${provider}.bin', skip(CREDENTIAL)],
  ['store.ts::managed-config.json', store('managed-config.json')],
  ['store.ts::settings.json', store('settings.json')],
  ['embedded-operator-enroll.ts::enroll.json', skip(RESOURCE)],
  ['license-lease-key.ts::pubkey.json', skip(RESOURCE)],
  ['operator-skill-key.ts::pubkey.json', skip(RESOURCE)],
  ['features/connectors/account-store.ts::${scopeKey}.json', store('connector-accounts')],
  ['features/custom-mcp/custom-mcp-bootstrap.ts::managed-config.json', store('managed-config.json')],
  ['features/custom-mcp/registry.ts::${scopeKey}.json', store('custom-mcp')],
  ['features/live-coach/consent-store.ts::${partitionId}.bin', store('live-coach')],
  ['features/live-coach/brief-cache-store.ts::${partitionId}.bin', store('live-coach-brief')],
  ['features/answer-cache/general-answer-cache-store.ts::${partitionId}.bin', store('general-answer-cache')],
  [
    'lifecycle/removed-store-drop.ts::m365-research.json',
    skip('removed Microsoft 365 research state, deleted on load')
  ],
  ['lifecycle/removed-store-drop.ts::handoff-nonces.json', skip('removed link-handoff nonce file, deleted on load')],
  ['lifecycle/removed-store-drop.ts::key-mcp-clickup.bin', skip(CREDENTIAL)],
  ['lifecycle/removed-store-drop.ts::key-mcp-clickup-refresh.bin', skip(CREDENTIAL)],
  ['lifecycle/removed-store-drop.ts::key-mcp-clickup-client.bin', skip(CREDENTIAL)],
  ['lifecycle/removed-store-drop.ts::key-mcp-plane.bin', skip(CREDENTIAL)],
  ['lifecycle/removed-store-drop.ts::key-mcp-plane-refresh.bin', skip(CREDENTIAL)],
  ['lifecycle/removed-store-drop.ts::key-mcp-plane-client.bin', skip(CREDENTIAL)],
  [
    'features/data-rights/data-export.ts::manifest.json',
    skip('the manifest of an export written to the folder the owner picks')
  ],
  ['features/data-rights/receipt-log.ts::erasure-receipts.jsonl', store('data-rights')],
  ['features/data-rights/person-erasure.ts::person-erasure-receipts.jsonl', store('data-rights')],
  ['features/dictation/dictation-dictionary.ts::${partition}.dd1', store('dictation-memory')],
  ['features/dictation/dictation-history.ts::${partition}.dh1', store('dictation-memory')],
  ['features/dictation/dictation-journal.ts::${id}.dj1', store('dictation-memory')],
  ['features/dictation/clip-recovery.ts::.active.json', store('dictation-recovery')],
  ['features/dictation/clip-recovery.ts::.clip.json', store('dictation-recovery')],
  ['features/dictation/voice-insights.ts::voice-insights.json', store('dictation-insights')],
  ['features/user-memory/user-memory-store.ts::${partition}.um1', store('user-memory')],
  ['features/export/diagnostics-bundle.ts::boot-incomplete.json', store('boot-incomplete.json')],
  [
    'features/export/diagnostics-bundle.ts::MANIFEST.txt',
    skip('a file inside the support bundle the owner previews and exports')
  ],
  ['features/export/diagnostics-bundle.ts::upgrade-receipts.jsonl', store('upgrade-receipts.jsonl')],
  ['features/history-merge/ask-attachments.ts::ask-attachment-names.json', store('conversations')],
  ['features/meetings/main-save-receipts.ts::receipts.v1.json', store('transcript-receipts')],
  ['features/context-grants/snapshot-io.ts::${id}.sealed', store('context-snapshots')],
  ['features/meetings/live-meeting-journal.ts::meeting-journal', store('meeting-journal')],
  ['infra/storage/meeting-journal-purge.ts::meeting-journal', store('meeting-journal')],
  ['features/meetings/meeting-audio-spool.ts::meeting-audio', store('meeting-audio')],
  ['features/meetings/meeting-audio-spool.ts::manifest.json', store('meeting-audio')],
  [
    'infra/storage/paths.ts::.copied-legacy-asktoto-meetings',
    skip('a content-free marker that the legacy meetings copy-forward ran')
  ],
  ['profile-recovery-files.ts::auth-configured.flag', store('auth-configured.flag')],
  ['profile-recovery-files.ts::auth-session.bin', store('auth-session.bin')],
  ['profile-recovery-files.ts::settings.json', store('settings.json')],
  ['profile-recovery-files.ts::voice-memos.json', store('voice-memos.json')],
  ['removed-cloudflare-key.ts::key-cloudflare.bin', skip(CREDENTIAL)],
  ['selftest.ts::managed-config.json', store('managed-config.json')],
  ['selftest.ts::settings.json', store('settings.json')],
  ['graphify.ts::graph.json', store('graph')],
  ['import-job-store.ts::summary-only-hold-all.json', store('import-jobs')],
  ['import-job-store.ts::job-${jobId}.hold.json', store('import-jobs')],
  ['import-job-store.ts::job-${jobId}.json', store('import-jobs')],
  ['index.ts::act1-dom.json', store('logs')],
  ['index.ts::cli-limits.json', store('cli-limits.json')],
  ['index.ts::export-receipts.jsonl', store('export-receipts.jsonl')],
  ['index.ts::settings.json', store('settings.json')],
  ['index.ts::smoke-park-state.json', store('smoke-park-state.json')],
  ['infra/observability/responsiveness-recorder.ts::responsiveness-report.json', store('logs')],
  ['infra/observability/upgrade-receipts.ts::upgrade-receipts.jsonl', store('upgrade-receipts.jsonl')],
  ['infra/observability/run-observability.ts::upgrade-receipts.jsonl', store('upgrade-receipts.jsonl')],
  [
    'infra/observability/stall-bundle.ts::${capture.bootId}.${capture.capturedAtMs}.${capture.stalledMs}.txt',
    store('diagnostics')
  ],
  ['infra/process/registry.ts::sidecars-${sessionId}.json', store('run')],
  ['infra/process/supervisor.ts::package.json', skip(MANIFEST)],
  ['license/install.ts::identity.json', store('identity.json')],
  ['license/secret-store.ts::license-cache.bin', store('license-cache.bin')],
  ['license.ts::machine-id.txt', store('machine-id.txt')],
  ['lifecycle/assistants-wiring.ts::${partitionId}.bin', store('assistants')],
  ['lifecycle/conversations-wiring.ts::${name}.bin', store('conversations')],
  ['lifecycle/conversations-wiring.ts::${partition}.bin', store('conversations')],
  ['lifecycle/onboarding-interview-wiring.ts::${partitionId}.bin', store('onboarding')],
  ['llm/local-runtime.ts::package.json', skip(MANIFEST)],
  ['logger.ts::audit.log', store('logs')],
  ['logger.ts::main.log', store('logs')],
  ['metrics.ts::audit.log', store('logs')],
  ['lifecycle/mcp-push-queue-runtime.ts::mcp-push-queue.json', store('mcp-push-queue.json')],
  ['memory-partition/erasure-fence.ts::erasures.v1.json', store('identity')],
  ['memory-partition/partition-ledger.ts::memory-partitions.v1.json', store('identity')],
  ['mode-skills.ts::lock.json', skip(MANIFEST)],
  ['mode-skills.ts::package.json', skip(MANIFEST)],
  ['model-policy-client.ts::model-policy-cache.json', store('model-policy-cache.json')],
  ['brain-policy-client.ts::brain-policy-cache.json', store('brain-policy-cache.json')],
  ['operator-enrollment-runtime.ts::managed-config.json', store('managed-config.json')],
  ['operator-queue.ts::operator-queue.json', store('operator-queue.json')],
  ['speaker-id.ts::voiceprints.bin', store('voiceprints.bin')],
  ['speaker-id.ts::voiceprints.json', store('voiceprints.json')],
  ['speaker-model-ensure.ts::package.json', skip(MANIFEST)],
  ['speaker-segmentation-ensure.ts::package.json', skip(MANIFEST)],
  ['speech-desktop-boundary.ts::managed-config.json', store('managed-config.json')],
  ['speech-pack-bootstrap.ts::component-offload-receipts.json', store('component-offload-receipts.json')],
  ['tasks/desktop-action-task-runtime.ts::desktop-action-acks.json', store('desktop-action-acks.json')],
  ['tasks/desktop-action-task-runtime.ts::desktop-action-tasks.bin', store('desktop-action-tasks.bin')],
  ['teams-meeting-notice.ts::teams-notice-told.json', store('teams-notice-told.json')],
  ['teams-meeting-presence.ts::teams-presence-active.json', store('teams-presence-active.json')],
  ['teams-transcript-sync.ts::teams-transcripts-synced.json', store('teams-transcripts-synced.json')],
  ['time-saved-log.ts::time-saved.jsonl', store('time-saved.jsonl')],
  [
    'lifecycle/startup-reason.ts::metis-startup-reason.json',
    skip(
      'content-free startup quit codes in the OS temp dir (outside userData, no personal data); overwritten per launch and cleared by the OS temp cleanup'
    )
  ],
  ['update/update-receipt.ts::update-receipt.json', store('update-receipt.json')],
  ['voice/safe-targets.ts::con.txt', skip('a reserved device name tested against, not a file written')],
  ['voice/safe-targets.ts::${stem}.txt', skip('a note the owner asked for, written to their Documents folder')],
  ['win-security.ts::managed-config.json', store('managed-config.json')],
  [
    'features/feedback/crash-offer.ts::feedback-crash-ack.json',
    skip('content-free timestamp of a dismissed crash offer, no report text')
  ],
  ['features/feedback/outbox.ts::${id}.bin', store('feedback-outbox')],
  ['features/feedback/outbox.ts::${item.payload.reportId}.bin', store('feedback-outbox')],
  ['features/feedback/outbox.ts::feedback-outbox', store('feedback-outbox')],
  ['features/feedback/ticket-email-dispatch.ts::${ticketId}.json', store('feedback-tickets')],
  ['features/feedback/ticket-email-dispatch.ts::feedback-tickets', store('feedback-tickets')],
  [
    'features/feedback/ticket-email-dispatch.ts::ticket.json',
    skip('an exported ticket file written to the user Downloads bundle and email draft')
  ],
  [
    'features/feedback/ticket-email-dispatch.ts::report.json',
    skip('an exported redacted report written to the user Downloads bundle')
  ],
  [
    'features/feedback/ticket-email-dispatch.ts::diagnostics.log',
    skip('an exported redacted diagnostics log written to the user Downloads bundle')
  ],
  [
    'features/feedback/ticket-email-dispatch.ts::Metis-Diagnostics-${ticketId}.log',
    skip('an exported redacted diagnostics log attached to the email draft in Downloads')
  ],
  ['ipc/feedback-ipc.ts::report.json', skip('a member name inside the in-memory feedback archive, not a file on disk')],
  [
    'features/import/external-history-importer.ts::meeting_saved_chat.txt',
    skip('read-only Zoom chat export file selected by the user during import, not a Métis store')
  ],
  ['features/live-coach/coach-dreaming.ts::coach-dreaming.json', store('coach-dreaming.json')],
  [
    'features/local-mcp/mcp-client-installer.ts::.claude.json',
    skip('external Claude Code MCP config file outside Métis userData')
  ],
  [
    'features/local-mcp/mcp-client-installer.ts::mcp.json',
    skip('external AI client MCP config file outside Métis userData')
  ],
  [
    'features/local-mcp/mcp-client-installer.ts::mcp_config.json',
    skip('external AI client MCP config file outside Métis userData')
  ],
  [
    'features/local-mcp/mcp-client-installer.ts::claude_desktop_config.json',
    skip('external Claude Desktop MCP config file outside Métis userData')
  ],
  [
    'features/local-mcp/mcp-client-installer.ts::settings.json',
    skip('external AI client settings file outside Métis userData')
  ],
  ['lifecycle/next-wave-wiring.ts::webhooks.json', store('webhooks.json')],
  ['lifecycle/next-wave-wiring.ts::webhook-secrets.json', store('webhook-secrets.json')],
  ['lifecycle/next-wave-wiring.ts::voice-routes.json', store('voice-routes.json')],
  ['lifecycle/next-wave-wiring.ts::meeting-detection.json', store('meeting-detection.json')],
  ['lifecycle/next-wave-wiring.ts::imported-hashes.json', store('imported-hashes.json')],
  ['lifecycle/next-wave-wiring.ts::webhook-outbox.json', store('webhook-outbox.json')],
  ['lifecycle/next-wave-wiring.ts::recap-templates.json', store('recap-templates.json')],
  ['lifecycle/next-wave-wiring.ts::auto-filing-rules.json', store('auto-filing-rules.json')],
  ['lifecycle/next-wave-wiring.ts::voice-memos.json', store('voice-memos.json')],
  ['features/meetings/recap-templates.ts::recap-template-choice.json', store('metis-workflows')],
  ['lifecycle/speech-speed-wiring.ts::speech-speed.json', store('speech-speed.json')],
  ['lifecycle/speech-models-wiring.ts::speech-speed.json', store('speech-speed.json')],
  ['update/update-receipt.ts::update-failed-version.json', store('update-failed-version.json')],
  ['features/answer-cache/general-answer-cache-store.ts::${mine}.bin', store('general-answer-cache')],
  ['features/data-rights/erasers.ts::unsaved-meetings', store('unsaved-meetings')],
  ['account-stores.ts::receipts.v1.json', store('transcript-receipts')],
  ['account-stores.ts::manifest.json', store('meeting-audio')],
  ['features/export/diagnostics-zip.ts::README.txt', skip('a file inside the diagnostics ZIP the owner exports')],
  ['features/export/diagnostics-zip.ts::main.log', skip('a file inside the diagnostics ZIP the owner exports')],
  ['features/export/diagnostics-zip.ts::audit.log', skip('a file inside the diagnostics ZIP the owner exports')]
])

/** The review of one hit, or undefined when none exists (the tests then fail with the hit's key). */
export function reviewOf(hit: PersistedHit): NameReview | undefined {
  for (const [prefix, reason] of SKIPPED_MODULE_PREFIXES) {
    if (hit.module === prefix || (prefix.endsWith('/') && hit.module.startsWith(prefix))) return { skip: reason }
  }
  return PERSISTED_NAME_REVIEW.get(`${hit.module}::${hit.name}`)
}

export const hitKey = (hit: PersistedHit): string => `${hit.module}::${hit.name}`

/**
 * An installation used without a sign-in, then set up with one: the first account takes over what was made there.
 * The authority, the partitions, the stores and the sealing are the real ones, over files in a temporary folder.
 */
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({
  status: { signedIn: false, configured: false, enforced: false } as {
    signedIn: boolean
    configured: boolean
    enforced: boolean
    email?: string
  },
  generation: 1
}))
vi.mock('electron')
vi.mock('../auth', () => ({
  authStatus: () => auth.status,
  authSessionGeneration: () => auth.generation,
  authTenantId: () => (auth.status.signedIn ? 'synthetic-tenant' : null)
}))

import { app } from 'electron'
import { ownerCommand } from '@shared/context-authority'
import { eraseAccountStore } from '../account-stores'
import { connectorAccountScopeKey } from '../features/connectors/account-ref'
import { createCustomMcpRegistry, createFileCustomMcpStore } from '../features/custom-mcp/registry'
import { createMeetingAudioSpool, type SpoolKeyCustody } from '../features/meetings/meeting-audio-spool'
import { appendRecoveredTranscript } from '../features/meetings/recovered-audio-journal'
import { createCoachConsent } from '../features/live-coach/consent-store'
import { createInterviewService } from '../features/onboarding/interview-service'
import { createInterviewStore } from '../features/onboarding/interview-store'
import { fileLedgerIo } from '../memory-partition/partition-ledger'
import { bootMemoryPartitions } from '../memory-partition/boot'
import { configureMemoryPartitions } from '../memory-partition/memory-access'
import { decryptSecret, encryptSecret, resetSecretKeyCache } from '../secrets'
import { DesktopActionTaskRecovery } from '../tasks/desktop-action-task-recovery'
import type { TaskRecord } from '../tasks/task-contract'
import { bootstrapAssistants } from './assistants-wiring'
import { bootstrapConversations } from './conversations-wiring'
import { createMainOwnerSessionAuthority } from './owner-session-authority'
import { ownerPartitionScope } from './owner-partition-scope'

const FIRST = 'first@example.com'
const SECOND = 'second@example.com'
const STARTED = 1_800_000_000_000
const MEETING_KEY = String(STARTED)

let userData: string

beforeEach(() => {
  userData = realpathSync(mkdtempSync(join(tmpdir(), 'synthetic-first-sign-in-')))
  process.env.ASKTOTO_LOCAL_KEYSTORE = '1'
  vi.mocked(app.getPath).mockImplementation(() => userData)
  resetSecretKeyCache()
  signedOutWithoutSignIn()
})

afterEach(() => {
  configureMemoryPartitions(null)
  delete process.env.ASKTOTO_LOCAL_KEYSTORE
  rmSync(userData, { recursive: true, force: true })
})

function signedOutWithoutSignIn(): void {
  auth.status = { signedIn: false, configured: false, enforced: false }
  auth.generation += 1
}

function signedIn(email: string): void {
  auth.status = { signedIn: true, configured: true, enforced: true, email }
  auth.generation += 1
}

const io = (folder: string) => ({
  async read(partitionId: string): Promise<Buffer | null> {
    return readFile(join(userData, folder, `${partitionId}.bin`)).catch(() => null)
  },
  async write(partitionId: string, data: Buffer): Promise<void> {
    await mkdir(join(userData, folder), { recursive: true })
    await writeFile(join(userData, folder, `${partitionId}.bin`), data)
  }
})

/** One start of the app as whoever `auth` says: everything is built anew over the files that are there. */
async function start() {
  const owner = createMainOwnerSessionAuthority(() => 0)
  // The per-install salt loads in the background.
  await vi.waitFor(() => expect(owner.currentOwnerKey()).not.toBeNull(), { timeout: 15_000 })
  const partitions = bootMemoryPartitions({
    ownerSession: owner,
    authGeneration: () => auth.generation,
    signedIn: () => auth.status.signedIn,
    unsignedAllowed: () => !auth.status.configured,
    ledger: fileLedgerIo(userData),
    legacyOwnerHint: async () => null,
    audit: () => undefined,
    onPartitionChange: () => undefined
  })
  await partitions.activate()
  const ipc = { ipcMain: { handle: vi.fn() }, authorizeSender: vi.fn(), requireAuth: () => false }
  const codec = { seal: encryptSecret, open: decryptSecret }
  const assistants = bootstrapAssistants({
    ...ipc,
    ...codec,
    ownerSession: owner,
    userDataPath: () => userData,
    customModes: () => [],
    meetings: async () => [],
    audit: () => undefined,
    onPartitionChange: () => () => undefined
  })
  const { service: chats, workspace } = bootstrapConversations({
    ...ipc,
    ...codec,
    ownerSession: owner,
    userDataPath: () => userData,
    assistants,
    meetings: async () => [],
    remote: () => ({ epoch: 1, active: false, ttlMs: 7_200_000 }),
    audit: () => undefined,
    saveEnabled: () => true
  })
  const consent = createCoachConsent(userData, owner, codec)
  const interview = createInterviewStore({
    io: io('onboarding'),
    ...codec,
    scope: ownerPartitionScope({ ownerSession: owner })
  })
  const setup = createInterviewService({
    store: interview,
    scope: ownerPartitionScope({ ownerSession: owner }),
    assistants,
    now: () => STARTED
  })
  return { owner, partitions, assistants, chats, workspace, consent, interview, setup }
}
type App = Awaited<ReturnType<typeof start>>

const ok = <T extends { ok: boolean }>(result: T): Extract<T, { ok: true }> => {
  if (!result.ok) throw new Error(`refused: ${JSON.stringify(result)}`)
  return result as Extract<T, { ok: true }>
}

async function addAssistant(running: App, name: string) {
  const proposed = ok(
    await running.assistants.propose(ownerCommand('user-typed', 'assistant proposal'), [
      { name, base: 'general', instructions: 'brief' }
    ])
  )
  ok(await running.assistants.confirm({ proposalId: proposed.proposalId, previewHash: proposed.previewHash }))
}

const ownNames = async (running: App): Promise<string[]> =>
  ok(await running.assistants.list())
    .assistants.filter((a) => !a.system)
    .map((a) => a.name)

async function say(running: App, id: string, runId: string, text: string) {
  ok(
    await running.chats.append({
      conversationId: id,
      assistantId: 'sys-general',
      runId,
      turns: [{ role: 'user', text }]
    })
  )
}

const said = async (running: App, id: string): Promise<string[]> =>
  ok(await running.chats.history({ conversationId: id, limit: 50 })).turns.map((t) => t.text)

/** A chat with a turn, a draft and a selection, an assistant, a consent and a started interview. */
async function make(running: App): Promise<string> {
  const id = ok(await running.chats.open({ assistantId: 'sys-general' })).conversation.id
  await say(running, id, 'r1', 'made here')
  ok(await running.chats.draftSet({ conversationId: id, text: 'half typed' }))
  ok(await running.workspace.select({ conversationId: id }))
  await addAssistant(running, 'Helper')
  expect(await running.consent.set(MEETING_KEY, 'accepted')).toBe(true)
  ok(
    await running.interview.transact((view) => ({
      commit: true,
      next: { ...view, interview: { ...view.interview, step: 1 } },
      value: null
    }))
  )
  return id
}

async function expectKept(running: App, id: string, turns: string[]): Promise<void> {
  expect(ok(await running.chats.list()).conversations.map((c) => c.id)).toEqual([id])
  expect(await said(running, id)).toEqual(turns)
  expect(ok(await running.chats.draftGet({ conversationId: id })).text).toBe('half typed')
  expect(ok(await running.workspace.get()).selectedConversationId).toBe(id)
  expect(await ownNames(running)).toEqual(['Helper'])
  expect(await running.consent.get(MEETING_KEY)).toBe('accepted')
  const interview = ok(await running.interview.transact((view) => ({ commit: false, value: view.interview })))
  expect(interview.value.step).toBe(1)
}

/** Every sealed file under the data folder, opened: path and plain text. */
function sealed(dir = userData): Array<{ path: string; plain: string }> {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sealed(path)
    return path.endsWith('.bin') && !path.endsWith('secret-key.bin')
      ? [{ path, plain: decryptSecret(readFileSync(path)) }]
      : []
  })
}

describe('the first account after a time without a sign-in', () => {
  it('opens what was made without one, writes it on as its own, and has it after a restart', async () => {
    const before = await start()
    const localKey = before.owner.currentOwnerKey() as string
    const id = await make(before)

    signedIn(FIRST)
    const first = await start()
    await expectKept(first, id, ['made here'])
    await say(first, id, 'r2', 'after the sign-in')
    ok(await first.chats.draftSet({ conversationId: id, text: 'half typed' }))
    ok(await first.workspace.select({ conversationId: null }))
    ok(await first.workspace.select({ conversationId: id }))
    const [helper] = ok(await first.assistants.list()).assistants.filter((a) => !a.system)
    ok(
      await first.assistants.update({
        assistantId: helper.assistantId,
        expectedRevision: helper.revision,
        instructions: 'shorter'
      })
    )
    expect(await first.consent.set(MEETING_KEY, 'accepted')).toBe(true)
    ok(await first.interview.transact((view) => ({ commit: true, next: view, value: null })))

    await expectKept(await start(), id, ['made here', 'after the sign-in'])
    // Written again, so stored under the account's keys: the documents and the records inside them.
    const rewritten = sealed()
    // Chat index, turns, workspace, assistants, consent, interview.
    expect(rewritten.length).toBeGreaterThanOrEqual(6)
    for (const file of rewritten) expect(file.plain, file.path).not.toContain(localKey)
  })

  it('finds an assistant made without a sign-in again when the same set-up is confirmed, and counts it once', async () => {
    const drafts = ['Helper', 'Second', 'Third'].map((name, i) => ({
      name,
      base: 'general' as const,
      instructions: 'brief',
      include: i === 0
    }))
    const setUp = async (running: App): Promise<number> => {
      const proposed = ok(await running.setup.propose({ drafts }))
      const request = { proposalId: proposed.proposalId, previewHash: proposed.previewHash }
      return ok(await running.setup.confirm(request)).createdCount
    }
    expect(await setUp(await start())).toBe(1)

    signedIn(FIRST)
    const first = await start()
    expect(await setUp(first)).toBe(0)
    expect(await ownNames(first)).toEqual(['Helper'])
    expect(ok(await first.setup.load()).meter).toMatchObject({ assistantsCreated: 1, interviewsCompleted: 1 })
  })

  it('leaves it to no other account and to nobody signed out', async () => {
    const id = await make(await start())
    signedIn(FIRST)
    await expectKept(await start(), id, ['made here'])

    signedIn(SECOND)
    const second = await start()
    expect(ok(await second.chats.list()).conversations).toEqual([])
    expect(await ownNames(second)).toEqual([])
    expect(await second.consent.get(MEETING_KEY)).toBe('unset')

    // The sign-in setting is taken away again: the data has an owner now, so this person gets nothing.
    signedOutWithoutSignIn()
    expect(await (await start()).chats.list()).toEqual({ ok: false, reason: 'signed-out' })

    signedIn(FIRST)
    await expectKept(await start(), id, ['made here'])
  })

  it("refuses another signed-in account's document and leaves it byte for byte", async () => {
    signedIn(SECOND)
    await make(await start())
    rmSync(join(userData, 'identity', 'memory-partitions.v1.json'))
    const files = sealed().map((f) => f.path)
    const digests = () => files.map((path) => createHash('sha256').update(readFileSync(path)).digest('hex'))
    const before = digests()

    signedIn(FIRST)
    const first = await start()
    expect(await first.chats.list()).toEqual({ ok: false, reason: 'unavailable' })
    expect(await first.chats.open({ assistantId: 'sys-general' })).toEqual({ ok: false, reason: 'unavailable' })
    expect(await first.assistants.list()).toEqual({ ok: false, reason: 'unavailable' })
    expect(await first.consent.set(MEETING_KEY, 'refused')).toBe(false)
    expect(digests()).toEqual(before)
  })
})

const audioKeys: SpoolKeyCustody = {
  generate: () => randomBytes(32),
  wrap: (key) => ({ ok: true, wrapped: key.toString('base64') }),
  unwrap: (wrapped) => ({ ok: true, key: Buffer.from(wrapped, 'base64'), keychainRecovery: false }),
  writeFile: async (path, wrapped) => {
    writeFileSync(path, wrapped)
    return { ok: true }
  },
  readFile: async (path) => {
    try {
      return { ok: true, wrapped: readFileSync(path, 'utf8') }
    } catch {
      return { ok: false, reason: 'missing' }
    }
  }
}

const journals = (): string[] => readdirSync(join(userData, 'meeting-journal'))
const recover = (running: App, text: string, t: number) =>
  appendRecoveredTranscript({
    userDataPath: userData,
    ownerKey: running.owner.currentOwnerKey(),
    startedAt: STARTED,
    lines: [{ speaker: 'you', text, t }],
    keys: audioKeys
  })

describe('what else the first account takes over', () => {
  it('its own tool servers, which the next account does not see', async () => {
    const registryOf = (running: App) =>
      createCustomMcpRegistry({
        currentScope: () => ({
          ownerKey: running.owner.currentOwnerKey() as string,
          tenantKey: running.owner.currentTenantKey() as string
        }),
        store: createFileCustomMcpStore(() => userData),
        clearSecret: () => undefined
      })
    const made = await registryOf(await start()).create({
      label: 'Docs',
      transport: { kind: 'https', url: 'https://mcp.example.com/mcp' },
      auth: { type: 'none' },
      state: 'draft',
      health: 'unknown',
      tools: [],
      allowedTools: [],
      catalogRevision: 0,
      toolsFingerprint: '',
      policyDigest: ''
    })
    expect(made.ok).toBe(true)

    signedIn(FIRST)
    expect((await registryOf(await start()).list()).map((r) => r.label)).toEqual(['Docs'])
    signedIn(SECOND)
    expect(await registryOf(await start()).list()).toEqual([])
  })

  it('tool servers made without a sign-in, for an account that already has its own list', async () => {
    const store = createFileCustomMcpStore(() => userData)
    const scopeOf = (running: App) => ({
      ownerKey: running.owner.currentOwnerKey() as string,
      tenantKey: running.owner.currentTenantKey() as string
    })
    const registryOf = (running: App) =>
      createCustomMcpRegistry({ currentScope: () => scopeOf(running), store, clearSecret: () => undefined })
    const add = (running: App, label: string) =>
      registryOf(running).create({
        label,
        transport: { kind: 'https', url: 'https://mcp.example.com/mcp' },
        auth: { type: 'none' },
        state: 'draft',
        health: 'unknown',
        tools: [],
        allowedTools: [],
        catalogRevision: 0,
        toolsFingerprint: '',
        policyDigest: ''
      })
    const labels = async (running: App): Promise<string[]> => (await registryOf(running).list()).map((r) => r.label)
    expect((await add(await start(), 'Docs')).ok).toBe(true)

    // The account saved a list of its own before it took anything over (here: one it has emptied again).
    signedIn(FIRST)
    const first = await start()
    await store.save(connectorAccountScopeKey(scopeOf(first)), { registrations: [] })
    expect(await labels(first)).toEqual(['Docs'])
    expect((await add(first, 'Later')).ok).toBe(true)
    expect(await labels(await start())).toEqual(['Docs', 'Later'])

    // Removed, it does not come back from the list made without a sign-in.
    const [docs] = await registryOf(first).list()
    expect(await registryOf(first).remove(docs.id)).toBe(true)
    expect(await labels(await start())).toEqual(['Later'])
  })

  it('temporary meeting audio recorded without a sign-in', async () => {
    const spoolOf = (running: Pick<App, 'owner'>) =>
      createMeetingAudioSpool({
        userDataPath: () => userData,
        enabled: () => true,
        currentOwnerKey: () => running.owner.currentOwnerKey(),
        keys: audioKeys,
        audit: () => undefined,
        now: () => STARTED
      })
    const recording = spoolOf(await start())
    expect(await recording.begin(STARTED)).toBe(true)
    expect(await recording.append(STARTED, 'you', STARTED, new Int16Array(1600))).toBe(true)

    // The launch after the sign-in is set up: nobody is signed in yet, so the audio is nobody's to recover.
    auth.status = { signedIn: false, configured: true, enforced: true }
    auth.generation += 1
    const nobody = createMainOwnerSessionAuthority(() => 0)
    expect(nobody.currentOwnerKey()).toBeNull()
    expect(await spoolOf({ owner: nobody }).sweep({ previousProcess: true })).toBe(0)

    signedIn(FIRST)
    const first = spoolOf(await start())
    // The periodic clean-up of that run must not take for a leftover what no launch could recover for this account.
    expect(await first.sweep()).toBe(0)
    expect(await first.abandoned([])).toEqual([{ startedAt: STARTED, state: 'recording' }])
    signedIn(SECOND)
    expect(await spoolOf(await start()).abandoned([])).toEqual([])
  })

  it('a live journal, which stays one journal and is erased with its data', async () => {
    expect(await recover(await start(), 'one', 1)).toBe(true)

    signedIn(FIRST)
    expect(await recover(await start(), 'two', 2)).toBe(true)
    expect(journals()).toHaveLength(1)

    signedIn(SECOND)
    await start()
    expect((await eraseAccountStore('meeting-journal', userData)).failed).toBe(false)
    expect(journals()).toHaveLength(1)

    signedIn(FIRST)
    await start()
    expect((await eraseAccountStore('meeting-journal', userData)).failed).toBe(false)
    expect(statSync(join(userData, 'meeting-journal'), { throwIfNoEntry: false })).toBeUndefined()
  })

  it('the notice of an action whose outcome is unknown', async () => {
    const before = await start()
    const madeBefore = {
      ownerKey: before.owner.currentOwnerKey() as string,
      tenantKey: before.owner.currentTenantKey() as string
    }
    const task = {
      taskId: 'synthetic-task',
      effectOutcome: 'uncertain',
      recoveryOwner: madeBefore,
      scope: { capabilities: ['open-app'] }
    } as unknown as TaskRecord
    const noticesFor = async (running: App) =>
      new DesktopActionTaskRecovery({
        currentPrincipal: () => ({
          ownerKey: running.owner.currentOwnerKey() as string,
          tenantKey: running.owner.currentTenantKey() as string
        }),
        authSessionGeneration: () => auth.generation,
        withLock: (run) => run(),
        tasks: () => [task],
        loaded: () => true
      }).takeRecoveryNotices()

    signedIn(FIRST)
    expect((await noticesFor(await start())).map((n) => n.taskId)).toEqual(['synthetic-task'])
    signedIn(SECOND)
    expect(await noticesFor(await start())).toEqual([])
  })
})

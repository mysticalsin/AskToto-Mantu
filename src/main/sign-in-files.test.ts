import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'

vi.mock('electron')
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, readFileSync: vi.fn(actual.readFileSync), existsSync: vi.fn(actual.existsSync) }
})
/** What the machine policy on the disk says. */
const machine = vi.hoisted(() => ({ text: null as string | null }))
vi.mock('./win-security', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./win-security')>()),
  readTrustedAdminManaged: vi.fn(),
  readMachinePolicy: vi.fn(),
  lookAtMachinePolicy: vi.fn()
}))

const TENANT = '00000000-0000-4000-8000-00000000c0de'
const policyNow = (): { text: string | null; state: 'absent' | 'present' } => ({
  text: machine.text,
  state: machine.text === null ? 'absent' : 'present'
})
/** A background look that has its answer has put it in place by the next turn of the event loop. */
const landed = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
const ENV = [
  'AZURE_CLIENT_ID',
  'AZURE_TENANT_ID',
  'ASKTOTO_ALLOWED_DOMAIN',
  'ASKTOTO_REQUIRE_AUTH',
  'ASKTOTO_ALLOW_NO_SSO'
]

describe('the files behind the sign-in question', () => {
  let userData: string
  let clock: number

  beforeEach(async () => {
    vi.resetModules()
    for (const key of ENV) delete process.env[key]
    userData = mkdtempSync(join(tmpdir(), 'metis-sign-in-files-'))
    const { app } = await import('electron')
    vi.mocked(app.getPath).mockImplementation((name: string) => (name === 'userData' ? userData : join(userData, name)))
    clock = 5_000
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const security = await import('./win-security')
    machine.text = null
    vi.mocked(security.readTrustedAdminManaged)
      .mockReset()
      .mockImplementation(() => machine.text)
    vi.mocked(security.readMachinePolicy).mockReset().mockImplementation(policyNow)
    vi.mocked(security.lookAtMachinePolicy)
      .mockReset()
      .mockImplementation(async () => policyNow())
  })
  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(userData, { recursive: true, force: true })
  })

  /** How often each file was looked at since the last call. */
  async function looks(): Promise<{ admin: number; user: number; sticky: number }> {
    const { existsSync, readFileSync } = await import('node:fs')
    const { readTrustedAdminManaged, readMachinePolicy, lookAtMachinePolicy } = await import('./win-security')
    const policyReads = [readTrustedAdminManaged, readMachinePolicy, lookAtMachinePolicy] as unknown as Mock[]
    const of = (mock: unknown, file: string): number =>
      vi.mocked(mock as (path: string) => unknown).mock.calls.filter(([path]) => String(path).endsWith(file)).length
    const seen = {
      admin: policyReads.reduce((sum, read) => sum + read.mock.calls.length, 0),
      user: of(readFileSync, 'managed-config.json'),
      sticky: of(existsSync, 'auth-configured.flag')
    }
    for (const mock of [existsSync, readFileSync]) vi.mocked(mock as () => unknown).mockClear()
    for (const read of policyReads) read.mockClear()
    return seen
  }

  async function signedInApp() {
    const { encryptSecret } = await import('./secrets')
    const session = { email: 'person@example.com', domain: 'example.com', tid: TENANT, at: Date.now() }
    writeFileSync(join(userData, 'auth-session.bin'), encryptSecret(JSON.stringify(session)))
    writeFileSync(join(userData, 'auth-configured.flag'), '1')
    writeFileSync(
      join(userData, 'auth-lkg-config.json'),
      JSON.stringify({ clientId: 'client-id', tenantId: TENANT, allowedDomain: 'example.com' })
    )
    return import('./auth')
  }

  it('looks at each file once for a second of questions in the running app', async () => {
    const { answerFromMemory } = await import('./infra/storage/known-files')
    const auth = await signedInApp()
    expect(auth.requireAuth()).toBe(true)
    await looks()
    for (let asked = 0; asked < 100; asked += 1) expect(auth.requireAuth()).toBe(true)
    const before = await looks()
    expect(Math.min(before.admin, before.user, before.sticky)).toBeGreaterThanOrEqual(100)

    answerFromMemory()
    for (let asked = 0; asked < 100; asked += 1) {
      expect(auth.requireAuth()).toBe(true)
      clock += 9
    }
    expect(await looks()).toEqual({ admin: 1, user: 1, sticky: 1 })
  })

  it('a machine policy that arrives counts once the look after that second has landed, and so does its removal', async () => {
    const { answerFromMemory } = await import('./infra/storage/known-files')
    const { requireAuth } = await import('./auth')
    answerFromMemory()
    expect(requireAuth()).toBe(true)
    machine.text = '{"requireAuth":true}'
    clock += 999
    expect(requireAuth()).toBe(true)
    await landed()
    expect(requireAuth()).toBe(true)
    clock += 1
    expect(requireAuth()).toBe(true) // the question that starts the look does not wait for it
    await landed()
    expect(requireAuth()).toBe(false)
    machine.text = null
    clock += 1_000
    expect(requireAuth()).toBe(false)
    await landed()
    expect(requireAuth()).toBe(true)
  })

  const unanswered = {
    fails: () => Promise.reject(new Error('no answer')),
    'never ends': () => new Promise<never>(() => undefined)
  }
  const cases = [
    { before: '{"requireAuth":true}', after: null, allowed: false, look: 'fails' as const },
    { before: '{"requireAuth":true}', after: null, allowed: false, look: 'never ends' as const },
    { before: null, after: '{"requireAuth":true}', allowed: true, look: 'fails' as const },
    { before: null, after: '{"requireAuth":true}', allowed: true, look: 'never ends' as const }
  ]

  // The security point: silence from the disk is not a change of policy, in either direction.
  it.each(cases)('keeps the policy in force while the look $look (access allowed: $allowed)', async ({
    before,
    after,
    allowed,
    look
  }) => {
    const { answerFromMemory } = await import('./infra/storage/known-files')
    const { requireAuth } = await import('./auth')
    const { lookAtMachinePolicy, readMachinePolicy } = await import('./win-security')
    vi.mocked(lookAtMachinePolicy).mockImplementation(unanswered[look])
    machine.text = before
    answerFromMemory()
    expect(requireAuth()).toBe(allowed)
    machine.text = after
    for (let second = 0; second < 3; second += 1) {
      clock += 1_000
      expect(requireAuth()).toBe(allowed)
      await landed()
      expect(requireAuth()).toBe(allowed)
    }
    expect(lookAtMachinePolicy).toHaveBeenCalled()
    expect(readMachinePolicy).toHaveBeenCalledTimes(1)
  })

  it('never takes the administrator policy from the file the person can write', async () => {
    writeFileSync(join(userData, 'managed-config.json'), '{"updateFeedUrl":"https://feed.example/"}')
    const { answerFromMemory } = await import('./infra/storage/known-files')
    const { adminPolicyText } = await import('./sign-in-files')
    expect(adminPolicyText()).toBeNull()
    answerFromMemory()
    expect(adminPolicyText()).toBeNull()
  })

  it('our own sign-out counts at once', async () => {
    const { answerFromMemory } = await import('./infra/storage/known-files')
    const auth = await signedInApp()
    answerFromMemory()
    expect(auth.authStatus()).toMatchObject({ signedIn: true, configured: true, enforced: true })
    auth.signOut()
    expect(auth.authStatus()).toMatchObject({ signedIn: false, configured: false, enforced: false })
  })

  it('a recovered profile in the same folder counts at once', async () => {
    const { answerFromMemory } = await import('./infra/storage/known-files')
    const auth = await signedInApp()
    answerFromMemory()
    expect(auth.authStatus()).toMatchObject({ signedIn: true, configured: true, enforced: true })
    auth.resetSpeechAuthProfile()
    expect(auth.authStatus()).toMatchObject({ enforced: true })
    // The recovery moves the old profile's files aside.
    for (const file of ['auth-session.bin', 'auth-configured.flag', 'auth-lkg-config.json'])
      renameSync(join(userData, file), join(userData, `recovered-${file}`))
    auth.completeSpeechAuthProfileReset()
    expect(auth.authStatus()).toMatchObject({ signedIn: false, configured: false, enforced: false })
  })

  it('another profile folder gets its own reading', async () => {
    const { userPolicyText } = await import('./sign-in-files')
    const { answerFromMemory } = await import('./infra/storage/known-files')
    answerFromMemory()
    writeFileSync(join(userData, 'managed-config.json'), '{"requireAuth":true}')
    expect(userPolicyText()).toBe('{"requireAuth":true}')
    const other = mkdtempSync(join(tmpdir(), 'metis-sign-in-files-'))
    try {
      const { app } = await import('electron')
      vi.mocked(app.getPath).mockImplementation(() => other)
      expect(userPolicyText()).toBeNull()
    } finally {
      rmSync(other, { recursive: true, force: true })
    }
  })
})

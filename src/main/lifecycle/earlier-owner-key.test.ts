import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  shown: vi.fn(),
  meetingOver: vi.fn(),
  compareOwners: vi.fn(),
  info: vi.fn()
}))
vi.mock('./owner-session-authority', () => ({ openEarlierOwnerKey: mocks.open }))
vi.mock('./credential-lifecycle-wiring', () => ({ credentialLifecycle: { onSignedIn: mocks.compareOwners } }))
vi.mock('./overlay-native-dialog', () => ({ showOverlayMessageBox: mocks.shown }))
vi.mock('../infra/scheduler/meeting-quiet', () => ({ whenMeetingOver: mocks.meetingOver }))
vi.mock('../logger', () => ({ mainLog: { info: mocks.info } }))

/** One start of the app: the question is asked once in each. */
async function start(): Promise<typeof import('./earlier-owner-key')> {
  vi.resetModules()
  return import('./earlier-owner-key')
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.open.mockImplementation(async (confirm: () => Promise<boolean>) => ((await confirm()) ? 'opened' : 'later'))
  mocks.meetingOver.mockResolvedValue(undefined)
})

describe('askForEarlierOwnerKey', () => {
  it('explains the question of macOS and opens the key only after Continue', async () => {
    mocks.shown.mockResolvedValue({ response: 0 })
    expect(await (await start()).askForEarlierOwnerKey()).toBe('opened')
    const [question] = mocks.shown.mock.calls[0]
    expect(question.buttons).toEqual(['Continue', 'Later'])
    expect(question.buttons[question.cancelId]).toBe('Later')
    expect(question.message).toBe('Your saved chats, memory and personal settings are still locked')
    expect(question.detail).toContain('macOS asks for the password you log in to this Mac with, twice in a row')
    expect(question.detail).toContain('changes to your personal settings are not saved')
    expect(mocks.info).toHaveBeenLastCalledWith('[owner-key] key of an earlier version: opened')
    mocks.shown.mockResolvedValue({ response: 1 })
    expect(await (await start()).askForEarlierOwnerKey()).toBe('later')
    expect(mocks.info).toHaveBeenLastCalledWith('[owner-key] key of an earlier version: later')
  })

  it('asks once in a run, and everybody who waits gets the same answer', async () => {
    let answer = (_given: { response: number }): void => undefined
    mocks.shown.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const { askForEarlierOwnerKey } = await start()
    const both = Promise.all([askForEarlierOwnerKey(), askForEarlierOwnerKey()])
    await vi.waitFor(() => expect(mocks.shown).toHaveBeenCalledOnce())
    answer({ response: 0 })
    expect(await both).toEqual(['opened', 'opened'])
    expect(mocks.open).toHaveBeenCalledOnce()
  })

  it('waits for the end of a running meeting, and of one that began while the question was open', async () => {
    const ends: (() => void)[] = []
    mocks.meetingOver.mockImplementation(() => new Promise<void>((resolve) => void ends.push(resolve)))
    mocks.shown.mockResolvedValue({ response: 0 })
    const settled = vi.fn()
    const asked = (await start()).askForEarlierOwnerKey().then(settled)
    await vi.waitFor(() => expect(ends).toHaveLength(1))
    expect(mocks.shown).not.toHaveBeenCalled()
    ends[0]()
    await vi.waitFor(() => expect(ends).toHaveLength(2))
    expect(mocks.shown).toHaveBeenCalledOnce()
    expect(settled).not.toHaveBeenCalled()
    ends[1]()
    await asked
    expect(settled).toHaveBeenCalledWith('opened')
  })

  it('compares the owners once the key is open, and only then', async () => {
    mocks.shown.mockResolvedValue({ response: 1 })
    await (await start()).askForEarlierOwnerKey()
    expect(mocks.compareOwners).not.toHaveBeenCalled()
    mocks.shown.mockResolvedValue({ response: 0 })
    await (await start()).askForEarlierOwnerKey()
    expect(mocks.compareOwners).toHaveBeenCalledOnce()
  })

  it('says nothing where no earlier version locked the key', async () => {
    mocks.open.mockResolvedValue('none')
    expect(await (await start()).askForEarlierOwnerKey()).toBe('none')
    expect(mocks.shown).not.toHaveBeenCalled()
    expect(mocks.info).not.toHaveBeenCalled()
    expect(mocks.compareOwners).not.toHaveBeenCalled()
  })
})

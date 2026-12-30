import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  shown: vi.fn(),
  meetingOver: vi.fn(),
  info: vi.fn()
}))
vi.mock('./owner-session-authority', () => ({ openEarlierOwnerKey: mocks.open }))
vi.mock('./overlay-native-dialog', () => ({ showOverlayMessageBox: mocks.shown }))
vi.mock('../infra/scheduler/meeting-quiet', () => ({ whenMeetingOver: mocks.meetingOver }))
vi.mock('../logger', () => ({ mainLog: { info: mocks.info } }))

import { askForEarlierOwnerKey } from './earlier-owner-key'

beforeEach(() => {
  vi.resetAllMocks()
  mocks.open.mockImplementation(async (confirm: () => Promise<boolean>) => ((await confirm()) ? 'opened' : 'later'))
  mocks.meetingOver.mockResolvedValue(undefined)
})

describe('askForEarlierOwnerKey', () => {
  it('explains the question of macOS and opens the key only after Continue', async () => {
    mocks.shown.mockResolvedValue({ response: 0 })
    await askForEarlierOwnerKey()
    const [question] = mocks.shown.mock.calls[0]
    expect(question.buttons).toEqual(['Continue', 'Later'])
    expect(question.buttons[question.cancelId]).toBe('Later')
    expect(question.detail).toContain('macOS asks for the password you log in to this Mac with')
    expect(mocks.info).toHaveBeenLastCalledWith('[owner-key] key of an earlier version: opened')
    mocks.shown.mockResolvedValue({ response: 1 })
    await askForEarlierOwnerKey()
    expect(mocks.info).toHaveBeenLastCalledWith('[owner-key] key of an earlier version: later')
  })

  it('waits for the end of a running meeting', async () => {
    let end = (): void => undefined
    mocks.meetingOver.mockReturnValue(new Promise<void>((resolve) => (end = resolve)))
    mocks.shown.mockResolvedValue({ response: 0 })
    const asked = askForEarlierOwnerKey()
    await Promise.resolve()
    expect(mocks.shown).not.toHaveBeenCalled()
    end()
    await asked
    expect(mocks.shown).toHaveBeenCalledOnce()
  })

  it('says nothing where no earlier version locked the key', async () => {
    mocks.open.mockResolvedValue('none')
    await askForEarlierOwnerKey()
    expect(mocks.shown).not.toHaveBeenCalled()
    expect(mocks.info).not.toHaveBeenCalled()
  })
})

import { describe, expect, it, vi } from 'vitest'
import type { AxFocusSnapshot, AxHelperClient, AxInsertResult } from '../../mac-ax-helper'
import { axInsertRequestBody } from '../../mac-ax-helper'
import { createMacDictationPorts } from './dictation-insert-mac'
import { createWinDictationPorts, trustWindowsAnswer } from './dictation-insert-win'
import type { DictationInsertRequest } from '../desktop-contract'

const HASH = 'a'.repeat(64)
const request = (appId: string): DictationInsertRequest =>
  ({
    argsHash: 'args',
    args: {
      operationId: 'op',
      text: 'hello world',
      textHash: HASH,
      targetFingerprint: 'fp',
      target: {
        appId,
        processInstanceId: 'p12.1700000000000',
        windowId: 'w1',
        elementId: 'tok',
        focusRevision: 1,
        selectionRevision: 1,
        documentRevision: `${HASH}.5.0.0`,
        editable: true,
        secure: false,
        observedAtMs: 1
      }
    }
  }) as unknown as DictationInsertRequest

const refused: AxInsertResult = {
  outcome: 'refused',
  reason: 'target_changed',
  method: 'none',
  terminal: false,
  sanitized: false,
  textHash: null,
  textLength: 0,
  clipboard: 'not_used',
  attempted: false
} as never

function capture() {
  const seen: Array<Parameters<AxHelperClient['insert']>[0]> = []
  const client: AxHelperClient = {
    snapshot: async (): Promise<AxFocusSnapshot | null> => null,
    insert: vi.fn(async (r) => {
      seen.push(r)
      return refused
    })
  }
  return { client, seen }
}

describe('paste instead of type, per app', () => {
  it('asks the helper to paste for a listed app, and only for it', async () => {
    const { client, seen } = capture()
    const ports = createMacDictationPorts({
      client,
      platform: 'darwin',
      helperPresent: () => true,
      pasteApps: () => ['Word']
    })
    await ports.insertion.insert(request('com.microsoft.Word'))
    await ports.insertion.insert(request('com.apple.Notes'))
    expect(seen.map((r) => r.preferPaste)).toEqual([true, false])
  })

  it('an empty list (the default) never asks for a paste', async () => {
    const { client, seen } = capture()
    const ports = createMacDictationPorts({ client, platform: 'darwin', helperPresent: () => true })
    await ports.insertion.insert(request('com.microsoft.Word'))
    expect(seen[0]?.preferPaste).toBe(false)
  })

  it('the "never paste" insert mode wins over a listed app: the clipboard promise is not broken', async () => {
    const { client, seen } = capture()
    const ports = createMacDictationPorts({
      client,
      platform: 'darwin',
      helperPresent: () => true,
      allowPaste: () => false,
      pasteApps: () => ['Word']
    })
    await ports.insertion.insert(request('com.microsoft.Word'))
    expect(seen[0]).toMatchObject({ allowPaste: false, preferPaste: false })
  })

  it('a throwing rule reader means type, never paste', async () => {
    const { client, seen } = capture()
    const ports = createMacDictationPorts({
      client,
      platform: 'darwin',
      helperPresent: () => true,
      pasteApps: () => {
        throw new Error('settings gone')
      }
    })
    await ports.insertion.insert(request('com.microsoft.Word'))
    expect(seen[0]?.preferPaste).toBe(false)
  })

  it('the helper body carries the flag', () => {
    const body = JSON.parse(
      axInsertRequestBody({
        pid: 1,
        processStartMs: 2,
        windowId: 'w',
        token: 't',
        valueHash: HASH,
        valueLength: 0,
        selectionLocation: 0,
        selectionLength: 0,
        text: 'x',
        allowPaste: true,
        preferPaste: true
      })
    )
    expect(body.preferPaste).toBe(true)
  })

  describe('Windows (the script never touches the clipboard, so the list cannot apply there)', () => {
    it('never asks for a paste, whatever the list says: the no-clipboard invariant of the script stands', async () => {
      const { client, seen } = capture()
      const ports = createWinDictationPorts({ client, platform: 'win32', helperPresent: () => true })
      await ports.insertion.insert(request('win:WINWORD'))
      expect(seen[0]?.preferPaste).toBe(false)
    })

    it('a "verified" paste answer from the script is still downgraded to unverified', () => {
      const verifiedPaste = {
        ...refused,
        outcome: 'verified',
        method: 'paste',
        clipboard: 'restored'
      } as AxInsertResult
      expect(trustWindowsAnswer(verifiedPaste)?.outcome).toBe('unverified')
    })
  })
})

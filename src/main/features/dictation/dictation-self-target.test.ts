import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { createSelfDictationPorts, isSelfDictationTarget, SELF_DICTATION_APP_ID } from './dictation-self-target'
import { createWinDictationPorts } from './dictation-insert-win'
import type { DictationInsertRequest } from '../desktop-contract'

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')

describe('MET-017: in-app self-target dictation without Accessibility permission', () => {
  it('captures and verifies insertion into a focused Métis input via webContents.insertText', async () => {
    const insertText = vi.fn(async () => undefined)
    const executeJavaScript = vi.fn(async () => ({
      editable: true,
      secure: false,
      tag: 'INPUT',
      length: 5,
      selectionStart: 5,
      selectionEnd: 5
    }))
    const win = {
      id: 42,
      isDestroyed: () => false,
      isFocused: () => true,
      webContents: {
        id: 7,
        isDestroyed: () => false,
        executeJavaScript,
        insertText
      }
    }
    const ports = createSelfDictationPorts(() => win)
    const obs = await ports.captureTarget(1_700_000_000_000)
    expect(obs?.kind).toBe('target')
    if (!obs || obs.kind !== 'target') return
    expect(isSelfDictationTarget(obs.target)).toBe(true)
    expect(obs.target.appId).toBe(SELF_DICTATION_APP_ID)

    const text = 'Bonjour Sarah'
    const req: DictationInsertRequest = {
      kind: 'dictation.insert',
      argsHash: 'args-1',
      args: {
        operationId: 'op-1',
        target: obs.target,
        targetFingerprint: 'fp-1',
        text,
        textHash: sha256(text),
        transcriptRevision: 1
      }
    }
    const res = await ports.insert(req)
    expect(insertText).toHaveBeenCalledWith(text)
    expect(res?.outcome).toBe('verified')
  })

  it('refuses password fields inside Métis without touching Accessibility', async () => {
    const ports = createSelfDictationPorts(() => ({
      id: 42,
      isDestroyed: () => false,
      isFocused: () => true,
      webContents: {
        id: 7,
        isDestroyed: () => false,
        executeJavaScript: async () => ({
          editable: false,
          secure: true,
          tag: 'INPUT',
          length: 8,
          selectionStart: 8,
          selectionEnd: 8
        }),
        insertText: async () => undefined
      }
    }))
    const obs = await ports.captureTarget(1_700_000_000_000)
    expect(obs).toEqual({ kind: 'unavailable', reason: 'secure_field' })
  })

  it('returns null when no Métis window is focused so external apps fall back to Accessibility', async () => {
    const ports = createSelfDictationPorts(() => null)
    expect(await ports.captureTarget(1_700_000_000_000)).toBeNull()
  })

  it('works identically through Windows dictation ports (win32 parity)', async () => {
    const insertText = vi.fn(async () => undefined)
    const selfTarget = createSelfDictationPorts(() => ({
      id: 99,
      isDestroyed: () => false,
      isFocused: () => true,
      webContents: {
        id: 12,
        isDestroyed: () => false,
        executeJavaScript: async () => ({
          editable: true,
          secure: false,
          tag: 'TEXTAREA',
          length: 0,
          selectionStart: 0,
          selectionEnd: 0
        }),
        insertText
      }
    }))
    const winPorts = createWinDictationPorts({
      platform: 'win32',
      helperPresent: () => false,
      selfTarget
    })
    const obs = await winPorts.target.captureTarget()
    expect(obs.kind).toBe('target')
    if (obs.kind !== 'target') return
    const text = 'Hello Windows Métis'
    const res = await winPorts.insertion.insert({
      kind: 'dictation.insert',
      argsHash: 'win-args-1',
      args: {
        operationId: 'win-op-1',
        target: obs.target,
        targetFingerprint: 'win-fp-1',
        text,
        textHash: sha256(text),
        transcriptRevision: 1
      }
    })
    expect(insertText).toHaveBeenCalledWith(text)
    expect(res.outcome).toBe('verified')
  })
})

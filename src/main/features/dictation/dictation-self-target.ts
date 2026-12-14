/**
 * In-app self-target dictation adapter (MET-017).
 *
 * When the user triggers dictation while a Métis BrowserWindow itself is focused
 * (e.g. the Ask bar, review editor, scratchpad, or Settings inputs), Métis owns
 * the focused WebContents directly and does NOT need macOS Accessibility
 * permission ("type into other apps") to read editable focus or insert text.
 *
 * External apps continue through the Accessibility helper unchanged.
 */
import { createHash } from 'node:crypto'
import { BrowserWindow } from 'electron'
import type { DictationInsertRequest, DictationTarget } from '../desktop-contract'
import type { DictationInsertionResult, DictationTargetObservation } from './dictation-ports'

export const SELF_DICTATION_APP_ID = 'metis.self'

export interface SelfFocusedWebContents {
  readonly id: number
  isDestroyed(): boolean
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>
  insertText(text: string): Promise<void>
}

export interface SelfFocusedWindow {
  readonly id: number
  isDestroyed(): boolean
  isFocused(): boolean
  readonly webContents: SelfFocusedWebContents
}

export interface SelfDictationTargetPorts {
  captureTarget(nowMs: number): Promise<DictationTargetObservation | null>
  insert(request: DictationInsertRequest): Promise<DictationInsertionResult | null>
}

interface ActiveElementProbe {
  editable: boolean
  secure: boolean
  tag: string
  length: number
  selectionStart: number
  selectionEnd: number
}

const ACTIVE_ELEMENT_PROBE_JS = `(() => {
  const el = document.activeElement;
  if (!el) return { editable: false, secure: false, tag: '', length: 0, selectionStart: 0, selectionEnd: 0 };
  const tag = (el.tagName || '').toUpperCase();
  if (tag === 'INPUT') {
    const type = String(el.type || 'text').toLowerCase();
    const secure = type === 'password';
    const textLike = ['text','search','url','email','tel','number',''].includes(type);
    const editable = !secure && textLike && !el.readOnly && !el.disabled;
    const val = typeof el.value === 'string' ? el.value : '';
    return { editable, secure, tag, length: val.length, selectionStart: Number(el.selectionStart ?? val.length) || 0, selectionEnd: Number(el.selectionEnd ?? val.length) || 0 };
  }
  if (tag === 'TEXTAREA') {
    const editable = !el.readOnly && !el.disabled;
    const val = typeof el.value === 'string' ? el.value : '';
    return { editable, secure: false, tag, length: val.length, selectionStart: Number(el.selectionStart ?? val.length) || 0, selectionEnd: Number(el.selectionEnd ?? val.length) || 0 };
  }
  if (el.isContentEditable) {
    const val = typeof el.textContent === 'string' ? el.textContent : '';
    return { editable: true, secure: false, tag, length: val.length, selectionStart: val.length, selectionEnd: val.length };
  }
  return { editable: false, secure: false, tag, length: 0, selectionStart: 0, selectionEnd: 0 };
})()`

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex')

function parseProbe(raw: unknown): ActiveElementProbe | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Partial<ActiveElementProbe>
  if (typeof r.editable !== 'boolean' || typeof r.secure !== 'boolean') return null
  return {
    editable: r.editable,
    secure: r.secure,
    tag: typeof r.tag === 'string' ? r.tag : '',
    length: typeof r.length === 'number' && Number.isFinite(r.length) ? Math.max(0, Math.round(r.length)) : 0,
    selectionStart:
      typeof r.selectionStart === 'number' && Number.isFinite(r.selectionStart)
        ? Math.max(0, Math.round(r.selectionStart))
        : 0,
    selectionEnd:
      typeof r.selectionEnd === 'number' && Number.isFinite(r.selectionEnd)
        ? Math.max(0, Math.round(r.selectionEnd))
        : 0
  }
}

export function isSelfDictationTarget(target: Pick<DictationTarget, 'appId'>): boolean {
  return target.appId === SELF_DICTATION_APP_ID
}

export function createSelfDictationPorts(
  getFocusedWindow: () => SelfFocusedWindow | null = () => BrowserWindow.getFocusedWindow()
): SelfDictationTargetPorts {
  return {
    async captureTarget(nowMs: number): Promise<DictationTargetObservation | null> {
      let win: SelfFocusedWindow | null = null
      try {
        win = getFocusedWindow()
      } catch {
        return null
      }
      if (!win || win.isDestroyed() || !win.isFocused() || win.webContents.isDestroyed()) return null
      let probe: ActiveElementProbe | null = null
      try {
        probe = parseProbe(await win.webContents.executeJavaScript(ACTIVE_ELEMENT_PROBE_JS, false))
      } catch {
        return null
      }
      if (!probe) return null
      if (probe.secure) return { kind: 'unavailable', reason: 'secure_field' }
      if (!probe.editable) return { kind: 'unavailable', reason: 'no_focus' }
      const selLen = Math.max(0, probe.selectionEnd - probe.selectionStart)
      const docHash = sha256(`self:${win.id}:${probe.tag}:${probe.length}:${probe.selectionStart}:${selLen}`)
      const target: DictationTarget = {
        appId: SELF_DICTATION_APP_ID,
        processInstanceId: `p${process.pid}.1`,
        windowId: `self-win:${win.id}`,
        elementId: `self-el:${win.webContents.id}:${probe.tag}`,
        focusRevision: win.webContents.id,
        selectionRevision: probe.selectionStart * 31 + selLen,
        documentRevision: `${docHash}.${probe.length}.${probe.selectionStart}.${selLen}`,
        editable: true,
        secure: false,
        observedAtMs: nowMs
      }
      return { kind: 'target', target }
    },

    async insert(request: DictationInsertRequest): Promise<DictationInsertionResult | null> {
      if (!isSelfDictationTarget(request.args.target)) return null
      let win: SelfFocusedWindow | null = null
      try {
        win = getFocusedWindow()
      } catch {
        return { outcome: 'no_effect', evidenceId: 'self:no-window' }
      }
      if (!win || win.isDestroyed() || !win.isFocused() || win.webContents.isDestroyed()) {
        return { outcome: 'no_effect', evidenceId: 'self:target-changed' }
      }
      if (`self-win:${win.id}` !== request.args.target.windowId) {
        return { outcome: 'no_effect', evidenceId: 'self:window-changed' }
      }
      let probe: ActiveElementProbe | null = null
      try {
        probe = parseProbe(await win.webContents.executeJavaScript(ACTIVE_ELEMENT_PROBE_JS, false))
      } catch {
        return { outcome: 'no_effect', evidenceId: 'self:probe-failed' }
      }
      if (!probe || probe.secure || !probe.editable) {
        return { outcome: 'no_effect', evidenceId: probe?.secure ? 'self:secure-field' : 'self:not-editable' }
      }
      try {
        await win.webContents.insertText(request.args.text)
      } catch {
        return { outcome: 'uncertain', evidenceId: 'self:insert-failed' }
      }
      return {
        outcome: 'verified',
        receipt: {
          operationId: request.args.operationId,
          argsHash: request.argsHash,
          targetFingerprint: request.args.targetFingerprint,
          textHash: request.args.textHash
        },
        evidenceId: 'self:verified:webContents'
      }
    }
  }
}

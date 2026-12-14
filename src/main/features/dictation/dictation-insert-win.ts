/**
 * Windows dictation ports (G24): UI Automation focus binding and SendInput insertion behind the SAME port, outcome
 * types, compare-and-insert protocol and audit as macOS (dictation-insert-mac.ts). Nothing is forked: this module only
 * supplies the Windows helper client and presence check, and the shared adapter does the rest, so a protocol change in
 * G23 lands here without an edit.
 *
 * Windows specifics, all enforced by resources/win-ax/metis-win-ax.ps1 and pinned by its contract tests:
 * - the focused element is bound by process id, top-level window handle, UI Automation runtime id (the opaque token)
 *   and the field's value hash, length and selection; the text of a field never crosses;
 * - a password field (IsPassword) is refused first and never read;
 * - text is typed as KEYEVENTF_UNICODE. A guarded Ctrl+V is used only when paste is allowed, the target is not a
 *   terminal and not secure, and either the app asks to paste or the field cannot be read back. A non-terminal
 *   read-only TextPattern surface is refused so the session can copy the words. Office, Teams, and Chromium hosts wait
 *   longer before the clipboard is put back, and a target that still reports a busy paste is not restored over.
 *   Line breaks, control and bidi characters are made inert for every target, and Enter is never sent;
 * - the target is also bound by the process start time (a reused pid is another process), the element's own
 *   top-level window and a password-like label; transformed text, a terminal, a paste, or any clipboard action is
 *   never `verified`. `attempted` is true once the OS took any input, so a later refusal is never "nothing happened";
 * - a target in a higher integrity level (an elevated window: UIPI would silently drop the input) is refused as
 *   `permission`; a terminal cannot be read back, so it is `inserted_unverified`.
 */
import type { DictationHostPorts } from './dictation-ports'
import { winAxHelperClient, winAxHelperPresent } from '../../win-ax-helper'
import type { AxHelperClient, AxInsertResult } from '../../mac-ax-helper'
import type { DeliveryStrategyMemory } from './delivery-memory'
import { createMacDictationPorts, type MacInsertAudit } from './dictation-insert-mac'
import { createSelfDictationPorts, type SelfDictationTargetPorts } from './dictation-self-target'

export type WinInsertAudit = MacInsertAudit

/** How long a plain edit keeps dictated text on the clipboard after Ctrl+V. */
export const PASTE_RESTORE_FAST_MS = 120
/** How long Word, Outlook, Teams, Chromium, and the other slow hosts keep it. */
export const PASTE_RESTORE_SLOW_MS = 600

/**
 * Process names, without `.exe`, whose paste reads the clipboard slowly. `metis-win-ax.ps1` uses this same list.
 * Anything else, including a name we do not recognise, stays on the short delay.
 */
export const SLOW_PASTE_HOSTS: readonly string[] = [
  'winword',
  'excel',
  'powerpnt',
  'outlook',
  'onenote',
  'msaccess',
  'mspub',
  'visio',
  'winproj',
  'olk',
  'ms-teams',
  'teams',
  'msteams',
  'chrome',
  'msedge',
  'msedgewebview2',
  'brave',
  'opera',
  'vivaldi',
  'chromium',
  'electron'
]

/** Milliseconds to leave a guarded paste on the clipboard. `win:` and `.exe` are ignored. */
export function windowsPasteRestoreDelayMs(processName: string): number {
  const name = processName
    .trim()
    .toLowerCase()
    .replace(/^win:/, '')
    .replace(/\.exe$/, '')
  return SLOW_PASTE_HOSTS.includes(name) ? PASTE_RESTORE_SLOW_MS : PASTE_RESTORE_FAST_MS
}

export interface WinDictationPortsDeps {
  client?: AxHelperClient
  helperPresent?: () => boolean
  platform?: NodeJS.Platform
  now?: () => number
  audit?: (detail: WinInsertAudit) => void
  /** Read at every insertion. Absent keeps the shared adapter's default (paste allowed). */
  allowPaste?: () => boolean
  /** Apps where the words are pasted instead of typed. "Never paste" wins over this list. */
  pasteApps?: () => readonly string[]
  /** Optional per-app delivery strategy memory (V7). */
  deliveryMemory?: DeliveryStrategyMemory
  /** Optional in-app self-target adapter (MET-017 Windows parity). */
  selfTarget?: SelfDictationTargetPorts | null
}

/**
 * Defence in depth over whatever the script answers. A terminal cannot be read back. A "verified" answer that names a
 * terminal, a paste (`method !== 'ax'`), or any clipboard action (`clipboard !== 'not_used'`) is downgraded to
 * unverified, which the shared adapter settles as uncertain (journals nothing, never retried).
 */
export function trustWindowsAnswer(result: AxInsertResult | null): AxInsertResult | null {
  if (result === null || result.outcome !== 'verified') return result
  if (result.terminal || result.method !== 'ax' || result.clipboard !== 'not_used') {
    return { ...result, outcome: 'unverified' }
  }
  return result
}

export function createWinDictationPorts(deps: WinDictationPortsDeps = {}): DictationHostPorts {
  const platform = deps.platform ?? process.platform
  const inner = deps.client ?? winAxHelperClient
  const client: AxHelperClient = {
    snapshot: () => inner.snapshot(),
    insert: async (request) => trustWindowsAnswer(await inner.insert(request))
  }
  return createMacDictationPorts({
    client,
    platform,
    expectedPlatform: 'win32',
    helperPresent: deps.helperPresent ?? (() => winAxHelperPresent({ platform })),
    now: deps.now,
    audit: deps.audit,
    allowPaste: deps.allowPaste,
    pasteApps: deps.pasteApps,
    deliveryMemory: deps.deliveryMemory,
    selfTarget: deps.selfTarget !== undefined ? deps.selfTarget : deps.client === undefined ? createSelfDictationPorts() : null
  })
}

/**
 * The text the script will type: C0/DEL/C1 controls, bidi controls and unpaired surrogates dropped, line and
 * paragraph separators, tabs and line breaks turned into a space, trailing blanks trimmed for a terminal. The
 * authority is the script's Get-InertText; this is its TypeScript twin, kept in step by a contract test, used to
 * predict the sanitized text hash.
 */
export function inertText(text: string, trimTrailing: boolean): string {
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i)
    if (
      c === 0x0a ||
      c === 0x0d ||
      c === 0x09 ||
      c === 0x0b ||
      c === 0x0c ||
      c === 0x85 ||
      c === 0x2028 ||
      c === 0x2029
    ) {
      out += ' '
      continue
    }
    if (
      c <= 0x1f ||
      (c >= 0x7f && c <= 0x9f) ||
      c === 0x200e ||
      c === 0x200f ||
      (c >= 0x202a && c <= 0x202e) ||
      (c >= 0x2066 && c <= 0x2069)
    ) {
      continue
    }
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i]! + text[i + 1]!
        i += 1
      }
      continue
    }
    if (c >= 0xdc00 && c <= 0xdfff) continue
    out += text[i]!
  }
  return trimTrailing ? out.replace(/ +$/, '') : out
}

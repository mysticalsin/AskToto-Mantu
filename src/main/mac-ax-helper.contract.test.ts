import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

// The gateway is exercised against a helper that is "present" on every host, so hosted ubuntu and windows runs
// check the same protocol. Nothing here spawns anything.
vi.mock('./mac-helper', () => ({
  macHelperPresent: () => true,
  macHelperPath: () => '/synthetic/metis-mac-helper',
  runHelperOnce: vi.fn(async () => null)
}))
import { terminalSafeText } from './features/dictation/dictation-insert-mac'
import {
  AX_REFUSAL_REASONS,
  axInsertRequestBody,
  macAxFocusSnapshotSpawnSpec,
  macAxInsertSpawnSpec,
  parseAxFocusSnapshot,
  parseAxInsert
} from './mac-ax-helper'

const REPO_ROOT = process.cwd()
// A Windows checkout may carry CRLF; comments may name the calls the helper avoids.
const swiftSource = readFileSync(join(REPO_ROOT, 'native', 'mac-helper', 'main.swift'), 'utf8').replace(/\r\n/g, '\n')
const swift = swiftSource.replace(/\/\/[^\n]*/g, '')

function block(opening: string): string {
  const start = swift.indexOf(opening)
  expect(start, opening).toBeGreaterThan(-1)
  const close = swift.indexOf('\n}\n', start)
  expect(close).toBeGreaterThan(start)
  return swift.slice(start, close + 3)
}

function structFields(name: string): string[] {
  return [...block(`struct ${name}`).matchAll(/^ {4}(?:let|var) (\w+):/gm)].map((m) => m[1]!).sort()
}

const HASH = 'a'.repeat(64)
const snapshotJson = {
  status: 'ok',
  pid: 4242,
  bundleId: 'com.example.synthetic-editor',
  processStartMs: 1,
  windowId: 'wsynthetic01',
  role: 'AXTextArea',
  subrole: null,
  token: 'tok0123456789abcdef',
  secure: false,
  editable: true,
  terminal: false,
  valueHash: HASH,
  valueLength: 3,
  valueTooLarge: false,
  selection: { location: 3, length: 0 },
  caretRect: null,
  beforeCaret: null,
  afterCaret: null,
  secureInputApp: null
}
const insertJson = {
  outcome: 'verified',
  reason: null,
  method: 'ax',
  terminal: false,
  sanitized: false,
  textHash: HASH,
  textLength: 3,
  clipboard: 'not_used',
  attempted: false
}

describe('ax helper gateway (G23)', () => {
  it('spawns two fixed argv entries: the dictated text and the field never travel in argv', () => {
    expect(macAxFocusSnapshotSpawnSpec()).toEqual({
      command: '/synthetic/metis-mac-helper',
      args: ['ax-focus-snapshot']
    })
    expect(macAxInsertSpawnSpec()).toEqual({ command: '/synthetic/metis-mac-helper', args: ['ax-insert'] })
  })

  it('writes the request as JSON for stdin and nowhere else', () => {
    const body = JSON.parse(
      axInsertRequestBody({
        processStartMs: 1,
        pid: 4242,
        windowId: 'w1',
        token: 't1',
        valueHash: HASH,
        valueLength: 3,
        selectionLocation: 3,
        selectionLength: 0,
        text: 'synthetic words',
        allowPaste: true
      })
    )
    expect(Object.keys(body).sort()).toEqual(
      [
        'allowPaste',
        'pid',
        'preferPaste',
        'processStartMs',
        'selectionLength',
        'selectionLocation',
        'text',
        'token',
        'valueHash',
        'valueLength',
        'windowId'
      ].sort()
    )
  })

  it('accepts only the documented result shapes', () => {
    expect(parseAxFocusSnapshot(JSON.stringify(snapshotJson))).toMatchObject({ status: 'ok', pid: 4242 })
    expect(parseAxInsert(JSON.stringify(insertJson))).toMatchObject({ outcome: 'verified' })
    for (const bad of [
      '',
      'not json',
      '{}',
      JSON.stringify({ ...snapshotJson, valueHash: 'xyz' }),
      JSON.stringify({ ...snapshotJson, text: 'the field text' }).replace('"status":"ok"', '"status":"weird"'),
      JSON.stringify({ ...snapshotJson, token: 'has space' }),
      // A missing launch date must never become a process identity of 0 (review P2).
      JSON.stringify({ ...snapshotJson, processStartMs: 0 })
    ]) {
      expect(parseAxFocusSnapshot(bad)).toBeNull()
    }
    for (const bad of [
      '',
      '{}',
      JSON.stringify({ ...insertJson, outcome: 'maybe' }),
      JSON.stringify({ ...insertJson, reason: 'because' }),
      JSON.stringify({ ...insertJson, clipboard: 'mine' })
    ]) {
      expect(parseAxInsert(bad)).toBeNull()
    }
  })

  it('treats a key the Swift encoder omitted (a nil optional) as null', () => {
    expect(
      parseAxFocusSnapshot(
        JSON.stringify({ status: 'permission', secure: false, editable: false, terminal: false, valueTooLarge: false })
      )
    ).toMatchObject({ status: 'permission', pid: null, token: null, selection: null, caretRect: null })
    expect(
      parseAxFocusSnapshot(
        JSON.stringify({
          ...snapshotJson,
          caretRect: { x: 420, y: 310, width: 2, height: 18, unit: 'dip' },
          beforeCaret: ', ',
          afterCaret: 'at',
          secureInputApp: '1Password'
        })
      )
    ).toMatchObject({
      caretRect: { x: 420, y: 310, width: 2, height: 18, unit: 'dip' },
      beforeCaret: ', ',
      afterCaret: 'at',
      secureInputApp: '1Password'
    })
    // Reject unbounded surrounding text (>4 chars) so field text can never cross
    expect(parseAxFocusSnapshot(JSON.stringify({ ...snapshotJson, beforeCaret: '12345' }))).toBeNull()
    expect(parseAxFocusSnapshot(JSON.stringify({ ...snapshotJson, afterCaret: '12345' }))).toBeNull()
    expect(
      parseAxInsert(
        JSON.stringify({
          outcome: 'refused',
          reason: 'invalid_request',
          method: 'none',
          terminal: false,
          sanitized: false,
          textLength: 0,
          clipboard: 'not_used',
          attempted: false
        })
      )
    ).toMatchObject({ textHash: null })
  })

  it('lists exactly the refusal reasons the Swift side can emit', () => {
    const emitted = new Set([...swift.matchAll(/reason: "(\w+)"/g)].map((m) => m[1]))
    expect([...emitted].sort()).toEqual([...AX_REFUSAL_REASONS].sort())
  })
})

describe('metis-mac-helper ax-insert: the paste fallback re-checks and owns the clipboard (G23 review)', () => {
  const insert = (): string => block('func runAxInsert')
  const afterSave = (): string => insert().slice(insert().indexOf('savePasteboard(pasteboard)'))

  it('P1: the final look compares identity, editability, value AND selection, before any clipboard write or key event', () => {
    const still = block('func axStillBound')
    for (const check of [
      'axSameTarget(snapshot, request)',
      'snapshot.editable',
      'sha256Hex(value) == request.valueHash',
      'value.utf16.count == request.valueLength',
      'selection.location == request.selectionLocation',
      'selection.length == request.selectionLength'
    ]) {
      expect(still).toContain(check)
    }
    const tail = afterSave()
    const finalLook = tail.indexOf('case .found(let again) where axStillBound(again, request)')
    expect(finalLook).toBeGreaterThan(-1)
    for (const mutation of ['declareTypes(', 'setString(', 'CGEvent(keyboardEventSource', 'postToPid(']) {
      expect(tail.indexOf(mutation), mutation).toBeGreaterThan(finalLook)
    }
  })

  it('P1: the clipboard snapshot carries its change count and ownership is verified right before the first mutation', () => {
    expect(block('struct SavedPasteboard')).toMatch(/let changeCount: Int/)
    const save = block('func savePasteboard')
    expect(save).toMatch(/let count = pasteboard\.changeCount/)
    expect(save).toMatch(/pasteboard\.changeCount == count/)
    const tail = afterSave()
    const owned = tail.indexOf('pasteboard.changeCount == saved.changeCount')
    expect(owned).toBeGreaterThan(tail.indexOf('axStillBound(again, request)'))
    expect(owned).toBeLessThan(tail.indexOf('declareTypes('))
  })

  it('P2: a partial clipboard write that left the token ours is restored before the refusal', () => {
    const tail = afterSave()
    const failure = tail.slice(tail.indexOf('guard wrote'), tail.indexOf('guard let source'))
    expect(failure).toMatch(/if pasteboard\.changeCount == token \{ restorePasteboard\(pasteboard, saved\) \}/)
    expect(failure.indexOf('restorePasteboard')).toBeLessThan(failure.indexOf('emitJson'))
  })
})

describe('metis-mac-helper ax-*: privacy and safety by construction (G23)', () => {
  it('registers both subcommands and lists them in the usage line', () => {
    expect(swift).toMatch(/case "ax-focus-snapshot":/)
    expect(swift).toMatch(/case "ax-insert":/)
    expect(swift).toMatch(/usage: metis-mac-helper <[^>\n]*ax-focus-snapshot\|ax-insert/)
  })

  it('result structs match the TypeScript schemas field for field', () => {
    expect(structFields('AxSnapshotResult')).toEqual(Object.keys(snapshotJson).sort())
    expect(structFields('AxInsertResult')).toEqual(Object.keys(insertJson).sort())
  })

  it('never prompts: trust is probed with AXIsProcessTrusted only', () => {
    expect(swift).toMatch(/AXIsProcessTrusted\(\)/)
    expect(swift).not.toMatch(
      /AXIsProcessTrustedWithOptions|kAXTrustedCheckOptionPrompt|CGRequestPostEventAccess|CGRequestListenEventAccess/
    )
  })

  it('never prints the text of a field: the snapshot result has only a hash and a length', () => {
    const fields = structFields('AxSnapshotResult')
    expect(fields).toContain('valueHash')
    expect(fields.filter((f) => /^(value|text|selectedText|title)$/i.test(f))).toEqual([])
    expect(block('struct AxInsertResult')).not.toMatch(/let (text|value):/)
  })

  it('treats secure fields as secure and never reads their value', () => {
    const resolve = block('func resolveFocusedElement')
    expect(resolve).toMatch(/kAXSecureTextFieldSubrole/)
    expect(resolve).toMatch(/IsSecureEventInputEnabled\(\)/)
    // The value, selection, and bounded 2-char surrounding slice are read only inside the not-secure branch.
    const branch = resolve.slice(resolve.indexOf('if !secure {'))
    expect(branch).toMatch(/kAXValueAttribute/)
    expect(branch).toMatch(/axSurroundingChars/)
    expect(resolve.slice(0, resolve.indexOf('if !secure {'))).not.toMatch(
      /kAXValueAttribute as String\) as\? String|kAXSelectedTextRangeAttribute|axSurroundingChars/
    )
    expect(swift).toMatch(/IOConsoleUsers/)
    expect(swift).toMatch(/kCGSSessionSecureInputPID/)
  })

  it('compare-and-insert: re-resolves, refuses secure first, and compares process, window, element, value and selection', () => {
    const insert = block('func runAxInsert')
    expect(insert.indexOf('resolveFocusedElement()')).toBeGreaterThan(-1)
    expect(insert.indexOf('case .secure')).toBeLessThan(insert.indexOf('axSameTarget(snapshot, request)'))
    for (const check of [
      'axSameTarget(snapshot, request)',
      'sha256Hex(before) == request.valueHash',
      'before.utf16.count == request.valueLength',
      'selection.location == request.selectionLocation',
      'selection.length == request.selectionLength'
    ]) {
      expect(insert).toContain(check)
    }
    expect(block('func axSameTarget')).toMatch(
      /pid == request\.pid[\s\S]*processStartMs == request\.processStartMs[\s\S]*windowId == request\.windowId[\s\S]*token == request\.token/
    )
  })

  it('reads its request from stdin and writes by replacing the selected text, then reads back', () => {
    const insert = block('func runAxInsert')
    expect(insert).toMatch(/FileHandle\.standardInput\.readDataToEndOfFile/)
    expect(insert).toMatch(/AXUIElementSetAttributeValue\(snapshot\.element, kAXSelectedTextAttribute/)
    expect(insert).toMatch(/axWaitForValue\(snapshot\.element, expectedHash: expectedHash/)
    expect(swift).not.toMatch(/CommandLine\.arguments\[\d\]\s*\)?\s*as?.*text/)
  })

  it('pastes only after Accessibility refused the write, and re-checks the field right before', () => {
    const insert = block('func runAxInsert')
    const ax = insert.indexOf('AXUIElementSetAttributeValue')
    const paste = insert.indexOf('NSPasteboard.general')
    expect(ax).toBeGreaterThan(-1)
    expect(paste).toBeGreaterThan(ax)
    // A success or an ambiguous status is final (verified or unverified): there is no path from it to the paste.
    expect(insert).toMatch(
      /if status == \.success \|\| !axDefiniteRefusals\.contains\(status\) \{[\s\S]*?command: "ax-insert"\)\n {8}\}/
    )
    expect(insert.slice(paste)).toMatch(/resolveFocusedElement\(\)/)
    expect(insert).toMatch(/guard request\.allowPaste/)
  })

  it('clipboard ownership: the change count is the token and a restore only happens while it still matches', () => {
    const insert = block('func runAxInsert')
    expect(insert).toMatch(/let token = pasteboard\.declareTypes\(/)
    expect(insert).toMatch(/pasteboard\.changeCount == token/)
    const restores = [...insert.matchAll(/restorePasteboard\(pasteboard, saved\)/g)]
    expect(restores.length).toBeGreaterThan(0)
    for (const restore of restores) {
      const before = insert.slice(Math.max(0, restore.index! - 120), restore.index)
      expect(before).toMatch(/if pasteboard\.changeCount == token \{\s*$/)
    }
    expect(insert).toMatch(/org\.nspasteboard\.ConcealedType/)
    // A clipboard that cannot be saved whole is never overwritten.
    expect(insert).toMatch(/guard let saved = savePasteboard\(pasteboard\)/)
  })

  it('terminal-safe sink: never Return, control characters stripped, terminals paste only', () => {
    const insert = block('func runAxInsert')
    expect(insert).toMatch(/let text = terminalSafe\(request\.text, trimTrailing: terminal\)/)
    expect(insert).toMatch(/if !terminal, axSettable/)
    // Only one key is ever posted: V (virtualKey 9) with Command. No Return (36), keypad Enter (76) or newline text.
    expect([...insert.matchAll(/virtualKey: (\d+)/g)].map((m) => m[1])).toEqual(['9', '9'])
    expect(swift).not.toMatch(/kVK_Return|kVK_ANSI_KeypadEnter|keyboardSetUnicodeString|\.typeString|insertText/)
    const safe = block('func terminalSafe')
    for (const scalar of [
      '0x0A',
      '0x0D',
      '0x09',
      '0x00...0x1F',
      '0x7F...0x9F',
      '0x2028',
      '0x2029',
      '0x202A...0x202E'
    ]) {
      expect(safe).toContain(scalar)
    }
    // Trailing blanks are trimmed on Unicode scalars, never on String.last (a Character: U+0600 + U+0020 is one).
    expect(safe).toMatch(/while let last = out\.last, last == " " \{ out\.removeLast\(\) \}/)
    expect(safe).not.toMatch(/result\.last|String\(out\)\n[\s\S]*\.last/)
    expect(safe).toMatch(/return String\(out\)/)
  })

  it('P2: a missing launch date is no process identity: rejected at capture and at admission, never 0 == 0', () => {
    const resolve = block('func resolveFocusedElement')
    expect(resolve).not.toMatch(/\?\? 0/)
    expect(resolve).toMatch(/launchDate/)
    expect(resolve).toMatch(/launch > 0/)
    expect(block('func axSameTarget')).toMatch(/snapshot\.processStartMs > 0/)
    expect(block('func runAxInsert')).toMatch(/request\.processStartMs > 0/)
  })

  it('P2: the final paste recheck also fails closed when the terminal classification changed', () => {
    expect(block('func runAxInsert')).toMatch(
      /case \.found\(let again\) where axStillBound\(again, request\) && again\.terminal == terminal:/
    )
  })

  it('G23-4: terminal-safe is the default; only a positively known plain-text host skips it', () => {
    const resolve = block('func resolveFocusedElement')
    // A deny-list result alone no longer decides: unknown hosts are sanitised.
    expect(resolve).toMatch(/let terminalHost = axTerminalBundleIds\.contains\(bundleId\)/)
    expect(resolve).toMatch(/description\.contains\("terminal"\)/)
    expect(resolve).toMatch(
      /let plainHost = !terminalHost && \(axPlainTextBundleIds\.contains\(bundleId\) \|\| singleLine\)/
    )
    expect(resolve).toMatch(/let terminal = !plainHost/)
    expect(swift).toContain('"com.apple.Terminal"')
    expect(swift).toContain('"com.googlecode.iterm2"')
    expect(swift).toContain('"com.apple.TextEdit"')
    // A terminal-only exemption (non-settable text area) must not widen to every unknown app.
    expect(resolve).toMatch(/terminalHost && textRole/)
    expect(resolve).not.toMatch(/terminal && textRole/)
  })

  it('G23-4: every sanitised target is paste-only, so an AX write into a scrollback is never a "verified" insert', () => {
    expect(block('func runAxInsert')).toMatch(/if !terminal, axSettable/)
  })
})

describe('metis-mac-helper ax-insert: ambiguous AX statuses, messaging timeout, safe restore (G23 security review)', () => {
  const insert = (): string => block('func runAxInsert')

  it('G23-1: only definite refusals fall through to paste; every other status is unverified with no paste', () => {
    const body = insert()
    const definite = body.slice(body.indexOf('AXUIElementSetAttributeValue'), body.indexOf('guard request.allowPaste'))
    expect(swift).toMatch(
      /let axDefiniteRefusals: Set<AXError> = \[\.attributeUnsupported, \.notImplemented, \.illegalArgument\]/
    )
    expect(definite).toMatch(/if status == \.success \|\| !axDefiniteRefusals\.contains\(status\)/)
    expect(definite).toMatch(/"unverified"/)
    expect(definite).toMatch(/attempted: true/)
    // The ambiguous branch emits (Never returns) before the paste fallback is reachable.
    expect(definite.indexOf('emitJson')).toBeGreaterThan(-1)
    expect(block('struct AxInsertResult')).toMatch(/let attempted: Bool/)
  })

  it('G23-3: an AX messaging timeout is set on the system, the app and the element', () => {
    const resolve = block('func resolveFocusedElement')
    expect(swift).toMatch(/let axMessagingTimeout: Float = 1\.0/)
    expect(resolve).toMatch(/AXUIElementSetMessagingTimeout\(appElement, axMessagingTimeout\)/)
    expect(resolve).toMatch(/AXUIElementSetMessagingTimeout\(element, axMessagingTimeout\)/)
    expect(resolve.indexOf('AXUIElementSetMessagingTimeout(appElement')).toBeLessThan(
      resolve.indexOf('kAXFocusedUIElementAttribute')
    )
  })

  it('G23-3: an internal deadline keeps the clipboard untouched when slow, and bounds every wait after it', () => {
    const body = insert()
    expect(swift).toMatch(/let axClipboardGateSeconds: TimeInterval = 3\.0/)
    expect(swift).toMatch(/let axPasteDeadlineSeconds: TimeInterval = 5\.0/)
    const gate = body.indexOf('axClipboardGateSeconds')
    expect(gate).toBeGreaterThan(body.indexOf('axStillBound(again, request)'))
    expect(gate).toBeLessThan(body.indexOf('declareTypes('))
    expect(body).toMatch(/axPasteDeadlineSeconds/)
  })

  it('G23-3: every exit after the clipboard was overwritten restores first', () => {
    const body = insert()
    const after = body.slice(body.indexOf('declareTypes('))
    // Past the successful write, each emitJson is preceded by a restore call.
    const posted = after.slice(after.indexOf('guard let source'))
    const emits = [...posted.matchAll(/emitJson\(/g)]
    expect(emits.length).toBeGreaterThanOrEqual(3)
    for (const emit of emits) {
      expect(posted.slice(0, emit.index).split('restoreOwned()').length - 1, 'restore before emit').toBeGreaterThan(0)
    }
    expect(body).toMatch(/func restoreOwned\(\) -> String/)
  })

  it('G23-2: the key is posted only after a last secure-input check, and nothing ever pastes the saved clipboard', () => {
    const body = insert()
    const post = body.indexOf('down.postToPid')
    expect(body.slice(0, post)).toMatch(/IsSecureEventInputEnabled\(\)[\s\S]*$/)
    expect(body.lastIndexOf('IsSecureEventInputEnabled()', post)).toBeGreaterThan(body.indexOf('guard let source'))
    // Exactly one paste is ever posted: one down, one up. The restore path never posts a key.
    expect([...body.matchAll(/postToPid\(/g)].length).toBe(2)
    const restore = body.slice(body.indexOf('func restoreOwned'), body.indexOf('guard let source'))
    expect(restore).not.toMatch(/postToPid|CGEvent/)
  })

  it('G23-2: the restore waits for the paste to be consumed (value or selection moved) within the deadline', () => {
    const poll = block('func axPollPaste')
    expect(poll).toMatch(/kAXValueAttribute/)
    expect(poll).toMatch(/originalHash/)
    expect(poll).toMatch(/deadline/)
    const body = insert()
    expect(body).toMatch(/axPollPaste\(/)
    expect(body.indexOf('axPollPaste(')).toBeGreaterThan(body.indexOf('up.postToPid'))
    expect(body.indexOf('axPollPaste(')).toBeLessThan(body.lastIndexOf('restoreOwned()'))
    // An unconfirmed paste is reported unverified, never verified.
    expect(body).toMatch(/verified \? "verified" : "unverified"/)
  })
})

describe('terminal sink parity: the TypeScript mirror and the Swift sink strip exactly the same scalars', () => {
  type Range = [number, number]
  const parseCase = (label: string): Range[] => {
    const body = block('func terminalSafe')
    const line = body
      .split('\n')
      .find((l) => l.trim().startsWith('case ') && l.includes(label === 'space' ? '0x0A' : '0x00...0x1F'))
    expect(line, label).toBeTruthy()
    return line!
      .trim()
      .replace(/^case /, '')
      .replace(/:$/, '')
      .split(',')
      .map((part) => part.trim())
      .map((part): Range => {
        const [lo, hi] = part.split('...').map((n) => Number.parseInt(n, 16))
        return [lo!, hi ?? lo!]
      })
  }
  const space = parseCase('space')
  const drop = parseCase('drop')
  const inRanges = (v: number, ranges: Range[]): boolean => ranges.some(([lo, hi]) => v >= lo && v <= hi)
  // The Swift sink as modelled from its own source: first matching case wins, then trailing blanks are trimmed.
  const swiftSink = (text: string): string => {
    let out = ''
    for (const ch of text) {
      const v = ch.codePointAt(0)!
      if (inRanges(v, space)) out += ' '
      else if (inRanges(v, drop)) continue
      else out += ch
    }
    return out.replace(/ +$/, '')
  }

  it('parses both case lists from main.swift', () => {
    expect(space.length).toBeGreaterThan(3)
    expect(drop.length).toBeGreaterThan(3)
  })

  it('agrees on every scalar from U+0000 to U+2FFF and on a spread above, alone and in context', () => {
    const scalars: number[] = []
    for (let v = 0; v <= 0x2fff; v++) if (v < 0xd800 || v > 0xdfff) scalars.push(v)
    for (const v of [0x3000, 0xfeff, 0xfff9, 0xfffd, 0x1f600, 0x10ffff]) scalars.push(v)
    for (const v of scalars) {
      const ch = String.fromCodePoint(v)
      for (const input of [ch, `a${ch}b`, `a${ch}`, `${ch} `]) {
        expect(terminalSafeText(input), `U+${v.toString(16)} in ${JSON.stringify(input)}`).toBe(swiftSink(input))
      }
    }
  })

  it('trims a trailing blank after a prepended-concatenation mark (U+0600 + space is one Character in Swift)', () => {
    expect(terminalSafeText('a\u0600 ')).toBe('a\u0600')
    expect(swiftSink('a\u0600 ')).toBe('a\u0600')
    expect(terminalSafeText('\u0600  \n')).toBe('\u0600')
  })

  it('never leaves a line break, a control character or a trailing blank in the output', () => {
    const out = terminalSafeText('a\nb\r\nc\td\u001b[0m\u2028e\u0085f   ')
    expect(out).toBe('a b  c d[0m e f')
    expect(out).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]| $/)
  })
})

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../test-helpers/module-source'

const REPO_ROOT = process.cwd()
const swiftRaw = readFileSync(join(REPO_ROOT, 'native', 'mac-helper', 'ComputerControl.swift'), 'utf8').replace(
  /\r\n/g,
  '\n'
)
// Comments may name the calls the helper avoids.
const swift = swiftRaw.replace(/\/\/[^\n]*/g, '')
const mainSwift = readFileSync(join(REPO_ROOT, 'native', 'mac-helper', 'main.swift'), 'utf8').replace(/\r\n/g, '\n')

const imports = (text: string): string[] => [...text.matchAll(/(?:from|import)\s+['"]([^'"]+)['"]/g)].map((m) => m[1])

function body(source: string, signature: string): string {
  const start = source.indexOf(signature)
  expect(start).toBeGreaterThan(-1)
  const close = source.indexOf('\n}\n', start)
  expect(close).toBeGreaterThan(start)
  return source.slice(start, close + 3)
}

describe('computer control stays out of the capture path and off the renderer surface (G38)', () => {
  const modules = [
    './computer-control',
    './ax-protocol',
    './computer-control-runtime',
    './helper-supervisor',
    './receipt-log',
    './receipt-file-io',
    './action-loop',
    './action-selection'
  ]

  it.each(modules)('%s imports nothing from capture, ASR, transcripts, the renderer or IPC', (specifier) => {
    const { text } = readModuleSource(__dirname, specifier)
    for (const target of imports(text)) {
      expect(target).not.toMatch(/capture|asr|transcri|speech|whisper|parakeet|meeting|recording|diariz/i)
      expect(target).not.toMatch(/renderer|preload|\/ipc\//)
    }
  })

  it('the shared contract is plain data: no Node, Electron or zod import', () => {
    const { text } = readModuleSource(__dirname, '../../shared/computer-control')
    for (const target of imports(text)) expect(target).toMatch(/^\.\.?\//)
    expect(text).not.toMatch(/AXUIElement|process\.(env|platform)/)
  })

  it('only the infra process host spawns, and the port never logs application text', () => {
    for (const specifier of [
      './computer-control',
      './ax-protocol',
      './computer-control-runtime',
      './helper-supervisor',
      './receipt-log',
      './receipt-file-io',
      './action-loop',
      './action-selection'
    ]) {
      const { text } = readModuleSource(__dirname, specifier)
      expect(text).not.toMatch(/child_process|\bspawn\(|execFile|console\.|mainLog/)
    }
    const host = readModuleSource(__dirname, '../infra/process/json-line-helper-host').text
    expect(host).toMatch(/shell:\s*false/)
    expect(host).not.toMatch(/console\.|mainLog/)
  })

  it('the confirmation runtime owns the port and releases it on Stop and dispose', () => {
    const { text } = readModuleSource(__dirname, '../voice/command-confirm-runtime')
    expect(text).toMatch(/setComputerControl\(createComputerControlRuntime\(/)
    expect(text).toMatch(/releaseComputerControl\('stop'\)/)
    expect(text).toMatch(/setComputerControl\(null\)/)
  })
})

describe('metis-mac-helper ax-control: privacy and authority by construction', () => {
  it('is dispatched from main.swift and listed in the usage line, with the implementation in its own file', () => {
    expect(mainSwift).toMatch(/case "ax-control":\s*\n\s*runAxControl\(/)
    expect(mainSwift).toMatch(/usage: metis-mac-helper <[^>\r\n]*ax-control/)
    // main.swift may read AX attributes for dictation insertion (G23); ax-control's acting and its symbols stay in their own file.
    expect(mainSwift).not.toMatch(/AXUIElementPerformAction/)
    expect(mainSwift).not.toMatch(/^(?:func|struct|enum|final class|class|let|var)\s+(?:cc|Cc)[A-Z]/m)
  })

  it('prefixes every top-level symbol so it cannot collide with other helpers in the binary', () => {
    const names = [
      ...swift.matchAll(/^(?:func|struct|enum|final class|class|let|var)\s+([A-Za-z_][A-Za-z0-9_]*)/gm)
    ].map((m) => m[1])
    expect(names.length).toBeGreaterThan(20)
    expect(names.filter((name) => !/^(cc|Cc|runAxControl$)/.test(name))).toEqual([])
  })

  it('never prompts for Accessibility and never synthesises input events or pastes', () => {
    expect(swift).not.toMatch(/AXIsProcessTrustedWithOptions|kAXTrustedCheckOptionPrompt/)
    expect(swift).not.toMatch(
      /CGEvent|NSPasteboard|keystroke|AppleScript|NSAppleScript|Process\(\)|posix_spawn|system\(/
    )
    expect(swift).not.toMatch(/CGEventTapCreate|addGlobalMonitorForEvents|IOHID/)
    expect(swift).toMatch(/AXIsProcessTrusted\(\)/)
  })

  it('reads a value only for a non-secure element and never while secure keyboard input is on', () => {
    const snapshot = body(swift, 'func ccSnapshot(')
    expect(snapshot).toMatch(/if !secure && !secureInput, let text = ccValueText\(/)
    expect(snapshot.match(/ccValueText\(/g)).toHaveLength(1)
    const readState = body(swift, 'func ccReadState(')
    expect(readState).toMatch(/if exists && !secure, let text = ccValueText\(/)
    expect(readState.match(/ccValueText\(/g)).toHaveLength(1)
    // AXValue appears three times: ccValueText (the only read), the settable probe, and the one set-value write.
    expect([...swift.matchAll(/kAXValueAttribute/g)]).toHaveLength(3)
    expect(body(swift, 'func ccValueText(')).toMatch(/kAXValueAttribute/)
    expect(body(swift, 'func ccAllowedActions(')).toMatch(/ccSettable\(element, kAXValueAttribute/)
  })

  it('checks the stale binding before permission, and every refusal before the first write', () => {
    const act = body(swift, 'func ccAct(')
    const stale = act.indexOf('"stale_token"')
    const permission = act.indexOf('AXIsProcessTrusted()')
    const perform = act.indexOf('AXUIElementPerformAction')
    const setValue = act.indexOf('AXUIElementSetAttributeValue(element, kAXValueAttribute')
    expect(stale).toBeGreaterThan(-1)
    expect(permission).toBeGreaterThan(stale)
    for (const write of [perform, setValue]) expect(write).toBeGreaterThan(permission)
    for (const reason of ['target_changed', 'window_changed', 'secure_field', 'not_enabled', 'unsupported_action']) {
      const at = act.indexOf(`"${reason}"`)
      expect(at).toBeGreaterThan(-1)
      expect(at).toBeLessThan(perform)
    }
  })

  it('binds a token to pid, process start, window id and snapshot revision', () => {
    const act = body(swift, 'func ccAct(')
    for (const field of [
      'binding.pid == pid',
      'binding.processStartMs == startMs',
      'binding.windowId == windowId',
      'binding.revision == revision',
      'revision == ccRevision'
    ]) {
      expect(act).toContain(field)
    }
    expect(body(swift, 'func ccNewToken(')).toMatch(/UInt64\.random/)
  })

  it('forgets every token after an attempted act and at the start of every snapshot', () => {
    const act = body(swift, 'func ccAct(')
    expect(act.indexOf('ccForgetAll()', act.indexOf('AXUIElementPerformAction'))).toBeGreaterThan(-1)
    expect(body(swift, 'func ccSnapshot(').indexOf('ccForgetAll()')).toBeLessThan(
      body(swift, 'func ccSnapshot(').indexOf('guard ccValidBundleId')
    )
  })

  it('never drives Métis itself or a credential prompt', () => {
    expect(swift).toMatch(/ccDeniedBundlePrefixes: \[String\] = \["com\.mantu\.asktoto"\]/)
    for (const id of ['com.apple.SecurityAgent', 'com.apple.keychainaccess', 'com.apple.loginwindow']) {
      expect(swift).toContain(`"${id}"`)
    }
  })

  it('takes requests on stdin only, and writes nothing application-derived to stderr', () => {
    // A bounded reader (S-16): never `readLine`, which holds an unbounded line before the size check.
    expect(swift).toMatch(/while let line = ccReadBoundedLine\(\)/)
    expect(swift).not.toMatch(/readLine\(/)
    expect(swift).not.toMatch(/standardError|fputs|NSLog|print\(/)
  })
})

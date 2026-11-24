import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../test-helpers/module-source'
import { canShowConnected, cliDoneLine, cliSetupChip, nextCliSetupStep } from './cli-setup-status'

describe('cliDoneLine', () => {
  it('hides the line when it repeats the Connected chip', () => {
    expect(cliDoneLine({ msg: 'Connected', version: '2.1.0', chipLabel: 'Connected' })).toBeNull()
  })

  it('hides a bare version', () => {
    expect(cliDoneLine({ msg: null, version: '2.1.0', chipLabel: 'Connected' })).toBeNull()
  })

  it('keeps the weekly limit sentence', () => {
    const msg = 'Signed in. Weekly usage limit reached, not disconnected.'
    expect(cliDoneLine({ msg, version: '2.1.0', chipLabel: 'Connected' })).toBe(msg)
  })
})

describe('cli setup status machine — Installing → Waiting for login → Connected', () => {
  it('missing binary triggers install and cannot show Connected', () => {
    expect(
      nextCliSetupStep({
        binaryPresent: false,
        testOk: false,
        installAttempted: false,
        installOk: null,
        loginAttempted: false
      })
    ).toEqual({ action: 'install' })
    expect(canShowConnected({ binaryPresent: false, testOk: false })).toBe(false)
    expect(canShowConnected({ binaryPresent: false, testOk: true })).toBe(false)
    expect(
      cliSetupChip({
        binaryPresent: false,
        testOk: true,
        installing: false,
        loginOpened: false,
        error: null
      }).kind
    ).not.toBe('connected')
  })

  it('a failed install fails loud and never connects', () => {
    expect(
      nextCliSetupStep({
        binaryPresent: false,
        testOk: false,
        installAttempted: true,
        installOk: false,
        loginAttempted: false
      })
    ).toEqual({ action: 'fail', reason: 'install-failed' })
    expect(
      cliSetupChip({
        binaryPresent: false,
        testOk: false,
        installing: false,
        loginOpened: false,
        error: 'npm EACCES'
      })
    ).toEqual({ kind: 'failed', label: 'npm EACCES' })
  })

  it('install that still cannot find the binary is not Connected', () => {
    expect(
      nextCliSetupStep({
        binaryPresent: false,
        testOk: false,
        installAttempted: true,
        installOk: true,
        loginAttempted: false
      })
    ).toEqual({ action: 'fail', reason: 'missing-binary' })
  })

  it('binary + successful testCli is Connected; chip labels are honest', () => {
    expect(
      nextCliSetupStep({
        binaryPresent: true,
        testOk: true,
        installAttempted: false,
        installOk: null,
        loginAttempted: false
      })
    ).toEqual({ action: 'connect' })
    expect(canShowConnected({ binaryPresent: true, testOk: true })).toBe(true)
    expect(
      cliSetupChip({
        binaryPresent: false,
        testOk: false,
        installing: true,
        loginOpened: false,
        error: null
      })
    ).toEqual({ kind: 'installing', label: 'Installing' })
    expect(
      cliSetupChip({
        binaryPresent: true,
        testOk: false,
        installing: false,
        loginOpened: true,
        error: null
      })
    ).toEqual({ kind: 'waiting-for-login', label: 'Waiting for login' })
    expect(
      cliSetupChip({
        binaryPresent: true,
        testOk: true,
        installing: false,
        loginOpened: false,
        error: null
      })
    ).toEqual({ kind: 'connected', label: 'Connected' })
  })

  it('installed but signed out opens login, then waits — a click without a working binary cannot Connect', () => {
    expect(
      nextCliSetupStep({
        binaryPresent: true,
        testOk: false,
        installAttempted: false,
        installOk: null,
        loginAttempted: false
      })
    ).toEqual({ action: 'login' })
    expect(
      nextCliSetupStep({
        binaryPresent: true,
        testOk: false,
        installAttempted: true,
        installOk: true,
        loginAttempted: true
      })
    ).toEqual({ action: 'wait-login' })
    expect(canShowConnected({ binaryPresent: true, testOk: false })).toBe(false)
  })
})

describe('CLI setup never stores tokens in the Operator vault', () => {
  it('the walk module and Settings CLI card do not write vault secrets', () => {
    const walk = readFileSync(join(__dirname, './cli-setup-status.ts'), 'utf8')
    const settings = readFileSync(join(__dirname, '../renderer/src/features/settings/AiSection.tsx'), 'utf8')
    const settingsShell = readFileSync(join(__dirname, '../renderer/src/features/settings/SettingsRoot.tsx'), 'utf8')
    const cardStart = settings.indexOf('function CliIntegration(')
    expect(cardStart).toBeGreaterThan(-1)
    // The card's connect flows moved to cli-card-flow; the same checks run over both.
    const flow = readModuleSource(__dirname, '../renderer/src/features/settings/cli-card-flow').text
    const card = `${settings.slice(cardStart)}\n${flow}`
    const stripped = `${walk}\n${card}`.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(stripped).not.toMatch(/operatorVault|writeSecret|mcpSecrets|safeStorage\.encrypt/)
    expect(walk.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')).not.toMatch(/token|apiKey|vault/)
    expect(card).toMatch(/canShowConnected/)
    expect(card).toMatch(/data-cli-setup-chip/)
    expect(card).toMatch(/'Reconnect' : 'Connect'/)
    expect(card).toMatch(/Waiting for login/)
    expect(settingsShell).toMatch(/haltAllOnboardingAudio\(\)/)
  })
})

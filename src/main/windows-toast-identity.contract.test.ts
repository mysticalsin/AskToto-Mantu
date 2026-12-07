/**
 * Windows toast identity must be chosen before either boot window.
 *
 * Source contract: there is no harness that boots main/index.ts. The whenReady order is
 * structural, same as local-model-provisioning.contract.test.ts. That file still ends its
 * boot slice on the cwd move and keeps its own assertions.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sourceIndexOf, sourceSliceBetween } from '../../scripts/lib/source-layout'

function dotTs(name: string): string {
  return [name, 'ts'].join('.')
}

const indexSrc = readFileSync(join(__dirname, dotTs('index')), 'utf8').replace(/\r\n/g, '\n')
const quietSrc = readFileSync(join(__dirname, dotTs('quiet-output')), 'utf8').replace(/\r\n/g, '\n')
const builderSrc = readFileSync(join(__dirname, '..', '..', 'electron-builder.yml'), 'utf8')
const qaBuilderSrc = readFileSync(
  join(__dirname, '..', '..', 'build', 'qa-identity.win.electron-builder.yml'),
  'utf8'
)
const installerSrc = readFileSync(
  join(
    __dirname,
    '..',
    '..',
    'node_modules',
    'app-builder-lib',
    'templates',
    'nsis',
    'include',
    'installer.nsh'
  ),
  'utf8'
)

function whenReadyBoot(source: string): string {
  return sourceSliceBetween(source, 'app.whenReady().then(async () => {', "clearBootWatchOnce('createWindow')")
}

describe('Windows toast AppUserModelID is set before either boot window', () => {
  const boot = whenReadyBoot(indexSrc)

  it('sets the toast id before either createWindow call inside whenReady', () => {
    const idAt = sourceIndexOf(boot, 'app.setAppUserModelId')
    const exclusive = sourceIndexOf(boot, 'withBootFirstShowDeferred(createWindow)')
    const settled = sourceIndexOf(boot, "runStep('createWindow', createWindow)")
    expect(idAt).toBeGreaterThanOrEqual(0)
    expect(exclusive).toBeGreaterThanOrEqual(0)
    expect(settled).toBeGreaterThanOrEqual(0)
    expect(boot.slice(0, idAt)).not.toContain('createWindow')
    expect(idAt).toBeLessThan(exclusive)
    expect(idAt).toBeLessThan(settled)
  })

  it('passes the QA-aware id, not the hardcoded shipping literal', () => {
    const beforeSettings = sourceSliceBetween(
      boot,
      'app.whenReady().then(async () => {',
      'await migrateSettingsFileOnBoot'
    )
    expect(beforeSettings).toContain('app.setAppUserModelId(toastAppUserModelId(QA_IDENTITY_BUILD))')
    expect(beforeSettings).not.toContain('com.mantu.asktoto')
    expect(beforeSettings).not.toContain('PORTABLE_EXECUTABLE_FILE')
    expect(beforeSettings).not.toContain('await ')
    const migrateAt = sourceIndexOf(boot, 'await migrateSettingsFileOnBoot')
    const shortcutAt = sourceIndexOf(boot, 'portableToastShortcut(')
    const exclusive = sourceIndexOf(boot, 'withBootFirstShowDeferred(createWindow)')
    expect(shortcutAt).toBeGreaterThan(migrateAt)
    expect(shortcutAt).toBeLessThan(exclusive)
    expect(boot.slice(migrateAt, shortcutAt)).not.toContain('createWindow')
    expect(boot.slice(shortcutAt, exclusive)).toContain(
      'portableToastShortcut(toastAppUserModelId(QA_IDENTITY_BUILD), portableShortcutIo(app, shell, mainLog))'
    )
  })

  it('keeps native toasts for the installed app and the NSIS shortcut id on the packaged appId', () => {
    expect(quietSrc).toContain('new Notification(')
    expect(builderSrc).toMatch(/^appId:\s*com\.mantu\.asktoto\s*$/m)
    expect(qaBuilderSrc).toMatch(/^appId:\s*com\.mantu\.asktoto\.qa\s*$/m)
    expect(builderSrc).toContain('artifactName: Metis-Portable-${version}.${ext}')
    expect(installerSrc).toContain('WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"')
    const helper = readFileSync(join(__dirname, dotTs('windows-toast-identity')), 'utf8')
    expect(helper).toContain("export const SHIPPING_TOAST_APP_USER_MODEL_ID = 'com.mantu.asktoto'")
    expect(helper).toContain("export const QA_TOAST_APP_USER_MODEL_ID = 'com.mantu.asktoto.qa'")
    expect(helper).toContain("platform !== 'win32'")
    expect(helper).not.toContain('new Notification')
  })
})

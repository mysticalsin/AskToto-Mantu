import { expect, it } from 'vitest'
import { agreedBeforeSend, between, read } from '../../test-helpers/meeting-send-agree-gate'

it('mailto', () => {
  const body = between(
    read('src/main/index.ts'),
    'ipcMain.handle(IPC.openMailDraft',
    'protocol.registerSchemesAsPrivileged'
  )
  expect(body.includes('shell.openExternal(')).toBe(true)
  expect(agreedBeforeSend(body, 'shell.openExternal(')).toBe(true)
})

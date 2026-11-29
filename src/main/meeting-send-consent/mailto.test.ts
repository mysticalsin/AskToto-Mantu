import { expect, it } from 'vitest'
import { agreedBeforeSend, between, read } from './agree-gate'

it('mailto', () => {
  const body = between(
    read('src/main/index.ts'),
    'ipcMain.handle(IPC.openMailDraft',
    'protocol.registerSchemesAsPrivileged'
  )
  expect(body.includes('shell.openExternal(')).toBe(true)
  expect(agreedBeforeSend(body, 'shell.openExternal(')).toBe(true)
})

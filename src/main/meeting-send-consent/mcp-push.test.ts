import { expect, it } from 'vitest'
import { agreedBeforeSend, between, read } from '../../test-helpers/meeting-send-agree-gate'

it('mcp-push', () => {
  const body = between(read('src/main/index.ts'), 'ipcMain.handle(IPC.mcpPush', 'ipcMain.handle(IPC.mcpClickupConnect')
  expect(body.includes('mcpCallRuntime().write(')).toBe(true)
  expect(agreedBeforeSend(body, 'mcpCallRuntime().write(')).toBe(true)
})

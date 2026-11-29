import { expect, it } from 'vitest'
import { agreedBeforeSend, between, read } from '../../test-helpers/meeting-send-agree-gate'

it('outlook-draft', () => {
  const body = between(
    read('src/main/index.ts'),
    'ipcMain.handle(IPC.outlookCreateDraft',
    'ipcMain.handle(IPC.outlookCreateEvent'
  )
  expect(body.includes("runConnectorWrite('outlook.draft.create'")).toBe(true)
  expect(agreedBeforeSend(body, "runConnectorWrite('outlook.draft.create'")).toBe(true)
})

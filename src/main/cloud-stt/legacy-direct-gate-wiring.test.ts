import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../test-helpers/module-source'

const here = dirname(fileURLToPath(import.meta.url))

function cloudSttStartHandler(): string {
  const { text } = readModuleSource(here, '../index')
  const start = text.indexOf('ipcMain.handle(IPC.cloudSttStart,')
  const end = text.indexOf('ipcMain.handle(IPC.cloudSttStop,')
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  return text.slice(start, end)
}

describe('cloud STT start wiring (N1: direct Cloudflare token path retired)', () => {
  it('never takes a managed flag or provider authority from the renderer payload', () => {
    const handler = cloudSttStartHandler()
    expect(handler).not.toMatch(/managedProfile:\s*p\./)
    expect(handler).not.toMatch(/provider:\s*p\./)
  })

  it('never reads the cloudflare secret slot or an account/gateway id for cloud speech', () => {
    const handler = cloudSttStartHandler()
    expect(handler).not.toMatch(/getApiKey\(\s*'cloudflare'\s*\)/)
    expect(handler).not.toMatch(/cloudflareToken|cloudflareAccountId|cfAiGatewayId|gatewayId/)
    expect(handler).not.toMatch(/legacyDirectTokenGated|readLegacyCloudflareToken/)
  })
})

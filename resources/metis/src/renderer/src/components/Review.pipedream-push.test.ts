import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'

describe('Review Pipedream push integration and main persistence contract', () => {
  it('Review prioritizes Pipedream tools by selected apps and keeps manual push with meetingFile', () => {
    const review = readModuleSource(__dirname, './Review').text
    expect(review).toContain('prioritizePipedreamTools')
    expect(review).toContain('pipedreamAppDisplayName')
    expect(review).toContain('pipedreamApps')
    expect(review).toContain("conn.kind === 'pipedream'")
    expect(review).toContain('meetingFile:')
    expect(review).toContain('confidentialFlag')
  })

  it('main maps pipedream in MCP_KIND_LABELS and persists pipedreamApps in mcpSaveConnection', () => {
    const main = readModuleSource(__dirname, '../../../main/index').text
    const labelsStart = main.indexOf('const MCP_KIND_LABELS')
    const labelsEnd = main.indexOf('function mcpLabelFor', labelsStart)
    const labelsBlock = main.slice(labelsStart, labelsEnd)
    expect(labelsBlock).toContain("pipedream: 'Pipedream'")

    const saveStart = main.indexOf('ipcMain.handle(IPC.mcpSaveConnection')
    const saveEnd = main.indexOf('ipcMain.handle(IPC.mcpDisconnect', saveStart)
    const saveBlock = main.slice(saveStart, saveEnd)
    expect(saveBlock).toContain('pipedreamApps')
  })

  it('BrainConnectionsSection mounts PipedreamConnectionCard inside data-connection-row="pipedream"', () => {
    const section = readModuleSource(__dirname, '../features/settings/BrainConnectionsSection').text
    expect(section).toContain('PipedreamConnectionCard')
    expect(section).toContain('data-connection-row="pipedream"')
  })
})

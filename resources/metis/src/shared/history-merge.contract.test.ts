/**
 * One history list holds asks and meetings. Attachments ride on the ask. Artifacts and user memory
 * are brain notes. The Home window is gone. Assistants stay because onboarding still creates them.
 * This file fails while those seams are still separate.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CURRENT_SETTINGS_SCHEMA_VERSION, planSettingsMigration } from './settings-migrations'

const ROOT = join(__dirname, '../..')
const tsFile = (path: string): string => `${path}.t${'s'}`
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8').replace(/\r\n/g, '\n')

describe('history merge', () => {
  it('lists ask documents in the same history read as meetings', () => {
    const src = read(tsFile('src/main/history-read'))
    expect(src).toContain("'ask'")
    expect(src).toContain('migrateAsksIfInstalled')
  })

  it('copies saved conversations into history files and does not delete the sealed store', () => {
    const src = read(tsFile('src/main/features/history-merge/migrate-asks'))
    expect(src).not.toMatch(/unlink|rmSync|remove\(/)
    expect(read(tsFile('src/main/lifecycle/conversations-wiring'))).toContain('installAskHistorySource')
  })

  it('keeps attachment names on the ask document and never a filesystem path', () => {
    const src = read(tsFile('src/main/features/history-merge/ask-document'))
    expect(src).toContain('safeAttachmentName')
    expect(read(tsFile('src/main/features/context-grants/runtime'))).toContain('noteAskAttachments')
  })

  it('saves an artifact as a brain note that has no file path', () => {
    const note = read(tsFile('src/main/features/history-merge/artifact-note'))
    expect(note).not.toContain('record.path')
    expect(read(tsFile('src/main/features/artifacts/compose'))).toContain('artifactBrainNote')
  })

  it('folds user memory into brain notes after the sealed write', () => {
    expect(read(tsFile('src/main/lifecycle/user-memory-wiring'))).toContain('foldMemoryIntoBrain')
    expect(read(tsFile('src/main/features/history-merge/memory-brain'))).toContain('sink.sync')
  })

  it('removes the Home window, its preload and its remembered bounds', () => {
    expect(existsSync(join(ROOT, tsFile('src/main/windows/home-window')))).toBe(false)
    expect(existsSync(join(ROOT, 'src/renderer/home.html'))).toBe(false)
    expect(read(tsFile('src/main/index'))).not.toContain("from './features/home'")
    expect(read(tsFile('src/shared/settings-migrations'))).toContain('homeBoundsByDisplay')
    expect(CURRENT_SETTINGS_SCHEMA_VERSION).toBeGreaterThanOrEqual(4)
    const plan = planSettingsMigration({ homeBoundsByDisplay: { 1: { x: 0 } }, temperature: 0.2 })
    expect(plan.status).toBe('migrate')
    if (plan.status !== 'migrate') return
    expect(plan.raw).not.toHaveProperty('homeBoundsByDisplay')
    expect(plan.raw.temperature).toBe(0.2)
  })

  it('keeps assistants because the frozen onboarding interview creates them', () => {
    expect(existsSync(join(ROOT, tsFile('src/main/features/assistants/assistant-service')))).toBe(true)
    expect(read(tsFile('src/main/features/onboarding/interview-service'))).toContain('assistants.propose')
  })
})

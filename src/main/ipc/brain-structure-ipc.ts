import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { realpath } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import {
  BRAIN_LAYOUT_INCOMPLETE,
  BRAIN_REORGANIZE_FAILED,
  BRAIN_RESTORE_FAILED,
  BRAIN_STRUCTURE_IPC,
  type BrainStructureView,
  type CompanySharePage
} from '@shared/brain-structure'
import type { Settings } from '@shared/ipc'
import { resolveMeetingsFolder } from '../infra/storage/paths'
import { installedCompanyBrain, previewCompanyShare, shareToCompanyBrain } from '../brain/foundation/company'
import { installedCompanyBrainLink } from '../brain/foundation/company-link'
import { readText } from '../brain/foundation/io'
import { FOLDER_TYPE } from '../brain/foundation/legacy-map'
import { foundationStatus, startReorganize, startRestore } from '../brain/foundation/maintain'
import { foundationRoot } from '../brain/foundation/paths'
import { headingTitle, pageBody, pageIsConfidential, pageIsTranscript, parsePage } from '../brain/foundation/text'

export interface BrainStructureIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  assertBrainReader: (event: IpcMainInvokeEvent) => void
  requireAuth: () => boolean
  settings: () => Settings
}

const EMPTY: BrainStructureView = { ok: false, error: 'signed-out', line: '', items: [], progress: '' }

function stopped(op: 'restore' | 'reorganize'): BrainStructureView {
  const lead = op === 'restore' ? BRAIN_RESTORE_FAILED : BRAIN_REORGANIZE_FAILED
  return { ok: false, error: 'failed', line: `${lead} ${BRAIN_LAYOUT_INCOMPLETE}`, items: [], progress: '' }
}

async function settleOp(
  op: 'restore' | 'reorganize',
  run: () => Promise<BrainStructureView>
): Promise<BrainStructureView> {
  try {
    const view = await run()
    if (!view || typeof view.line !== 'string' || !Array.isArray(view.items)) return stopped(op)
    return view
  } catch {
    return stopped(op)
  }
}

function badPath(value: string): boolean {
  return value.includes('..') || value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)
}

function readRequest(raw: unknown): { op: string; path?: string; id?: string } | null {
  if (!raw || typeof raw !== 'object') return null
  const rec = raw as Record<string, unknown>
  const op = rec.op
  if (
    op !== 'status' &&
    op !== 'reorganize' &&
    op !== 'restore' &&
    op !== 'share' &&
    op !== 'share-preview' &&
    op !== 'company-status' &&
    op !== 'bind-server'
  ) {
    return null
  }
  if (op === 'share' || op === 'share-preview') {
    if (typeof rec.path !== 'string' || rec.path.length === 0 || badPath(rec.path)) return null
    return { op, path: rec.path }
  }
  if (op === 'bind-server') {
    if (typeof rec.id !== 'string' || rec.id.length === 0) return null
    return { op, id: rec.id }
  }
  return { op }
}

async function diskPath(root: string, rel: string): Promise<string | null> {
  const rootAbs = resolve(root)
  const abs = resolve(rootAbs, rel)
  const back = relative(rootAbs, abs)
  if (back.startsWith('..') || back === '') return null
  try {
    const rootReal = await realpath(rootAbs)
    const absReal = await realpath(abs)
    const relReal = relative(rootReal, absReal)
    if (relReal.startsWith('..') || relReal === '') return null
    return absReal
  } catch {
    return null
  }
}

async function diskPage(root: string, rel: string): Promise<CompanySharePage | null> {
  const abs = await diskPath(root, rel)
  if (!abs) return null
  const text = await readText(abs)
  if (text == null) return null
  const parsed = parsePage(text)
  const folder = rel.split('/')[0] ?? ''
  const type = parsed?.fields.type || FOLDER_TYPE[folder] || ''
  if (!type) return null
  const title = (parsed?.fields.title || headingTitle(pageBody(text)) || rel).slice(0, 240)
  return {
    type,
    title,
    body: (parsed?.body ?? pageBody(text)).slice(0, 400),
    confidential: pageIsConfidential(text),
    transcript: pageIsTranscript(rel, text)
  }
}

export function registerBrainStructureIpc(deps: BrainStructureIpcDeps): void {
  // These actions are asked for by a person, so they work in the folder in force, the default one included.
  // What starts by itself keeps to a hand-chosen folder.
  const inForce = (): Settings => ({ ...deps.settings(), meetingsFolder: resolveMeetingsFolder(deps.settings()) })
  deps.ipcMain.handle(BRAIN_STRUCTURE_IPC, async (event, raw: unknown): Promise<BrainStructureView> => {
    deps.assertMainWindow(event)
    if (!deps.requireAuth()) return EMPTY
    const request = readRequest(raw)
    if (!request) return { ...EMPTY, error: 'invalid' }
    if (request.op === 'status') return foundationStatus(inForce())
    if (request.op === 'reorganize') return settleOp('reorganize', () => startReorganize(inForce()))
    if (request.op === 'restore') return settleOp('restore', () => startRestore(inForce()))
    if (request.op === 'company-status') {
      const link = installedCompanyBrainLink()
      if (!link) return { ok: true, line: 'Off', items: [], progress: '' }
      const st = await link.status()
      return { ok: true, line: st.line, items: [], progress: '' }
    }
    if (request.op === 'bind-server') {
      const link = installedCompanyBrainLink()
      if (!link || !request.id) return { ...EMPTY, error: 'unavailable', line: 'Company knowledge is unavailable.' }
      const bound = await link.bindServer(request.id)
      return bound.ok
        ? { ok: true, line: bound.line, items: [], progress: '' }
        : { ok: false, error: 'refused', line: bound.line, items: [], progress: '' }
    }
    if (!request.path) return { ...EMPTY, error: 'invalid' }
    const root = foundationRoot(inForce())
    if (!root) return { ...EMPTY, error: 'unavailable' }
    const page = await diskPage(root, request.path)
    if (!page) return { ...EMPTY, error: 'invalid' }
    const link = installedCompanyBrainLink()
    if (request.op === 'share-preview') {
      if (link) {
        const preview = await link.sharePreview(page)
        return preview.ok
          ? { ok: true, line: preview.line, items: [], progress: '' }
          : { ok: false, error: preview.error, line: preview.line, items: [], progress: '' }
      }
      const preview = previewCompanyShare(page)
      return preview.ok
        ? { ok: true, line: preview.preview, items: [], progress: '' }
        : { ok: false, error: preview.error, line: 'Refused.', items: [], progress: '' }
    }
    if (link) {
      const shared = await link.share(page, event.sender?.id)
      return shared.ok
        ? { ok: true, line: shared.line, items: [], progress: '' }
        : { ok: false, error: 'refused', line: shared.line, items: [], progress: '' }
    }
    const brain = installedCompanyBrain()
    if (!brain) return { ...EMPTY, error: 'unavailable', line: 'Company knowledge is unavailable.' }
    const shared = await shareToCompanyBrain(brain, page)
    return shared.ok
      ? { ok: true, line: 'Shared.', items: [], progress: '' }
      : { ok: false, error: 'refused', line: 'Could not share.', items: [], progress: '' }
  })
}

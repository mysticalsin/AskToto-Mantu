import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { realpath } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import {
  BRAIN_STRUCTURE_IPC,
  type BrainStructureView,
  type CompanySharePage
} from '@shared/brain-structure'
import type { Settings } from '@shared/ipc'
import { CUSTOM_MCP_ID } from '@shared/custom-mcp'
import { installedCompanyBrain, shareToCompanyBrain } from '../brain/foundation/company'
import {
  bindCompanyServer,
  COMPANY_CONNECTED,
  COMPANY_SHARE_FAILED,
  COMPANY_SHARE_REFUSED,
  COMPANY_SHARED,
  COMPANY_UNAVAILABLE,
  companySharePreview,
  companyStatusLine
} from '../features/custom-mcp/company-link'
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

function badPath(value: string): boolean {
  return value.includes('..') || value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value)
}

function readRequest(raw: unknown): { op: string; path?: string; id?: string } | null {
  if (!raw || typeof raw !== 'object') return null
  const rec = raw as Record<string, unknown>
  const op = rec.op
  if (op === 'company-status') return { op }
  if (op === 'bind-server') {
    if (typeof rec.id !== 'string' || !CUSTOM_MCP_ID.test(rec.id)) return null
    return { op, id: rec.id }
  }
  if (op !== 'status' && op !== 'reorganize' && op !== 'restore' && op !== 'share' && op !== 'share-preview') {
    return null
  }
  if (op === 'share' || op === 'share-preview') {
    if (typeof rec.path !== 'string' || rec.path.length === 0 || badPath(rec.path)) return null
    return { op, path: rec.path }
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
  deps.ipcMain.handle(BRAIN_STRUCTURE_IPC, async (event, raw: unknown): Promise<BrainStructureView> => {
    deps.assertMainWindow(event)
    if (!deps.requireAuth()) return EMPTY
    const request = readRequest(raw)
    if (!request) return { ...EMPTY, error: 'invalid' }
    if (request.op === 'status') return foundationStatus(deps.settings())
    if (request.op === 'reorganize') {
      startReorganize(deps.settings())
      return { ok: true, line: 'Reorganizing the brain.', items: [], progress: 'Reorganizing the brain.' }
    }
    if (request.op === 'restore') {
      startRestore(deps.settings())
      return {
        ok: true,
        line: 'Restoring the previous layout.',
        items: [],
        progress: 'Restoring the previous layout.'
      }
    }
    if (request.op === 'company-status') {
      return { ok: true, line: await companyStatusLine(), items: [], progress: '' }
    }
    if (request.op === 'bind-server') {
      const bound = await bindCompanyServer(request.id ?? '')
      return bound.ok
        ? { ok: true, line: COMPANY_CONNECTED, items: [], progress: '' }
        : { ok: false, error: 'unavailable', line: '', items: [], progress: '' }
    }
    if (!request.path) return { ...EMPTY, error: 'invalid' }
    const root = foundationRoot(deps.settings())
    if (!root) return { ...EMPTY, error: 'unavailable', line: COMPANY_UNAVAILABLE }
    const page = await diskPage(root, request.path)
    if (!page) return { ...EMPTY, error: 'invalid', line: COMPANY_SHARE_FAILED }
    if (page.transcript || page.confidential) {
      return { ok: false, error: 'refused', line: COMPANY_SHARE_REFUSED, items: [], progress: '' }
    }
    if (request.op === 'share-preview') {
      const preview = await companySharePreview(page)
      const refused = !preview.ok && preview.error === 'refused' ? COMPANY_SHARE_REFUSED : ''
      return preview.ok
        ? { ok: true, line: preview.preview, items: [], progress: '' }
        : { ok: false, error: preview.error, line: refused, items: [], progress: '' }
    }
    const brain = installedCompanyBrain()
    if (!brain) {
      return { ok: false, error: 'unavailable', line: COMPANY_UNAVAILABLE, items: [], progress: '' }
    }
    const owner = typeof event.sender?.id === 'number' ? event.sender.id : undefined
    const shared = await shareToCompanyBrain(
      brain,
      page,
      owner === undefined ? undefined : { ownerWebContentsId: owner }
    )
    if (shared.ok) return { ok: true, line: COMPANY_SHARED, items: [], progress: '' }
    if (!brain.connected()) {
      return { ok: false, error: 'unavailable', line: COMPANY_UNAVAILABLE, items: [], progress: '' }
    }
    return { ok: false, error: 'refused', line: COMPANY_SHARE_FAILED, items: [], progress: '' }
  })
}

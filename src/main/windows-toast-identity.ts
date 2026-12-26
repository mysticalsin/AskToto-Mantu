/**
 * Windows toast identity.
 *
 * A native notification is delivered only when the process AppUserModelID matches a
 * Start Menu shortcut. NSIS writes that shortcut from the packaged appId. A portable
 * exe has no installer shortcut, so the first Windows launch creates one. macOS does
 * not get a shortcut, and an installed build keeps the shortcut NSIS already wrote.
 */
import { mkdir as makeDirectory, stat } from 'node:fs/promises'
import { win32 } from 'node:path'

export const SHIPPING_TOAST_APP_USER_MODEL_ID = 'com.mantu.asktoto'
export const QA_TOAST_APP_USER_MODEL_ID = 'com.mantu.asktoto.qa'

const PORTABLE_SHORTCUT_NAME = 'Metis Portable'
const SHORTCUT_TIMEOUT_MS = 2000
const PACKAGED_APP_ID = /^com\.mantu\.asktoto(\.qa)?$/
const PORTABLE_EXE_NAME = /^Metis-Portable[^<>:"|?*\u0000-\u001f]*\.exe$/i
const DRIVE_ABSOLUTE = /^[A-Za-z]:[\\/]/
const START_MENU_TAIL = ['microsoft', 'windows', 'start menu', 'programs']
const SILENT_REASONS = new Set(['not-windows', 'not-portable', 'already-present', 'create', 'unpackaged'])
const TIMEOUT_MESSAGE = 'portable toast shortcut timed out'

export function toastAppUserModelId(qaIdentity: boolean): string {
  return qaIdentity ? QA_TOAST_APP_USER_MODEL_ID : SHIPPING_TOAST_APP_USER_MODEL_ID
}

export interface PortableShortcutQuery {
  platform: string
  env: NodeJS.ProcessEnv
  appUserModelId: string
  programsDirectory: string
}

export interface PortableShortcutPlan {
  write: boolean
  reason: 'not-windows' | 'not-portable' | 'unsafe-target' | 'unsafe-id' | 'unsafe-programs-directory' | 'create'
  shortcutPath: string
  appUserModelId: string
  targetPath: string
  workingDirectory: string
}

export interface ShortcutWrite {
  target: string
  cwd: string
  description: string
  appUserModelId: string
}

export interface ShortcutRead {
  target?: string
  cwd?: string
  appUserModelId?: string
}

export interface PortableShortcutIo {
  platform: string
  env: NodeJS.ProcessEnv
  programsDirectory: string
  /** False skips the shortcut. Omitted means the caller already decided this launch may write. */
  packaged?: boolean
  mkdir: (dir: string) => Promise<void>
  fileExists: (target: string) => Promise<boolean>
  readShortcut: (shortcutPath: string) => Promise<ShortcutRead | null>
  writeShortcut: (shortcutPath: string, details: ShortcutWrite) => boolean
  warn: (message: string) => void
  timeoutMs?: number
}

export interface PortableShortcutResult {
  status: 'skipped' | 'written' | 'failed'
  reason: string
}

interface ShortcutShell {
  writeShortcutLink: (shortcutPath: string, operation: 'create', options: ShortcutWrite) => boolean
  readShortcutLink: (shortcutPath: string) => ShortcutRead
}

interface AppDataPath {
  getPath: (name: 'appData') => string
  isPackaged?: boolean
}

interface StopGate {
  stop: boolean
}

interface WarnLog {
  warn: (message: string) => void
}

export function planPortableToastShortcut(query: PortableShortcutQuery): PortableShortcutPlan {
  const empty = {
    write: false,
    shortcutPath: '',
    appUserModelId: query.appUserModelId,
    targetPath: '',
    workingDirectory: ''
  }
  if (query.platform !== 'win32') return { ...empty, reason: 'not-windows' }
  const target = portableExecutableTarget(query.env)
  if (target === 'absent') return { ...empty, reason: 'not-portable' }
  if (target === 'unsafe') return { ...empty, reason: 'unsafe-target' }
  if (!PACKAGED_APP_ID.test(query.appUserModelId)) return { ...empty, reason: 'unsafe-id' }
  const programs = safeProgramsDirectory(query.programsDirectory)
  if (!programs) return { ...empty, reason: 'unsafe-programs-directory' }
  return {
    write: true,
    reason: 'create',
    shortcutPath: win32.join(programs, `${PORTABLE_SHORTCUT_NAME}.lnk`),
    appUserModelId: query.appUserModelId,
    targetPath: target.path,
    workingDirectory: target.dir
  }
}

export async function portableToastShortcut(
  appUserModelId: string,
  io: PortableShortcutIo
): Promise<PortableShortcutResult> {
  try {
    if (io.packaged === false) return finish(io, { status: 'skipped', reason: 'unpackaged' })
    const deadline = deadlineMs(io.timeoutMs)
    if (deadline === 'invalid') return finish(io, { status: 'failed', reason: 'timeout' })
    const plan = planPortableToastShortcut({
      platform: io.platform,
      env: io.env,
      appUserModelId,
      programsDirectory: io.programsDirectory
    })
    if (!plan.write) return finish(io, { status: 'skipped', reason: plan.reason })
    const gate: StopGate = { stop: false }
    return finish(io, await withDeadline(prepareShortcut(io, plan, gate), deadline, gate))
  } catch (error) {
    const timedOut = error instanceof Error && error.message === TIMEOUT_MESSAGE
    return finish(io, { status: 'failed', reason: timedOut ? 'timeout' : 'error' })
  }
}

export function portableShortcutIo(app: AppDataPath, shell: ShortcutShell, log: WarnLog): PortableShortcutIo {
  return {
    platform: process.platform,
    env: process.env,
    programsDirectory: programsDirectory(app),
    ...(typeof app.isPackaged === 'boolean' ? { packaged: app.isPackaged } : {}),
    mkdir: async (dir) => {
      await makeDirectory(dir, { recursive: true })
    },
    fileExists: async (target) => {
      try {
        const info = await stat(target)
        return info.isFile()
      } catch {
        return false
      }
    },
    readShortcut: async (shortcutPath) => {
      try {
        return shell.readShortcutLink(shortcutPath)
      } catch {
        return null
      }
    },
    writeShortcut: (shortcutPath, details) => shell.writeShortcutLink(shortcutPath, 'create', details),
    warn: (message) => log.warn(message)
  }
}

function programsDirectory(app: AppDataPath): string {
  try {
    return win32.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs')
  } catch {
    return ''
  }
}

function deadlineMs(value: number | undefined): number | 'invalid' {
  if (value === undefined) return SHORTCUT_TIMEOUT_MS
  if (!Number.isFinite(value) || value <= 0) return 'invalid'
  return value
}

async function prepareShortcut(
  io: PortableShortcutIo,
  plan: PortableShortcutPlan,
  gate: StopGate
): Promise<PortableShortcutResult> {
  if (!(await io.fileExists(plan.targetPath))) return { status: 'failed', reason: 'missing-target' }
  if (gate.stop) return { status: 'failed', reason: 'timeout' }
  const current = await io.readShortcut(plan.shortcutPath)
  if (gate.stop) return { status: 'failed', reason: 'timeout' }
  if (sameShortcut(current, plan)) return { status: 'skipped', reason: 'already-present' }
  await io.mkdir(win32.dirname(plan.shortcutPath))
  if (gate.stop) return { status: 'failed', reason: 'timeout' }
  const wrote = io.writeShortcut(plan.shortcutPath, {
    target: plan.targetPath,
    cwd: plan.workingDirectory,
    description: 'Metis',
    appUserModelId: plan.appUserModelId
  })
  if (!wrote) return { status: 'failed', reason: 'write-failed' }
  return { status: 'written', reason: 'create' }
}

function finish(io: PortableShortcutIo, result: PortableShortcutResult): PortableShortcutResult {
  if (!SILENT_REASONS.has(result.reason)) warnSafe(io.warn, result.reason)
  return result
}

function warnSafe(warn: (message: string) => void, reason: string): void {
  try {
    warn(`[boot] portable toast shortcut ${reason}`)
  } catch {
    // A logging failure must not block the first window.
  }
}

async function withDeadline<T>(work: Promise<T>, ms: number, gate: StopGate): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          gate.stop = true
          reject(new Error(TIMEOUT_MESSAGE))
        }, ms)
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function sameShortcut(current: ShortcutRead | null, plan: PortableShortcutPlan): boolean {
  if (!current?.target || !current.cwd || !current.appUserModelId) return false
  return (
    current.appUserModelId === plan.appUserModelId &&
    pathsMatch(current.target, plan.targetPath) &&
    pathsMatch(current.cwd, plan.workingDirectory)
  )
}

function pathsMatch(left: string, right: string): boolean {
  if (!isDriveAbsolute(left) || !isDriveAbsolute(right)) return left.toLowerCase() === right.toLowerCase()
  return win32.resolve(left).toLowerCase() === win32.resolve(right).toLowerCase()
}

function portableExecutableTarget(env: NodeJS.ProcessEnv): { path: string; dir: string } | 'absent' | 'unsafe' {
  const file = env.PORTABLE_EXECUTABLE_FILE
  const dir = env.PORTABLE_EXECUTABLE_DIR
  const fileText = typeof file === 'string' ? file : ''
  const dirText = typeof dir === 'string' ? dir : ''
  if (fileText.length === 0 && dirText.length === 0) return 'absent'
  if (typeof file !== 'string' || typeof dir !== 'string') return 'unsafe'
  if (file.length === 0 || dir.length === 0) return 'unsafe'
  if (hasControlChar(file) || hasControlChar(dir)) return 'unsafe'
  if (!isDriveAbsolute(file) || !isDriveAbsolute(dir)) return 'unsafe'
  const resolvedFile = win32.resolve(file)
  const resolvedDir = win32.resolve(dir)
  const base = win32.basename(resolvedFile)
  if (!PORTABLE_EXE_NAME.test(base)) return 'unsafe'
  if (!isDriveAbsolute(resolvedFile) || !isDriveAbsolute(resolvedDir)) return 'unsafe'
  if (win32.dirname(resolvedFile).toLowerCase() !== resolvedDir.toLowerCase()) return 'unsafe'
  return { path: resolvedFile, dir: resolvedDir }
}

function safeProgramsDirectory(dir: string): string | null {
  if (typeof dir !== 'string' || dir.length === 0 || hasControlChar(dir) || !isDriveAbsolute(dir)) return null
  const resolved = win32.resolve(dir)
  if (!isDriveAbsolute(resolved)) return null
  const tail = resolved.split('\\').filter(Boolean).slice(-4).map((part) => part.toLowerCase())
  if (tail.join('\\') !== START_MENU_TAIL.join('\\')) return null
  return resolved
}

function isDriveAbsolute(value: string): boolean {
  return DRIVE_ABSOLUTE.test(value)
}

function hasControlChar(value: string): boolean {
  return /[\u0000-\u001f]/.test(value)
}

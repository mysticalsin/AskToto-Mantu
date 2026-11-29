import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getGraphToken } from './auth'
import { auditTeamsPresenceLeave } from './logger'
import { getSettings } from './store'
import { setPresenceHeld } from './teams-presence-claim'
import {
  createTeamsPresenceLeave,
  installTeamsPresenceQuit,
  leaveBefore,
  type TeamsPresenceLeave
} from './teams-presence-leave'
import { currentTeamsMeetingTarget } from './teams-meeting-notice'
import type { QuitListenerTarget } from './lifecycle/quit-listeners'

function userDataDir(): string {
  const { app } = require('electron') as typeof import('electron')
  return app.getPath('userData')
}

const io = {
  async read(path: string): Promise<string | null> {
    try {
      return await readFile(path, 'utf8')
    } catch {
      return null
    }
  },
  async write(path: string, text: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true })
    const tmp = join(dirname(path), `.${randomUUID()}.tmp`)
    await writeFile(tmp, text, { mode: 0o600 })
    await rename(tmp, path)
  },
  async remove(path: string): Promise<void> {
    await rm(path, { force: true })
  }
}

export const teamsPresenceLeave: TeamsPresenceLeave = createTeamsPresenceLeave({
  dir: userDataDir,
  config: () => {
    const settings = getSettings()
    return {
      url: settings.teamsPresenceUrl,
      scope: settings.teamsPresenceScope,
      noticeOn: settings.teamsChatNotice === true
    }
  },
  getToken: async (scope) => {
    try {
      return await getGraphToken([scope])
    } catch {
      return null
    }
  },
  fetch: (url, init) => fetch(url, init as RequestInit | undefined),
  meeting: () => currentTeamsMeetingTarget(),
  randomId: () => randomUUID(),
  audit: () => auditTeamsPresenceLeave(),
  io
})

setPresenceHeld(() => teamsPresenceLeave.heldThisListen())

type QuitApp = QuitListenerTarget & {
  quit(): void
  isReady?: () => boolean
  whenReady?: () => Promise<void>
}

/** Quit leave, plus a launch leave for any session a crash left behind. */
export function installTeamsPresenceLifecycle(app: QuitApp): void {
  installTeamsPresenceQuit(app, teamsPresenceLeave)
  const ready = app.isReady?.() ? Promise.resolve() : (app.whenReady?.() ?? Promise.resolve())
  void ready.then(() => teamsPresenceLeave.leaveStale())
}

export async function leaveTeamsPresenceBefore(drop: () => void): Promise<void> {
  await leaveBefore(teamsPresenceLeave, drop)
}

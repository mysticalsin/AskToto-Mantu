// Static import of @dust-tt/client. The main process is bytecode-compiled; a dynamic import() throws
// "A dynamic import callback was not specified" and used to break every Dust call in the built app.
// This module is the only place that constructs DustAPI. Ask, the coach and sign-in all use it.
import { DustAPI, type LoggerInterface } from '@dust-tt/client'
import { mainLog } from '../logger'
import { dustClientLogLine, scrubDustLogText } from './dust-log'

export { dustClientLogLine, scrubDustLogText }

export function createDustClientLogger(secret: string): LoggerInterface {
  const write = (level: 'info' | 'warn' | 'silly', args: Record<string, unknown>, message: string): void => {
    try {
      const line = dustClientLogLine(args, message, secret)
      if (line === null) return
      mainLog[level]('[dust-client]', line)
    } catch {
      /* logging must never throw into a Dust call */
    }
  }
  return {
    error: (args, message) => write('warn', args, message),
    warn: (args, message) => write('warn', args, message),
    info: (args, message) => write('info', args, message),
    trace: (args, message) => write('silly', args, message)
  }
}

export interface DustClientCreds {
  apiKey: string
  workspaceId: string
  baseURL?: string
}

/** Naming the library is what loads it: see LAZY_SDK_IMPORTS in electron.vite.config.ts. */
export const loadDustLibrary = (): unknown => 'mock' in DustAPI

export function createDustApi(creds: DustClientCreds): DustAPI {
  return new DustAPI(
    { url: creds.baseURL || 'https://dust.tt' },
    { workspaceId: creds.workspaceId, apiKey: creds.apiKey },
    createDustClientLogger(creds.apiKey)
  )
}

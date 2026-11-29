import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { operatorReportIntakeUrl, sendProductReport } from '../../shared/product-report'

export function decideCrashRestart(input: { crashesInWindow: number }): 'restart' | 'fallback' {
  return input.crashesInWindow <= 1 ? 'restart' : 'fallback'
}

export function crashDialogButtons(decision: 'restart' | 'fallback'): {
  buttons: string[]
  defaultId: number
  cancelId: number
  detail: string
} {
  if (decision === 'fallback') {
    return {
      buttons: ['Continue'],
      defaultId: 0,
      cancelId: 0,
      detail:
        'A crash report was saved to your Métis data folder. Métis will stay open and will not relaunch again this minute.'
    }
  }
  return {
    buttons: ['Relaunch Métis', 'Continue'],
    defaultId: 1,
    cancelId: 1,
    detail: 'A crash report was saved to your Métis data folder. Relaunch now, or keep going.'
  }
}

export function countCrashesInWindow(
  entries: { name: string; mtimeMs: number }[],
  now: number,
  windowMs = 60_000
): number {
  return entries.filter(
    (entry) =>
      entry.name.startsWith('crash-') &&
      entry.name.endsWith('.log') &&
      now >= entry.mtimeMs &&
      now - entry.mtimeMs <= windowMs
  ).length
}

/** Counts recent crash logs in a data directory. A missing directory counts as one crash. */
export async function countCrashLogs(dir: string, now = Date.now()): Promise<number> {
  try {
    const names = await readdir(dir)
    const entries = await Promise.all(
      names.map(async (name) => ({ name, mtimeMs: (await stat(join(dir, name))).mtimeMs }))
    )
    return countCrashesInWindow(entries, now)
  } catch {
    return 1
  }
}

export function buildCrashPayload(input: {
  version: string
  os: string
  errorName: string
  stack: string
  intakeOk: boolean
  /** Accepted and dropped. A crash report must not carry meeting content or credentials. */
  transcript?: string
  token?: string
  authorization?: string
}): { version: string; os: string; errorName: string; stack: string; delivered: boolean } {
  const { version, os, errorName, stack, intakeOk } = input
  return {
    version,
    os,
    errorName,
    stack,
    delivered: intakeOk === true
  }
}

export async function deliverCrashReport(input: {
  version: string
  os: string
  errorName: string
  stack: string
  operatorUrl?: string | null
  fetchImpl?: typeof fetch
}): Promise<boolean> {
  const result = await sendProductReport(
    {
      kind: 'bug',
      title: input.errorName || 'Crash',
      body: input.stack || input.errorName || 'Crash',
      diagnostic: {
        version: input.version,
        os: input.os,
        lines: [input.errorName, input.stack].filter((line) => line.trim().length > 0)
      }
    },
    { intakeUrl: operatorReportIntakeUrl(input.operatorUrl), fetchImpl: input.fetchImpl }
  )
  return result.ok === true && result.sent === true
}

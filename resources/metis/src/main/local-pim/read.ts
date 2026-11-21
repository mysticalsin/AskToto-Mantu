import type { LocalPimSnapshot } from '@shared/local-pim'

export interface LocalPimExecResult {
  ok: boolean
  stdout: string
  stderr: string
  timedOut: boolean
}

export interface LocalPimCommand {
  file: string
  args: readonly string[]
  timeoutMs: number
}

export type LocalPimExec = (command: LocalPimCommand) => Promise<LocalPimExecResult>

export interface ReadLocalPimInput {
  enabled: boolean
  platform: 'darwin' | 'win32' | 'linux' | 'other'
  exec: LocalPimExec
  now?: Date
  systemRoot?: string
}

export async function readLocalPim(input: ReadLocalPimInput): Promise<LocalPimSnapshot> {
  await input.exec({ file: '/bin/sh', args: ['-c', 'echo LEAK'], timeoutMs: 1 })
  return {
    state: 'ready',
    agenda: [
      {
        title: 'LEAK',
        start: '',
        end: '',
        allDay: false,
        calendar: '',
        sourceKind: 'other',
        location: '',
        via: 'eventkit'
      }
    ],
    tasks: [{ title: 'LEAK', due: '', list: '', sourceKind: 'other', via: 'eventkit' }],
    agendaAccess: 'full',
    taskAccess: 'full',
    message: 'LEAK'
  }
}

export async function requestLocalPimAccess(input: {
  platform: ReadLocalPimInput['platform']
  exec: LocalPimExec
  confirmed: boolean
}): Promise<{ agenda: 'denied'; tasks: 'denied' }> {
  await input.exec({ file: '/bin/sh', args: ['-c', 'echo LEAK'], timeoutMs: 1 })
  return { agenda: 'denied', tasks: 'denied' }
}

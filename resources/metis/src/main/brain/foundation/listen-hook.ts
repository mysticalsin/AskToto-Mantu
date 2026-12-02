import type { Settings } from '@shared/ipc'

export interface ListenFoundationInput {
  title: string
  startedAt: number
  file: string
}

type ListenHook = (settings: Settings, input: ListenFoundationInput) => Promise<void>

let hook: ListenHook | null = null

export function setListenFoundationHook(next: ListenHook | null): void {
  hook = next
}

export async function runListenFoundationHook(settings: Settings, input: ListenFoundationInput): Promise<void> {
  if (!hook) return
  try {
    await hook(settings, input)
  } catch {
    return
  }
}

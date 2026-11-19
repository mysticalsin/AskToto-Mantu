import type { PublicSettings } from '@shared/ipc'

export function OnDeviceRetiredNoticeView(_props: {
  managed: boolean
  confirming: boolean
  onSwitch: () => void
  onConfirm: () => void
  onCancel: () => void
}): JSX.Element | null {
  return null
}

export function OnDeviceRetiredNotice(_props: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void | Promise<void>
}): JSX.Element | null {
  return null
}

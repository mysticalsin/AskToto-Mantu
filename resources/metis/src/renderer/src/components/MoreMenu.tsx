import { modeLabel, type ConversationMode, type CustomMode } from '@shared/ipc'

/**
 * Words for the actions that used to sit in an unlabelled bar menu. The bar shows these as its own controls.
 * Capture screen and Listen stay on the bar.
 */
export type MoreMenuItemId = 'mode' | 'thinking' | 'spotlight' | 'share' | 'history' | 'agenda' | 'settings'

export interface MoreMenuItem {
  id: MoreMenuItemId
  label: string
  /** Current value in words ("General", "On", "Off"); absent for plain actions. */
  value?: string
  /** One plain sentence under the label, when the item needs it. */
  hint?: string
  disabled?: boolean
}

export function moreMenuItems(input: {
  mode: ConversationMode
  customModes?: CustomMode[]
  thinkingOn: boolean
  spotlightReady: boolean
  /** contentProtection: true = hidden from screen share. */
  stealth: boolean
  stealthLocked: boolean
  canOpenAgenda: boolean
}): MoreMenuItem[] {
  const items: MoreMenuItem[] = [
    { id: 'mode', label: 'Mode', value: modeLabel(input.mode, input.customModes) },
    {
      id: 'thinking',
      label: 'Deep thinking',
      value: input.thinkingOn ? 'On' : 'Off',
      hint: 'Slower, more careful answers'
    },
    {
      id: 'spotlight',
      label: 'Find similar past deals',
      hint: input.spotlightReady
        ? 'Find a reference for what is on screen'
        : 'Needs Dust sign-in'
    },
    {
      id: 'share',
      label: 'Show in screen share',
      value: input.stealth ? 'Off' : 'On',
      hint: input.stealthLocked
        ? 'Set by your organization'
        : input.stealth
          ? 'Others on the call cannot see Métis'
          : 'Others on the call can see Métis',
      disabled: input.stealthLocked
    },
    { id: 'history', label: 'History' }
  ]
  if (input.canOpenAgenda) items.push({ id: 'agenda', label: "Today's agenda" })
  items.push({ id: 'settings', label: 'Settings' })
  return items
}

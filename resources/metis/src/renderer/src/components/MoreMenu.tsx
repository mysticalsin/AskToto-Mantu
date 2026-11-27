import { useState } from 'react'
import { Brain, CalendarDays, ChevronRight, Eye, FileSearch, History, LayoutGrid, Settings } from 'lucide-react'
import { modeLabel, type ConversationMode, type CustomMode } from '@shared/ipc'
import { ModePicker } from './ModePicker'

/**
 * The bar's "More" menu (feature 003, US3): everything that used to be an unlabelled icon on the bar, each with a text
 * label and, for switches, its state in words. Capture screen and Listen stay on the bar.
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

const ICONS: Record<MoreMenuItemId, typeof Brain> = {
  mode: LayoutGrid,
  thinking: Brain,
  spotlight: FileSearch,
  share: Eye,
  history: History,
  agenda: CalendarDays,
  settings: Settings
}

export function MoreMenu(props: {
  items: MoreMenuItem[]
  mode: ConversationMode
  customModes?: CustomMode[]
  onSetMode: (m: ConversationMode) => void
  onPick: (id: Exclude<MoreMenuItemId, 'mode'>) => void
}): JSX.Element {
  const [modesOpen, setModesOpen] = useState(false)
  return (
    <div role="menu" aria-label="More" data-more-menu className="flex w-[264px] flex-col gap-0.5">
      {props.items.map((item) => {
        const Icon = ICONS[item.id]
        const isMode = item.id === 'mode'
        return (
          <div key={item.id} className="flex flex-col">
            <button
              type="button"
              role="menuitem"
              data-more-item={item.id}
              disabled={item.disabled}
              aria-expanded={isMode ? modesOpen : undefined}
              onClick={() =>
                isMode ? setModesOpen((o) => !o) : props.onPick(item.id as Exclude<MoreMenuItemId, 'mode'>)
              }
              className={
                'no-drag focus-ring flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 ' +
                'text-left transition-colors hover:bg-[var(--glass-fill-strong)] ' +
                'disabled:cursor-not-allowed disabled:opacity-60'
              }
            >
              <Icon size={15} aria-hidden="true" className="shrink-0 text-[color:var(--color-ink-3)]" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-[13px] text-[color:var(--color-ink)]">{item.label}</span>
                {item.hint && <span className="truncate text-[11px] text-[color:var(--color-ink-3)]">{item.hint}</span>}
              </span>
              {item.value && <span className="text-[12px] text-[color:var(--color-ink-2)]">{item.value}</span>}
              {isMode && (
                <ChevronRight
                  size={13}
                  aria-hidden="true"
                  className={'text-[color:var(--color-ink-3)] transition-transform' + (modesOpen ? ' rotate-90' : '')}
                />
              )}
            </button>
            {isMode && modesOpen && (
              <div className="px-1 pb-1">
                <ModePicker mode={props.mode} onChange={props.onSetMode} customModes={props.customModes} size="sm" />
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

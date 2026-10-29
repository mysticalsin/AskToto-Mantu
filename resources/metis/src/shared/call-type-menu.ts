/**
 * Pure logic behind the call-type chip and menu (plan D9): grouping, keyboard movement and the "needs a call type"
 * filter. No React and no window access, so it is unit-tested in node.
 */
import {
  callTypeChoices,
  type CallTypeChoice,
  type CallTypeListItem,
  type CallTypeListResult
} from './call-type-catalog'

export interface MenuGroup {
  group: string
  choices: CallTypeChoice[]
}

/** The menu's sections in catalogue order: Sales, Recruiting, Delivery, Internal, Personal. */
export function menuGroups(): MenuGroup[] {
  const groups: MenuGroup[] = []
  for (const choice of callTypeChoices()) {
    const last = groups[groups.length - 1]
    if (last && last.group === choice.group) last.choices.push(choice)
    else groups.push({ group: choice.group, choices: [choice] })
  }
  return groups
}

/** The label that is currently in force, in the form the menu's values use, or null when none is. */
export function currentValue(item: CallTypeListItem | undefined): string | null {
  if (!item || item.needsClassification || item.category === 'unknown') return null
  return item.subtype ? `${item.category}/${item.subtype}` : item.category
}

export type MenuKeyAction =
  | { kind: 'focus'; index: number }
  | { kind: 'close'; restoreFocus: boolean }
  | { kind: 'none' }

/** Arrow keys wrap, Home/End jump, Escape closes and returns focus, Tab closes and lets focus move on. */
export function menuKey(key: string, index: number, count: number): MenuKeyAction {
  if (count <= 0) return { kind: 'close', restoreFocus: true }
  switch (key) {
    case 'ArrowDown':
      return { kind: 'focus', index: (index + 1 + count) % count }
    case 'ArrowUp':
      return { kind: 'focus', index: (index - 1 + count) % count }
    case 'Home':
      return { kind: 'focus', index: 0 }
    case 'End':
      return { kind: 'focus', index: count - 1 }
    case 'Escape':
      return { kind: 'close', restoreFocus: true }
    case 'Tab':
      return { kind: 'close', restoreFocus: false }
    default:
      return { kind: 'none' }
  }
}

/** Files that still wait for the user to classify them. */
export function filesNeedingCallType(map: CallTypeListResult): string[] {
  return Object.entries(map)
    .filter(([, v]) => v.needsClassification)
    .map(([file]) => file)
}

/** The list the user sees: everything, or only the meetings that need a call type. */
export function applyNeedsFilter<T extends { file: string }>(
  items: readonly T[],
  map: CallTypeListResult,
  only: boolean
): T[] {
  return only ? items.filter((i) => map[i.file]?.needsClassification) : [...items]
}

export function needsFilterLabel(count: number): string {
  return `Needs a call type (${count})`
}

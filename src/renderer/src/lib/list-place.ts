/**
 * Where the person was in the History list, kept for Back from a meeting opened there: the search text, the call
 * type filter, 'Show all' and the scroll position. App rebuilds the list on the way back. Any other way to History
 * starts fresh.
 */
import { useLayoutEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import type { RendererView } from '@shared/renderer-view'

const place = { q: '', needsCallType: false, showAll: false, top: 0 }
/** True from leaving History for a meeting until History is shown again or another view is opened. */
let back = false

/** Told of every view change (useTransitionView). */
export function keepListPlace(from: RendererView, to: RendererView): void {
  if (from === to) return
  if (from === 'history' && to === 'review') back = true
  else if (from !== 'review' || to !== 'history') back = false
}

/** True when `node` is the list or a box around it: in the window the panel around the list is what scrolls. */
function holds(node: Node, list: Node): boolean {
  for (let at: Node | null = list; at; at = at.parentNode) if (at === node) return true
  return false
}

/** State of the History page that is still there after Back; any other way to the page starts it at `fresh`. */
export function usePlaceState<K extends 'q' | 'needsCallType' | 'showAll'>(
  key: K,
  fresh: (typeof place)[K]
): [(typeof place)[K], Dispatch<SetStateAction<(typeof place)[K]>>] {
  const [value, setValue] = useState<(typeof place)[K]>(() => (back ? place[key] : fresh))
  useLayoutEffect(() => {
    place[key] = value
  }, [key, value])
  return [value, setValue]
}

/** 'Show all' of the History list; the list in `listRef` returns to its place once `ready` (every row is in). */
export function useListPlace(
  listRef: RefObject<HTMLDivElement>,
  ready: boolean
): [boolean, Dispatch<SetStateAction<boolean>>] {
  const [showAll, setShowAll] = usePlaceState('showAll', false)
  const [keptTop] = useState(() => (back ? place.top : 0))
  const pending = useRef(keptTop)
  useLayoutEffect(() => {
    back = false
    place.top = pending.current
    // Followed as the person scrolls: once the view is switching, the list has lost its height and reads 0.
    const follow = (event: Event): void => {
      const box = event.target as HTMLElement
      if (listRef.current && holds(box, listRef.current)) place.top = box.scrollTop
    }
    document.addEventListener('scroll', follow, true)
    return () => document.removeEventListener('scroll', follow, true)
  }, [listRef])
  useLayoutEffect(() => {
    if (!ready || !pending.current) return
    // The first box from the list outwards that takes the position is the one that scrolls.
    for (let box = listRef.current as HTMLElement | null; box?.nodeType === 1; box = box.parentNode as HTMLElement) {
      box.scrollTop = pending.current
      if (box.scrollTop) break
    }
    pending.current = 0
  }, [ready, listRef])
  return [showAll, setShowAll]
}

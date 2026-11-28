/**
 * A plain click on a link in this window does not leave the page: the window blocks its own navigation,
 * and that click does not open a new window either. The address is handed to window.open, which the
 * main process already accepts or refuses. A modified click is left alone.
 */
export function clickedLinkHref(input: {
  defaultPrevented: boolean
  button: number
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  href: string | null
}): string | null {
  if (input.defaultPrevented || input.button !== 0) return null
  if (input.metaKey || input.ctrlKey || input.shiftKey || input.altKey) return null
  if (!input.href || input.href.startsWith('#')) return null
  return input.href
}

export function openClickedLink(event: MouseEvent): void {
  const target = event.target
  if (!(target instanceof Element)) return
  const anchor = target.closest('a[href]')
  if (!(anchor instanceof HTMLAnchorElement)) return
  const href = clickedLinkHref({
    defaultPrevented: event.defaultPrevented,
    button: event.button,
    metaKey: event.metaKey,
    ctrlKey: event.ctrlKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    href: anchor.getAttribute('href')
  })
  if (!href) return
  event.preventDefault()
  window.open(href, '_blank', 'noopener,noreferrer')
}

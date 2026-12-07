/** macOS is the only platform whose notifications take action buttons. Others omit the key. */
export function darwinNoticeActions(
  actions: { text: string }[] | undefined
): { type: 'button'; text: string }[] | undefined {
  if (process.platform !== 'darwin' || !actions || actions.length === 0) return undefined
  return actions.map((action) => ({ type: 'button' as const, text: action.text }))
}

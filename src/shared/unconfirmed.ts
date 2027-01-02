/** Appended to a fact a later statement disputes. Nobody said it: whatever compares or searches a fact drops it. */
export const UNCONFIRMED = ' (unconfirmed)'

export const withoutUnconfirmed = (text: string): string => text.split(UNCONFIRMED).join('')

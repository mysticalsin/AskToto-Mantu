/**
 * A policy file as text. Windows PowerShell 5.1 and some editors save UTF-8 with a byte order mark, which
 * JSON.parse refuses: without this the whole policy would be dropped.
 */
export const policyText = (text: string): string => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)

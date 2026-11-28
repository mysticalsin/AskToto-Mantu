const URL = /https?:/i

/** The Connections row shows only the short status line. A URL or a long string is a failed status. */
export function safeCompanyLine(line: string): string {
  if (typeof line !== 'string') return 'Company knowledge is unavailable.'
  const text = line.replace(/\s+/g, ' ').trim()
  if (!text || text.length > 240 || URL.test(text)) return 'Company knowledge is unavailable.'
  return text
}

/** Off is the default until the user or an admin policy adds the connection. */
export function companyKnowledgeStatus(line: string): string {
  const safe = safeCompanyLine(line)
  if (safe === 'Off') return 'Off until you add a company knowledge connection.'
  return safe
}

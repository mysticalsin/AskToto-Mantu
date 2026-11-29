/** Desktop product reports. Nothing is sent unless a real intake URL is configured. */

export type ProductReportKind = 'bug' | 'feature'

export interface ProductReportDiagnostic {
  version: string
  os: string
  lines: string[]
}

export interface ProductReportDraft {
  kind: ProductReportKind
  title: string
  body: string
  note?: string
  diagnostic?: ProductReportDiagnostic
  transcript?: string
  recording?: string
  credential?: string
  token?: string
  authorization?: string
}

export interface ProductReportPayload {
  kind: ProductReportKind
  title: string
  body: string
  note?: string
  log?: ProductReportDiagnostic
}

export interface ProductReportResult {
  ok: boolean
  sent: boolean
  message: string
}

const SECRET_LINE =
  /authorization\s*:|bearer\s+\S+|transcript\s*:|recording\s*:|\bsk-[a-z0-9_-]{8,}|\beyJ[A-Za-z0-9_-]{8,}\./i

export function canSendReport(draft: Pick<ProductReportDraft, 'title' | 'body'>): boolean {
  return draft.title.trim().length > 0 && draft.body.trim().length > 0
}

function scrub(text: string): string {
  return text
    .replace(/authorization\s*:\s*\S+/gi, '[redacted]')
    .replace(/bearer\s+\S+/gi, '[redacted]')
    .replace(/\bsk-[a-z0-9_-]{8,}/gi, '[redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[redacted]')
}

function safeLines(lines: string[]): string[] {
  return lines.filter((line) => line.trim() && !SECRET_LINE.test(line)).map(scrub)
}

export function buildProductReport(draft: ProductReportDraft): ProductReportPayload {
  const payload: ProductReportPayload = {
    kind: draft.kind,
    title: scrub(draft.title.trim()),
    body: scrub(draft.body.trim())
  }
  const note = draft.note?.trim()
  if (note) payload.note = scrub(note)
  if (draft.kind === 'bug' && draft.diagnostic) {
    payload.log = {
      version: scrub(draft.diagnostic.version.trim()),
      os: scrub(draft.diagnostic.os.trim()),
      lines: safeLines(draft.diagnostic.lines)
    }
  }
  return payload
}

/** Operator base URL plus the admin report route. Empty unless that base is an explicit https URL. */
export function operatorReportIntakeUrl(operatorUrl: string | null | undefined): string {
  const base = configuredIntakeUrl(operatorUrl)
  if (!base) return ''
  const url = new URL(base)
  url.pathname = '/v1/product-reports'
  url.search = ''
  url.hash = ''
  return url.toString()
}

export function configuredIntakeUrl(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return ''
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'https:') return ''
    return url.toString()
  } catch {
    return ''
  }
}

export async function sendProductReport(
  draft: ProductReportDraft,
  opts: { intakeUrl?: string | null; fetchImpl?: typeof fetch }
): Promise<ProductReportResult> {
  const notSent = (message: string): ProductReportResult => ({ ok: false, sent: false, message })
  if (!canSendReport(draft)) return notSent('Not sent.')
  const intakeUrl = configuredIntakeUrl(opts.intakeUrl)
  if (!intakeUrl) return notSent('Not sent. No intake is configured.')
  const fetchImpl = opts.fetchImpl ?? fetch
  let response: Response
  try {
    response = await fetchImpl(intakeUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(buildProductReport(draft))
    })
  } catch {
    return notSent('Not sent.')
  }
  let accepted = false
  try {
    const body = (await response.json()) as { ok?: boolean }
    accepted = response.ok && body?.ok === true
  } catch {
    accepted = false
  }
  if (!accepted) return notSent('Not sent.')
  return { ok: true, sent: true, message: 'Sent.' }
}

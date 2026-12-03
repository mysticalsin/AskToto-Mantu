import { allowedFetch, isAllowedOutbound } from './allowlist'
import { PRESENCE_MEMO_TEXT } from './contract'
import { LOGO_DATA_URI } from './logo'

/**
 * VERIFIED from the connector authentication examples:
 * https://learn.microsoft.com/en-us/azure/bot-service/rest-api/bot-framework-rest-connector-authentication
 * (`POST https://smba.trafficmanager.net/teams/v3/conversations/{id}/activities`).
 * ASSUMED: Teams renders a data-URI image on an Adaptive Card. If the card is refused, send text only.
 */
export const TEAMS_GLOBAL_SERVICE_URL = 'https://smba.trafficmanager.net/teams/'

export function activityUrl(serviceUrl: string, threadId: string, trusted: readonly string[]): string | null {
  const base = serviceUrl.endsWith('/') ? serviceUrl : `${serviceUrl}/`
  let url: URL
  try {
    url = new URL(`v3/conversations/${encodeURIComponent(threadId)}/activities`, base)
  } catch {
    return null
  }
  if (!isAllowedOutbound(url.href, trusted)) return null
  return url.href
}

export async function postMemo(input: {
  token: string
  serviceUrl: string
  threadId: string
  trustedServiceUrls: readonly string[]
}): Promise<boolean> {
  const url = activityUrl(input.serviceUrl, input.threadId, input.trustedServiceUrls)
  if (!url) return false
  const card = await postActivity(url, input.token, cardActivity(), input.trustedServiceUrls)
  if (card === 'ok') return true
  if (card !== 'refused') return false
  const text = await postActivity(
    url,
    input.token,
    { type: 'message', text: PRESENCE_MEMO_TEXT },
    input.trustedServiceUrls
  )
  return text === 'ok'
}

export function sameServiceUrl(left: string, right: string): boolean {
  try {
    const a = new URL(left)
    const b = new URL(right)
    return a.origin === b.origin && a.pathname.replace(/\/$/, '') === b.pathname.replace(/\/$/, '')
  } catch {
    return false
  }
}

export const DEMODESK_CONSENT_PROMPT =
  'This call is being recorded by Métis. Do you consent? Reply "stop recording" at any time to stop and delete.'

function cardActivity(): { type: string; text: string; attachments: unknown[] } {
  return {
    type: 'message',
    text: PRESENCE_MEMO_TEXT,
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          body: [
            { type: 'Image', url: LOGO_DATA_URI, width: '48px', height: '48px', altText: 'Métis NoteTaker' },
            { type: 'TextBlock', text: PRESENCE_MEMO_TEXT, weight: 'Bolder', wrap: true },
            { type: 'TextBlock', text: DEMODESK_CONSENT_PROMPT, isSubtle: true, wrap: true }
          ]
        }
      }
    ]
  }
}

async function postActivity(
  url: string,
  token: string,
  body: unknown,
  trusted: readonly string[]
): Promise<'ok' | 'refused' | 'failed'> {
  const response = await allowedFetch(
    url,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body)
    },
    trusted
  )
  const status = response.status
  await response.body?.cancel()
  if (status >= 200 && status < 300) return 'ok'
  if (status === 400 || status === 406 || status === 415) return 'refused'
  return 'failed'
}

/** Per-route HMAC buckets. Heartbeats and manifest pulls are frequent but must not burst. `use` spends
 * money per call. Feedback is a small bucket: five reports per device per window. */
export const RATE_LIMITS: Record<string, number> = {
  heartbeat: 5,
  ingest: 60,
  use: 120,
  ask: 120,
  manifest: 5,
  integrations: 10,
  modelPolicy: 10,
  brainPolicy: 10,
  feedback: 5
}

export function rateBucketFor(pathname: string): { key: string; max: number } | null {
  if (pathname === '/v1/heartbeat') return { key: 'heartbeat', max: RATE_LIMITS.heartbeat }
  if (pathname === '/v1/ingest') return { key: 'ingest', max: RATE_LIMITS.ingest }
  if (pathname === '/v1/use') return { key: 'use', max: RATE_LIMITS.use }
  if (pathname === '/v1/ask') return { key: 'ask', max: RATE_LIMITS.ask }
  if (pathname === '/v1/skills/manifest') return { key: 'manifest', max: RATE_LIMITS.manifest }
  if (pathname === '/v1/integrations') return { key: 'integrations', max: RATE_LIMITS.integrations }
  if (pathname === '/v1/model-policy') return { key: 'modelPolicy', max: RATE_LIMITS.modelPolicy }
  if (pathname === '/v1/brain-policy') return { key: 'brainPolicy', max: RATE_LIMITS.brainPolicy }
  if (pathname === '/v1/feedback') return { key: 'feedback', max: RATE_LIMITS.feedback }
  return null
}

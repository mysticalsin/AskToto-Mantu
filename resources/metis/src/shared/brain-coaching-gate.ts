import type { MeetingExtraction } from './brain'

/**
 * The extraction as a reader may see it when the organisation switched coaching off: no "do differently" moments and
 * no call metrics, whatever an earlier index stored. Everything else (objections, competitors, next steps) stays.
 */
export function withoutCoaching<T extends Pick<MeetingExtraction, 'opportunity' | 'call_metrics'>>(x: T): T {
  const { call_metrics: _metrics, ...rest } = x
  return {
    ...rest,
    ...(x.opportunity ? { opportunity: { ...x.opportunity, do_differently: [] } } : {})
  } as T
}

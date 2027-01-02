/**
 * The auto-detect poll body: looks at open window titles and offers to listen when one is a call.
 * It only ever notifies. Listening starts when the person presses Listen, with the usual consent steps.
 */
import type { MeetingDetectionConfig } from '@shared/meeting-workflows'
import type { MeetingDetector } from './meeting-detector'
import { activeCallWindow, type LinkedCalendarWindow } from './smart-auto-stop-controller'

export interface CallOfferDeps {
  detector: MeetingDetector
  getConfig(): MeetingDetectionConfig
  isSignedIn(): boolean
  isListening(): boolean
  probeOpenWindowTitles(): Promise<readonly string[] | null> | readonly string[] | null
  getLinkedCalendar(now: number): LinkedCalendarWindow | null
  notify?: (title: string, body: string) => void
}

export async function offerDetectedCall(deps: CallOfferDeps): Promise<void> {
  const config = deps.getConfig()
  if (!config.autoDetectCalls || deps.isListening() || !deps.isSignedIn()) return
  const titles = await deps.probeOpenWindowTitles()
  if (!titles) return
  const event = deps.getLinkedCalendar(Date.now())
  const subject = event?.title.trim().toLowerCase() ?? ''
  // Same definition of a call window as auto-stop, so idle Teams and Zoom windows are never offered. It reads
  // window titles alone: a call with no invite counts, and the calendar entry is only a hint.
  const windowTitle = activeCallWindow(titles, subject)
  if (!windowTitle) return
  const lower = windowTitle.toLowerCase()
  const prompt = deps.detector.evaluate(
    {
      windowTitle,
      callWindow: true,
      micActive: false,
      alreadyListening: deps.isListening(),
      ...(event && subject.length >= 4 && lower.includes(subject)
        ? { calendarHint: { id: event.title, title: event.title } }
        : {})
    },
    config
  )
  if (!prompt) return
  // No window or meeting title here: a notification can show on a locked or shared screen.
  deps.notify?.(prompt.message, 'Open M\u00e9tis and press Listen if you want notes. Nothing is being recorded.')
}

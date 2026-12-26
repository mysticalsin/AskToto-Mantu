import type { AskStart, Settings } from '@shared/ipc'
import { isBrowserTarget, isSelfMetisTarget, isSensitiveScreenTarget } from '../features/screen-intelligence'
import { modelSupportsVision } from '../features/screen-ocr/visual-escalation'
import { latestAmbientVisionImage, type ScreenPreprocess } from '../screen-preprocess'

export interface LiveScreenIntelLike {
  clear: () => void
  observe: (obs: {
    timestamp: number
    appId: string
    appName: string
    windowTitle: string
    visualHash: string
    ocrLines: string[]
    privateViewOn: boolean
  }) => void
  deltas: {
    recentDeltas: (limit: number) => Array<{
      eventType: string
      application?: string
      windowTitle?: string
      addedLines: string[]
    }>
  }
}

export interface AskScreenPostOcrDeps {
  req: AskStart
  settings: Settings
  wasVisionAsk: boolean
  rawAskImage: string | undefined
  preScreenExcluded: boolean
  noScreenTextMessage: string
  screenPreprocess: ScreenPreprocess
  privateViewOn: () => boolean
  liveScreenIntel: () => LiveScreenIntelLike
  ocrCapture: {
    forget: () => void
    escalateVisual: (image: string, req: AskStart) => { escalate: boolean; reason?: string; pictureCount?: number }
  }
  logInfo: (message: string, meta?: Record<string, unknown>) => void
}

/**
 * Post-OCR privacy gate, Live Screen Intelligence observation + delta enrichment and Step-2 visual escalation.
 * Everything here stays on the device.
 * Returns `{ blocked: true }` when a vision ask hits a sensitive screen exclusion.
 */
export async function applyPostOcrScreenEnrichment(deps: AskScreenPostOcrDeps): Promise<{ blocked: boolean }> {
  const {
    req,
    settings,
    wasVisionAsk,
    rawAskImage,
    preScreenExcluded,
    noScreenTextMessage,
    screenPreprocess,
    privateViewOn,
    liveScreenIntel,
    ocrCapture,
    logInfo
  } = deps

  const rawScreenCtx: unknown = req.screenContext
  const freshScreenText = typeof rawScreenCtx === 'string' ? rawScreenCtx.trim() : ''

  if (freshScreenText && freshScreenText !== noScreenTextMessage) {
    const frontNow = screenPreprocess.foreground()
    const freshLines = freshScreenText.split('\n')
    const postScreenExclusion = isSensitiveScreenTarget({
      appId: frontNow?.windowId ?? '',
      appName: frontNow?.title ?? '',
      windowTitle: frontNow?.title ?? '',
      ocrLines: freshLines,
      privateViewOn: privateViewOn()
    })
    if (postScreenExclusion.excluded) {
      req.screenContext = undefined
      req.image = undefined
      req.visionImage = undefined
      ocrCapture.forget()
      if (postScreenExclusion.reason === 'private-view') {
        liveScreenIntel().clear()
      }
      return { blocked: wasVisionAsk }
    }

    try {
      // Never index Metis's own overlay lines into persistent screen-history SQLite when
      // content protection is off and Metis itself is the focused window.
      const selfOverlayVisible = !settings.contentProtection && isSelfMetisTarget(frontNow?.windowId, frontNow?.title)
      if (!selfOverlayVisible) {
        liveScreenIntel().observe({
          timestamp: Date.now(),
          appId: frontNow?.windowId ?? '',
          appName: frontNow?.title ?? '',
          windowTitle: frontNow?.title ?? '',
          visualHash: `screen-${Date.now().toString(16)}`,
          ocrLines: freshLines,
          privateViewOn: privateViewOn()
        })
      }
      const recentChanges = liveScreenIntel()
        .deltas.recentDeltas(4)
        .filter((d) => d.eventType !== 'initial' && d.addedLines.length > 0)
        .map((d) => `- ${d.application || d.windowTitle || 'Screen'}: ${d.addedLines.slice(0, 3).join(' | ')}`)
      if (recentChanges.length > 0 && !freshScreenText.includes('Recent screen changes:')) {
        req.screenContext = `${freshScreenText}\n\nRecent screen changes:\n${recentChanges.join('\n').slice(0, 1200)}`
      }
    } catch {
      /* keep primary OCR context intact */
    }

    const visualCandidate =
      rawAskImage ?? (req.wantsScreenContext ? (latestAmbientVisionImage(screenPreprocess) ?? undefined) : undefined)
    // Step-2 visual escalation (OCR-first, vision-only-when-needed) after all privacy checks pass.
    if ((wasVisionAsk || req.wantsScreenContext) && visualCandidate && !preScreenExcluded && !privateViewOn()) {
      const esc = ocrCapture.escalateVisual(visualCandidate, req)
      if (esc.escalate) {
        logInfo('[screen-ocr] a picture would have helped; text only sent', {
          reason: esc.reason,
          pictureCount: esc.pictureCount
        })
      }
    }
    return { blocked: false }
  }

  if ((wasVisionAsk || req.wantsScreenContext) && !preScreenExcluded && !privateViewOn()) {
    const fallbackVisual =
      rawAskImage ?? (req.wantsScreenContext ? (latestAmbientVisionImage(screenPreprocess) ?? undefined) : undefined)
    if (fallbackVisual) {
      // Pure image/chart/photo screen where Step-1 OCR found zero text: refuse zero-text pixel escalation
      // on browsers or self-focused Metis where private indicators are only detectable via OCR chrome lines.
      const frontNow = screenPreprocess.foreground()
      const zeroTextExclusion = isSensitiveScreenTarget({
        appId: frontNow?.windowId ?? '',
        appName: frontNow?.title ?? '',
        windowTitle: frontNow?.title ?? '',
        privateViewOn: privateViewOn()
      })
      const unverifiedSensitiveSurface =
        zeroTextExclusion.excluded ||
        isBrowserTarget(frontNow?.windowId, frontNow?.title) ||
        isSelfMetisTarget(frontNow?.windowId, frontNow?.title)
      if (!unverifiedSensitiveSurface && !privateViewOn()) {
        const targetPid = req.providerOverride ?? settings.provider
        const targetModel = settings.providerModels[targetPid] ?? ''
        if (!privateViewOn() && modelSupportsVision(targetPid, targetModel)) {
          const esc = ocrCapture.escalateVisual(fallbackVisual, req)
          if (esc.escalate) {
            logInfo('[screen-ocr] picture with no text; nothing sent', {
              reason: esc.reason,
              pictureCount: esc.pictureCount
            })
          }
        }
      }
    }
  }

  return { blocked: false }
}

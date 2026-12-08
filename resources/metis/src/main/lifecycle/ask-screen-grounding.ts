import { nativeImage } from 'electron'
import type { AskStart, Settings } from '@shared/ipc'
import type { ProviderId } from '@shared/providers'
import type { EmbeddedCloudflareCredential } from '../embedded-cloudflare-key'
import {
  isBrowserTarget,
  isSelfMetisTarget,
  isSensitiveScreenTarget
} from '../features/screen-intelligence'
import { clearClairicCache, extractWithClairic, selectClairicModel } from '../features/screen-ocr/clairic-ocr'
import { isGarbledOcrText } from '../features/screen-ocr/host'
import { modelSupportsVision, shouldEscalateScreenVisual } from '../features/screen-ocr/visual-escalation'
import { latestAmbientVisionImage, type ScreenPreprocess } from '../screen-preprocess'

/**
 * Downscale a screenshot base64 JPEG to <= 768px Q62 (~25-35 KB, ~336 image tokens) before uploading
 * to Cloudflare `@cf/cloudflare/clairic`.
 */
export function compactClairicImage(rawBase64: string | undefined): string | undefined {
  if (!rawBase64) return undefined
  const clean = rawBase64.trim().replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '')
  if (!clean) return undefined
  try {
    const img = nativeImage.createFromBuffer(Buffer.from(clean, 'base64'))
    if (img.isEmpty()) return clean
    const { width, height } = img.getSize()
    const edge = Math.max(width, height)
    if (edge <= 768) {
      const reencoded = img.toJPEG(62)
      return reencoded.length > 0 && reencoded.length < (clean.length * 3) / 4
        ? reencoded.toString('base64')
        : clean
    }
    const scale = 768 / edge
    const resized = img.resize({
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
      quality: 'good'
    })
    const bytes = resized.toJPEG(62)
    return bytes.length > 0 ? bytes.toString('base64') : clean
  } catch {
    return clean
  }
}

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
  getEmbeddedCloudflareCredential: () => EmbeddedCloudflareCredential | null
  getApiKey: (provider: ProviderId) => string
  logInfo: (message: string, meta?: Record<string, unknown>) => void
}

/**
 * Post-OCR privacy gate, Live Screen Intelligence observation + delta enrichment,
 * Cloudflare Clairic multimodal extraction, and Step-2 visual escalation.
 * Returns `{ blocked: true }` when a vision ask hits a sensitive screen exclusion.
 */
export async function applyPostOcrScreenEnrichment(
  deps: AskScreenPostOcrDeps
): Promise<{ blocked: boolean }> {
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
    getEmbeddedCloudflareCredential,
    getApiKey,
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
        clearClairicCache()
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
      rawAskImage ?? (req.wantsScreenContext ? latestAmbientVisionImage(screenPreprocess) ?? undefined : undefined)
    const visualNeed = shouldEscalateScreenVisual({
      ocrText: freshScreenText,
      prompt: req.prompt,
      garbled: isGarbledOcrText(freshScreenText)
    })

    const embeddedCf = getEmbeddedCloudflareCredential()
    const userCfToken = getApiKey('cloudflare')
    const cfToken = embeddedCf?.token || userCfToken || ''
    const cfBaseUrl = embeddedCf?.baseUrl || settings.cloudflareBaseUrl
    if ((wasVisionAsk || req.wantsScreenContext) && cfToken && cfBaseUrl && !preScreenExcluded && !privateViewOn()) {
      const sendImageToClairic = Boolean(visualCandidate && visualNeed.escalate)
      const clairic = await extractWithClairic({
        token: cfToken,
        cloudflareBaseUrl: cfBaseUrl,
        state: freshScreenText,
        imageBase64: sendImageToClairic ? compactClairicImage(visualCandidate) : undefined,
        question: req.prompt,
        model: selectClairicModel(sendImageToClairic),
        timeoutMs: sendImageToClairic ? 16_000 : 2_500
      })
      if (clairic && !privateViewOn()) {
        logInfo('[screen-ocr] clairic multimodal extraction', {
          model: clairic.model,
          durationMs: clairic.durationMs,
          cached: clairic.cached
        })
        const existingCtx = typeof req.screenContext === 'string' ? req.screenContext : freshScreenText
        req.screenContext = `${clairic.formatted}\n\n${existingCtx}`
      }
    }

    // Step-2 visual escalation (OCR-first, vision-only-when-needed) after all privacy checks pass.
    if ((wasVisionAsk || req.wantsScreenContext) && visualCandidate && !preScreenExcluded && !privateViewOn()) {
      const esc = ocrCapture.escalateVisual(visualCandidate, req)
      if (esc.escalate) {
        logInfo('[screen-ocr] step-2 visual escalation', {
          reason: esc.reason,
          pictureCount: esc.pictureCount
        })
      }
    }
    return { blocked: false }
  }

  if ((wasVisionAsk || req.wantsScreenContext) && !preScreenExcluded && !privateViewOn()) {
    const fallbackVisual =
      rawAskImage ?? (req.wantsScreenContext ? latestAmbientVisionImage(screenPreprocess) ?? undefined : undefined)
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
        const embeddedCf = getEmbeddedCloudflareCredential()
        const userCfToken = getApiKey('cloudflare')
        const cfToken = embeddedCf?.token || userCfToken || ''
        const cfBaseUrl = embeddedCf?.baseUrl || settings.cloudflareBaseUrl
        if (cfToken && cfBaseUrl) {
          const clairic = await extractWithClairic({
            token: cfToken,
            cloudflareBaseUrl: cfBaseUrl,
            imageBase64: compactClairicImage(fallbackVisual),
            question: req.prompt,
            model: selectClairicModel(true),
            timeoutMs: 16_000
          })
          if (clairic && !privateViewOn()) {
            logInfo('[screen-ocr] clairic zero-text visual extraction', {
              model: clairic.model,
              durationMs: clairic.durationMs,
              cached: clairic.cached
            })
            req.screenContext = clairic.formatted
          }
        }
        const targetPid = req.providerOverride ?? settings.provider
        const targetModel = settings.providerModels[targetPid] ?? ''
        if (!privateViewOn() && modelSupportsVision(targetPid, targetModel)) {
          const esc = ocrCapture.escalateVisual(fallbackVisual, req)
          if (esc.escalate) {
            logInfo('[screen-ocr] step-2 visual escalation (zero-text visual)', {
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

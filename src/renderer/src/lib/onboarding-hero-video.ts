/**
 * Act 1 only: lady looking at space (April 29). The only space shot.
 * Local bundle is the production bed so exclusive onboarding never depends on CloudFront
 * at first paint. Remote URL kept as a documented mirror / future refresh source.
 * Exclusive hero hold (`#05010A`) is last-resort only — poster + local mp4 must show first.
 */
import localPosterUrl from '../assets/onboarding-hero-poster.jpg'

/** Documented CloudFront mirror of the same April 29 clip (not the runtime default). */
export const ONBOARDING_HERO_VIDEO_REMOTE_SRC =
  'https://d8j0ntlcm91z4.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/hf_20260429_115139_0fc6bd3d-3631-4d26-ab9b-28293887dcc9.mp4'

/** Runtime Act 1 bed filename. The mp4 bytes load on first play, not in the startup chunk. */
export const ONBOARDING_HERO_VIDEO_SRC = 'onboarding-hero-lady-planet.mp4'

let heroUrlPromise: Promise<string> | null = null

/** First use of the Act 1 clip. Startup evaluates only this function, not the mp4. */
export function loadOnboardingHeroVideoUrl(): Promise<string> {
  heroUrlPromise ??= import('../assets/onboarding-hero-lady-planet.mp4').then(
    (mod) => (mod as { default: string }).default
  )
  return heroUrlPromise
}

/** Still frame behind / instead of the video so the lady is visible before decode. */
export const ONBOARDING_HERO_POSTER_SRC = localPosterUrl

/**
 * FITO-185-W: Chromium's media pipeline opens media via OS file APIs and cannot decode
 * from inside app.asar. electron-builder asarUnpack places every .mp4 under app.asar.unpacked;
 * rewrite the absolute file URL so <video src> hits the real file on disk.
 * Dev (electron-vite http://) and non-asar file:// paths are unchanged.
 */
export function resolveOnboardingHeroVideoSrc(
  viteSrc: string = ONBOARDING_HERO_VIDEO_SRC,
  baseHref: string | undefined = typeof window !== 'undefined' ? window.location?.href : undefined
): string {
  if (!baseHref) return viteSrc
  try {
    const abs = new URL(viteSrc, baseHref).href
    if (abs.includes('/app.asar/') && !abs.includes('/app.asar.unpacked/')) {
      return abs.replace('/app.asar/', '/app.asar.unpacked/')
    }
    return abs.startsWith('file:') || abs.startsWith('http') ? abs : viteSrc
  } catch {
    return viteSrc
  }
}

/**
 * Act-1-mount preload only. Do NOT call from App boot — that contended with WebGL
 * starfield and made exclusive first paint laggy. OnboardingHeroVideo owns the call.
 */
export function preloadOnboardingHeroVideo(viteSrc: string): void {
  if (typeof document === 'undefined') return
  if (document.querySelector('link[data-onboarding-hero-preload]')) return
  const link = document.createElement('link')
  link.rel = 'preload'
  link.as = 'video'
  link.href = resolveOnboardingHeroVideoSrc(viteSrc)
  link.setAttribute('data-onboarding-hero-preload', '1')
  document.head.appendChild(link)
}

/** Optional media must never prevent an onboarding scene transition.
 * Rejection handling is attached before any seek. The play phase remains synchronous
 * in the initiating click; one media failure cannot suppress the other's attempt.
 */
function tryPlayOnboardingMedia(el: HTMLMediaElement | null | undefined): void {
  if (!el) return
  try {
    const playing = el.play()
    void playing?.catch(() => {})
  } catch {
    // Unsupported/detached media may throw before returning a promise.
    // Decorative media is not a readiness or permission gate.
  }
}

function tryRestartOnboardingMedia(el: HTMLMediaElement | null | undefined): void {
  if (!el) return
  try {
    el.currentTime = 0
  } catch {
    // Seeking may fail before metadata arrives or after the element closes.
  }
}

/** Must run inside a user click. Playback never gates the user's Next action. */
export function playOnboardingVideo(el: HTMLVideoElement | null | undefined, opts: { restart?: boolean } = {}): void {
  tryPlayOnboardingMedia(el)
  if (opts.restart) tryRestartOnboardingMedia(el)
}

/** Attempt BOTH starts before EITHER seek, as the original gesture contract requires.
 * A failed audio play or seek must not block video, and vice versa.
 */
export function playOnboardingMedia(
  video: HTMLVideoElement | null | undefined,
  audio: HTMLAudioElement | null | undefined,
  opts: { restart?: boolean } = {}
): void {
  tryPlayOnboardingMedia(audio)
  tryPlayOnboardingMedia(video)
  if (opts.restart) {
    tryRestartOnboardingMedia(audio)
    tryRestartOnboardingMedia(video)
  }
}

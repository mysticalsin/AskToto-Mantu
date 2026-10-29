/**
 * Legacy (non-lean) ASR model fetch, pinned. Every file comes from the commit-pinned source in the speech-pack
 * manifest and is verified for length + sha256 by downloadVerified before it is renamed into place, so an
 * unverified or mutable-ref download can never become an installed model. Mutable refs are refused up front.
 */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { BUNDLE_GOT_LOGIN_HTML } from '@shared/bundle-response'
import { DEFAULT_TIMING, downloadVerified, type DownloadDeps } from './features/components/speech-pack/download'
import { SpeechPackError } from './features/components/speech-pack/errors'
import {
  isImmutableUrl,
  speechPackFileUrl,
  type SpeechPackComponent,
  type SpeechPackFile
} from './features/components/speech-pack/manifest'

export interface PinnedDownloadOptions {
  component: SpeechPackComponent
  /** Directory that receives each file at its manifest `path`. */
  destRoot: string
  /** Installed paths (manifest `path`) to fetch. Defaults to every file of the component. */
  only?: readonly string[]
  fetchImpl?: typeof fetch
  /** Fraction 0..1 of pinned bytes now on disk. */
  onProgress?: (fraction: number) => void
  signal?: AbortSignal
}

/** Resolves the files to fetch and refuses unpinned sources before any network use. */
export function pinnedDownloadPlan(
  component: SpeechPackComponent,
  only?: readonly string[]
): { file: SpeechPackFile; url: string }[] {
  const wanted = only ? new Set(only) : null
  const files = component.files.filter((file) => !wanted || wanted.has(file.path))
  if (wanted && files.length !== wanted.size) throw new SpeechPackError('http', 'requested file is not pinned')
  return files.map((file) => {
    const url = speechPackFileUrl(component, file)
    if (url === null) throw new SpeechPackError('http', 'source pin has not been recorded')
    if (!isImmutableUrl(url)) throw new SpeechPackError('http', 'source is not pinned to an immutable reference')
    return { file, url }
  })
}

export async function downloadPinnedComponent(options: PinnedDownloadOptions): Promise<void> {
  const plan = pinnedDownloadPlan(options.component, options.only)
  const deps: DownloadDeps = {
    fetch: options.fetchImpl ?? globalThis.fetch,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random: Math.random,
    timing: DEFAULT_TIMING
  }
  const total = plan.reduce((n, item) => n + item.file.bytes, 0)
  const signal = options.signal ?? new AbortController().signal
  await mkdir(options.destRoot, { recursive: true })
  let finished = 0
  for (const { file, url } of plan) {
    const dest = join(options.destRoot, ...file.path.split('/'))
    try {
      await downloadVerified(
        {
          url,
          dest,
          bytes: file.bytes,
          sha256: file.sha256,
          signal,
          trustedRoot: options.destRoot,
          onProgress: (onDisk) => options.onProgress?.(total > 0 ? Math.min(1, (finished + onDisk) / total) : 1)
        },
        deps
      )
    } catch (error) {
      // Keep the user-facing login-page message the legacy path always produced for a captive portal.
      if (error instanceof SpeechPackError && error.kind === 'captive') throw new Error(BUNDLE_GOT_LOGIN_HTML)
      throw error
    }
    finished += file.bytes
  }
}

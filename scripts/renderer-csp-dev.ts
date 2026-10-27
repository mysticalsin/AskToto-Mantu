/**
 * SEC-212 W5: the packaged renderer CSP (src/renderer/index.html) names no remote host. Packaged Whisper reads
 * its weights and ORT WASM through asr-model:// only (src/renderer/src/lib/whisper.worker.ts). The dev-only
 * remote fallback (transformers.js defaults) needs Hugging Face and jsDelivr, so the dev server alone adds
 * them to connect-src; a production build never runs this transform.
 */
export const DEV_REMOTE_MODEL_HOSTS = ['https://huggingface.co', 'https://cdn.jsdelivr.net', 'https://*.hf.co'] as const

export function withDevRemoteModelHosts(html: string): string {
  // Anchored on the policy attribute: the page's explanatory comment also contains the words "connect-src".
  return html.replace(
    /(content="default-src[^"]*?connect-src [^;"]*)/,
    (head) => `${head} ${DEV_REMOTE_MODEL_HOSTS.join(' ')}`
  )
}

/** Vite plugin: serve-only (dev server) CSP relaxation for the remote model fallback. */
export function devRemoteModelCsp(): {
  name: string
  apply: 'serve'
  transformIndexHtml: (html: string, ctx: { filename?: string }) => string
} {
  return {
    name: 'metis-dev-remote-model-csp',
    apply: 'serve',
    transformIndexHtml: (html, ctx) => (ctx.filename?.endsWith('/index.html') ? withDevRemoteModelHosts(html) : html)
  }
}

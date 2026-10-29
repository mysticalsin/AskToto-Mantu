/**
 * embedded-key-shape.ts — what the installer-embedded payload may be (NEW-2).
 *
 * Only a scoped Worker PROXY key (the value in the Worker's METIS_PROXY_KEYS under "embedded-default"). A direct
 * Cloudflare account/API token, a global key, a JSON {token,baseUrl} payload or any URL is refused: the reader
 * treats it as absent. Parity copy of scripts/lib/embedded-key-shape.mjs (the build-time policy); a test pins that
 * both classify identically. Results are content-free — the input is never returned.
 */
// The implementation lives in src/shared/proxy-key-shape.ts so the setApiKey IPC contract shares it (N1).
export { classifyProxyKey, type ProxyKeyVerdict } from '../shared/proxy-key-shape'

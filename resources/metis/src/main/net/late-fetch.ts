/**
 * Late-bound fetch for main-process clients (QA-2121).
 *
 * `let impl = fetch` at import time captures whatever `globalThis.fetch` was when the module loaded, which is before
 * installProxyAwareFetch / installEgressGuard / installOsTrustRetryFetch replace it. Such a client would bypass the
 * proxy, the egress guard and the on-demand OS trust retry. This function resolves `globalThis.fetch` at call time, so
 * every request goes through whatever is installed now.
 */
export const lateBoundFetch: typeof fetch = (...args) => globalThis.fetch(...args)

/**
 * What a button says when main refused to open something. Each of these used to be `void window.toto.x()`: the
 * refusal came back as data ({ ok: false } or an empty path) and was dropped, so the click looked dead.
 */

const RETRY = "Métis couldn't do that. Try again."

/** "Open the folder for Claude": main answers { ok: false, path: '' } when signed out, and the real path when the
 *  wiki folder has not been published yet. */
export function openClaudeFolderMessage(result: { ok: boolean; path: string; error?: string }): string | null {
  if (result.ok) return null
  if (result.error) return result.error
  if (!result.path) return 'Sign in to Métis, then open the folder again.'
  return 'The folder is not ready yet. Métis creates it the first time it publishes your meeting intelligence.'
}

/** "Open graph": main answers the opened file, or an empty string when there is nothing to open. */
export function openGraphMessage(openedPath: string): string | null {
  if (!openedPath) return 'The graph file is not there. Rebuild the graph, then open it again.'
  if (openedPath.startsWith('open-failed:')) return openedPath.slice('open-failed:'.length)
  return null
}

/** "Log in to Cloudflare": main's own error text when it has one, else a plain retry line. */
export function cloudflareConnectMessage(result: { ok: boolean; error?: string } | null): string | null {
  if (result?.ok) return null
  return result?.error || RETRY
}

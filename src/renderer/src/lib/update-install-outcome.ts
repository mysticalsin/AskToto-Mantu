import { UPDATE_DEFERRED_COPY, type UpdateInstallResult } from '@shared/update-lifecycle'

/**
 * What Restart on the update toast tells the person when the relaunch did not begin. Null only when it did. Every
 * other answer, a missing one included, is one sentence, so the button never fails silently.
 */
export function updateInstallOutcomeMessage(result: UpdateInstallResult | null | undefined): string | null {
  if (result?.installed === true) return null
  if (!result) return 'The update could not be installed.'
  if ('deferred' in result) return UPDATE_DEFERRED_COPY
  switch (result.reason) {
    case 'not-ready':
      return 'The update is not ready to install yet.'
    case 'receipt-failed':
      return 'Métis could not prepare the update, so nothing was installed.'
    case 'install-failed':
      return 'The update could not be installed.'
    case 'not-signed-in':
      return 'Sign in to Métis to install the update.'
  }
}

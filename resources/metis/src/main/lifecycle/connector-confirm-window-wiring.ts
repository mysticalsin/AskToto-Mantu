import { join } from 'node:path'
import { devEnv } from '../dev-env'
import { getSettings } from '../store'
import { createConnectorConfirmWindow, type ConnectorConfirmWindowHandle } from '../windows/connector-confirm-window'

/**
 * G97 (S-04): the Electron binding of the connector confirm window. Its own bundled page and minimal preload, and the
 * one "Hide from screen capture" setting read at the moment the card opens (a card lives at most 30 s).
 */
export function openConnectorConfirmWindow(): ConnectorConfirmWindowHandle {
  const devServer = devEnv('ELECTRON_RENDERER_URL')
  return createConnectorConfirmWindow({
    preload: join(__dirname, '../preload/confirm-window.js'),
    devUrl: devServer ? new URL('/confirm-window.html', devServer).toString() : null,
    file: join(__dirname, '../renderer/confirm-window.html'),
    contentProtection: !devEnv('ASKTOTO_DISABLE_CP') && getSettings().contentProtection
  })
}

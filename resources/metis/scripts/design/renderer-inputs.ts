import { resolve } from 'node:path'

/** Entry name of the design-capture surface (src/renderer/design-capture.html). */
export const DESIGN_CAPTURE_ENTRY = 'design-capture'

/**
 * Renderer HTML entries Vite builds. The design-capture surface is a QA-only entry: it is emitted only when
 * the build sets METIS_DESIGN_CAPTURE=1 (the design-capture workflow), so a normal `npm run build` and every
 * installer built from it carry no trace of it. electron-builder's `files` lists exclude it a second time.
 */
export function rendererInputs(rendererRoot: string, env: Record<string, string | undefined>): Record<string, string> {
  const inputs: Record<string, string> = {
    index: resolve(rendererRoot, 'index.html'),
    decoder: resolve(rendererRoot, 'decoder.html'),
    // C32 Part D: the guided grant helper window beside System Settings / Settings.
    'permission-helper': resolve(rendererRoot, 'permission-helper.html'),
    // G43: the transparent annotation layer that draws marks over a display.
    annotation: resolve(rendererRoot, 'annotation.html'),
    // G51: the Home window.
    home: resolve(rendererRoot, 'home.html'),
    // G97: the connector confirm window (the only place a connector write is confirmed).
    'confirm-window': resolve(rendererRoot, 'confirm-window.html'),
    coach: resolve(rendererRoot, 'coach.html'),
    // Standalone dictation: the HUD that listens and shows Métis is listening, with no main window.
    'dictation-hud': resolve(rendererRoot, 'dictation-hud.html')
  }
  if (env.METIS_DESIGN_CAPTURE === '1') {
    inputs[DESIGN_CAPTURE_ENTRY] = resolve(rendererRoot, `${DESIGN_CAPTURE_ENTRY}.html`)
  }
  return inputs
}

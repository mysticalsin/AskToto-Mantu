import { PARAKEET_SPEECH_BYTES } from '@shared/speech-model-pin'

function sizeLabel(bytes: number): string {
  const gb = bytes / (1024 * 1024 * 1024)
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.ceil(bytes / (1024 * 1024))} MB`
}

/** Short disclosure for the default on-device model. The welcome screen does not show this, and it does not name the engine. */
export function defaultSpeechDisclosure(bytes: number = PARAKEET_SPEECH_BYTES, _engine?: string): string {
  return `The speech model downloads from huggingface.co (${sizeLabel(bytes)}) and runs on this device.`
}

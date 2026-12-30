/** Which model hears dictation and voice commands. A weak PC must not load Parakeet beside its live model. */
import { preferredFreshAsrEngine } from '@shared/asr-hardware-preference'

export function commandsUseLiveModel(
  engine: string,
  hardware: { totalMemoryBytes: number; cpuCount: number },
  parakeetReady: boolean
): boolean {
  if (engine !== 'whisper' && engine !== 'cohere' && engine !== 'tinyasr') return false
  return !parakeetReady || preferredFreshAsrEngine(hardware.totalMemoryBytes, hardware.cpuCount) !== 'parakeet'
}

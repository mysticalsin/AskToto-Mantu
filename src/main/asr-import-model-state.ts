import { totalmem } from 'node:os'
import {
  HIGH_MEMORY_WHISPER_IMPORT_MIN_FREE_MEMORY_BYTES,
  hasHighMemoryWhisperImportHeadroom
} from '@shared/asr-hardware-preference'
import { asrModelDownloadState, isHighTierAsrModelReady } from './asr-model-download'
import { asrModelBytes } from './asr-model-manifest'
import { getPackageRuntimeContract } from './features/components/speech-pack/package-runtime-state'

/**
 * What the renderer learns about the optional import-only Whisper large-v3-turbo model (1.61 GB, imported recordings only;
 * it is not the live speech model). A lean install cannot run it, and its explicit download is refused there, so it is
 * reported as not available and the 1.61 GB files are not hashed.
 */
export async function asrImportModelState() {
  const contract = await getPackageRuntimeContract()
  const available = contract.status !== 'invalid' && contract.profile !== 'lean'
  return {
    ...asrModelDownloadState(),
    ready: available && (await isHighTierAsrModelReady()),
    bytes: asrModelBytes(),
    available,
    // The total only: free memory changes, and is checked again when an import starts.
    enoughMemory: hasHighMemoryWhisperImportHeadroom(totalmem(), HIGH_MEMORY_WHISPER_IMPORT_MIN_FREE_MEMORY_BYTES)
  }
}

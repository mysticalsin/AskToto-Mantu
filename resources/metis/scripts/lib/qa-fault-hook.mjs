/**
 * The packaged half of the QA-only hooks — the fatal fault hook (src/main/qa-identity.ts), the file-fed capture
 * source (src/main/qa-capture-source.ts) and the voice-actions chord FIFO and desktop sink
 * (src/main/qa-voice-hooks.ts): prove the compiled bytes match the package's declared identity, in both directions. A shipping package must never carry any of them, and the QA-identity package must always carry all of them —
 * otherwise scripts/qa/fault-fatal-relaunch.mjs, the QA capture run and the voice-actions acceptance cannot drive them.
 */
import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { getRawHeader, listPackage, uncache } from '@electron/asar'

/** The string only the QA fault hook (src/main/qa-identity.ts) puts into a main-process bundle. */
export const QA_FAULT_MARKER = 'METIS_QA_FAULT_HOOK'
/** The env name only the QA capture hook (src/main/qa-capture-source.ts QA_CAPTURE_ENV) puts into a main-process bundle. */
export const QA_CAPTURE_MARKER = 'METIS_QA_CAPTURE_FILE'
/** The env name only the QA chord FIFO source (src/main/qa-voice-hooks.ts QA_CHORD_FIFO_ENV) puts into a main-process bundle. */
export const QA_CHORD_MARKER = 'METIS_QA_CHORD_FIFO'
/** The env name only the QA recording desktop sink (src/main/qa-voice-hooks.ts QA_DESKTOP_SINK_ENV) puts into a main-process bundle. */
export const QA_DESKTOP_SINK_MARKER = 'METIS_QA_DESKTOP_SINK'
/** The env name only the QA mark placement IPC (src/shared/screen-marks-qa.ts QA_SCREEN_MARKS_ENV) puts into a main-process bundle. */
export const QA_SCREEN_MARKS_MARKER = 'METIS_QA_SCREEN_MARKS'
/** The global name only the QA TLS probe seam (src/main/qa-tls-probe.ts QA_TLS_PROBE_GLOBAL) puts into a main-process bundle. */
export const QA_TLS_PROBE_MARKER = 'METIS_QA_TLS_PROBE'
/** The channel only the QA mark bridge (src/preload/screen-marks.ts) puts into a PRELOAD bundle: window.toto.screenMarks. */
export const QA_SCREEN_MARKS_BRIDGE_MARKER = 'screenMarks:qaPlace'
/** The env name only the QA countdown trigger (src/main/ipc/meeting-countdown-qa.ts) puts into a main-process bundle. */
export const QA_MEETING_COUNTDOWN_MARKER = 'METIS_QA_MEETING_COUNTDOWN'
/** The channel only the QA countdown bridge (src/preload/meeting-countdown.ts) puts into a PRELOAD bundle. */
export const QA_MEETING_COUNTDOWN_BRIDGE_MARKER = 'meetingCountdown:qaTrigger'
/** Every QA-only hook whose presence must match the package identity, checked in this order. */
const QA_HOOK_MARKERS = [
  { marker: QA_FAULT_MARKER, hook: 'QA fault hook' },
  { marker: QA_CAPTURE_MARKER, hook: 'QA capture hook' },
  { marker: QA_CHORD_MARKER, hook: 'QA chord FIFO hook' },
  { marker: QA_DESKTOP_SINK_MARKER, hook: 'QA desktop sink hook' },
  { marker: QA_SCREEN_MARKS_MARKER, hook: 'QA screen marks hook' },
  { marker: QA_TLS_PROBE_MARKER, hook: 'QA TLS probe hook' },
  { marker: QA_SCREEN_MARKS_BRIDGE_MARKER, hook: 'QA screen marks bridge', bundles: 'preload' },
  { marker: QA_MEETING_COUNTDOWN_MARKER, hook: 'QA countdown trigger' },
  { marker: QA_MEETING_COUNTDOWN_BRIDGE_MARKER, hook: 'QA countdown bridge', bundles: 'preload' }
]
/** The packaged package.json name of the QA-identity variant (build/qa-identity.electron-builder.yml extraMetadata). */
export const QA_IDENTITY_PACKAGE_NAME = 'asktoto-qa'

/**
 * Fail unless the packaged main process carries the QA fault hook exactly when the package is the QA identity:
 * a shipping package must never contain it, and a QA package without it cannot run the packaged exit-path proof.
 */
export function assertQaFaultHookMatchesIdentity(archive) {
  // @electron/asar caches headers by archive path. This gate may inspect the same path after a repack.
  uncache(archive)
  try {
    const { header, headerSize } = getRawHeader(archive)
    assertArchiveBytesComplete(archive, header, headerSize)
    // Keep the same raw-key normalization verifyPackagedDependencyPruning uses: listPackage reports
    // host-separator entries, while the header stores POSIX paths and raw reads use header offsets.
    const rawEntries = listPackage(archive)
    const toPosix = (entry) => `/${entry.split('\\').join('/').replace(/^\/+/, '')}`
    const rawByPosix = new Map(rawEntries.map((entry) => [toPosix(entry), entry]))
    const packedFilesByPosix = new Map(listPackedFiles(header).map((entry) => [entry.path, entry.file]))
    const packageJson = packedFilesByPosix.get('/package.json')
    if (!packageJson) throw new Error('app.asar has no package.json — the packaged app identity is missing')
    const qaIdentity =
      JSON.parse(readPackedFile(archive, headerSize, packageJson, 'package.json').toString('utf8')).name ===
      QA_IDENTITY_PACKAGE_NAME
    const bundlesIn = (dir) =>
      [...rawByPosix.keys()]
        .filter((entry) => new RegExp(`^/out/${dir}/.+\\.(?:c?js|jsc)$`).test(entry))
        .map((entry) => readPackedFile(archive, headerSize, packedFilesByPosix.get(entry), rawByPosix.get(entry)))
    const bundles = { main: bundlesIn('main'), preload: bundlesIn('preload') }
    for (const { marker, hook, bundles: where = 'main' } of QA_HOOK_MARKERS) {
      const carriesHook = bundles[where].some((bytes) => bytes.includes(marker))
      if (carriesHook !== qaIdentity) {
        throw new Error(
          qaIdentity
            ? `The QA-identity package lacks the ${hook}. Build it with METIS_QA_IDENTITY=1 (package.json dist:qa-identity).`
            : `A shipping package carries the ${hook}. Only dist:qa-identity may set METIS_QA_IDENTITY=1.`
        )
      }
    }
    return { qaIdentity }
  } finally {
    uncache(archive)
  }
}

function assertArchiveBytesComplete(archive, header, headerSize) {
  const expectedSize = 8 + headerSize + packedPayloadSize(listPackedFiles(header).map(({ file }) => file))
  const actualSize = statSync(archive).size
  if (actualSize !== expectedSize) {
    throw new Error(`app.asar is incomplete: expected ${expectedSize} bytes from the ASAR header, found ${actualSize}`)
  }
}

function listPackedFiles(entry, prefix = '') {
  const files = []
  for (const [name, child] of Object.entries(entry.files || {})) {
    const path = `${prefix}/${name.split('\\').join('/').replace(/^\/+/, '')}`
    if (child.files) {
      files.push(...listPackedFiles(child, path))
    } else if (!child.unpacked && child.offset !== undefined && child.size !== undefined) {
      files.push({ path, file: child })
    }
  }
  return files
}

function packedPayloadSize(files) {
  return Math.max(0, ...files.map((file) => Number(file.offset) + file.size))
}

function readPackedFile(archive, headerSize, file, path) {
  if (file?.offset === undefined || file?.size === undefined) {
    throw new Error(`app.asar entry is not a packed file: ${path}`)
  }
  const buffer = Buffer.alloc(file.size)
  const fd = openSync(archive, 'r')
  try {
    let bytesRead = 0
    const position = 8 + headerSize + Number(file.offset)
    while (bytesRead < file.size) {
      // @electron/asar's extractFile ignores short reads, leaving Buffer.alloc's NUL bytes for JSON.parse.
      const count = readSync(fd, buffer, bytesRead, file.size - bytesRead, position + bytesRead)
      if (count === 0) {
        throw new Error(`app.asar is incomplete: could not read ${path} from the packed payload`)
      }
      bytesRead += count
    }
    return buffer
  } finally {
    closeSync(fd)
  }
}

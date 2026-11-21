# Speech-pack split map

Behavior-preserving move. Public imports from `engine.ts` and `service.ts` stay. No download, listen, or import-queue edits.

## engine.ts

| Symbol | Now |
|---|---|
| `DISK_HEADROOM_BYTES`, `EMIT_INTERVAL_MS` | `engine-types.ts`, re-exported |
| `ActivationStep`, `SpeechPackEngineOptions`, `SpeechPackEngine`, `SpeechPackState` | `engine-types.ts`, re-exported |
| `SimulatedActivationProcessStop` | `engine-types.ts` |
| `stagingDir`, `workDir`, `finalDir`, `markerPath`, `fileAt` | `engine-fs.ts` `createEngineFilesystem` |
| `dirVerified`, `filePathIsRegular` | `engine-fs.ts` |
| `writeMarker`, `readMarkerSnapshot`, `hasMarker`, `restoreMarkerSnapshot` | `engine-fs.ts` |
| `removeAsideDirs`, `verifiedAsideDirs`, `restoreAside` | `engine-fs.ts` |
| `ensureOwnedDirectory`, `assertExistingOwnedPaths`, `prepareComponentPaths` | `engine-fs.ts` |
| `deactivate`, `install` | `engine-install.ts` `createEngineInstaller` |
| `createSpeechPackEngine`, queue, pause, cancel, `initialise`, `evict`, `run`, `activationStep` | `engine.ts` |

## service.ts

| Symbol | Now |
|---|---|
| `SpeechPackServiceOptions` | `service-options.ts`, re-exported |
| `InstallPlanRecord`, `INSTALL_PLAN_TTL_MS`, `planPreview`, `installWithPlan` | `service-plan.ts` `createSpeechPackPlanActions` |
| `snapshot` | `service-snapshot.ts` `createSpeechPackSnapshot` |
| `createSpeechPackService`, engine lifecycle, `action`, backup wiring, shutdown | `service.ts` |

# Métis Disaster Recovery, Backup & Rollback Runbook

## Recovery Objectives (Desktop Client + ExCom Operator Fleet)
| Surface | RPO | RTO | Mechanism |
|---|---|---|---|
| Desktop meetings & notes | Near-zero (atomic write + OneDrive sync) | < 15 min | Atomic tmp+rename writes, Brain rebuild-preserve snapshots, OneDrive version history |
| Desktop binary release (macOS / Windows) | 0 (immutable signed artifacts) | < 30 min | Previous signed DMG / Setup.exe / Intune `.intunewin` from Azure Pipelines or GitHub Releases |
| ExCom Operator Dashboard (Cloudflare Worker + D1) | <= 24h (daily D1 export) | < 30 min | Cloudflare Worker version rollback + D1 point-in-time / SQL backup restore |

## 1. Local Profile Backup & Restore
1. **Export:** Open `Settings -> Meetings -> Export my data` (or back up the configured `Métis Meetings` directory plus Electron `userData` excluding `Cache/` and `GPUCache/`).
2. **Brain index corruption recovery:** Before a rebuild, Métis copies an index it cannot read into `.brain-preserved/`, and aborts the rebuild if that copy fails (`src/main/brain/rebuild-preserve.test.ts`). Corrupt `corrections.json` journals or OneDrive conflict copies are quarantined rather than overwritten.
3. **Restore:** Place the `Métis Meetings` folder on the target machine, launch Métis, sign in with Entra SSO, and point `Settings -> Meetings -> Folder` to the restored directory. Métis re-indexes automatically.

## 2. Installer Rollback (macOS & Windows)
1. **Halt rollout:** Pause or unassign the Intune deployment ring. For installed apps that update from the feed, release a new, higher version with the previous good code; do not edit or delete `latest*.yml` by hand (`docs/runbooks/update.md`).
2. **Restore prior signed artifact:**
   - **macOS:** Re-publish the previous notarized `Metis-<prev>-arm64.dmg` / `Metis-<prev>-x64.dmg` from Azure DevOps `macos` pipeline artifacts.
   - **Windows (per-user / Intune):** Re-assign the previous signed `Install.intunewin` (wrapping `Metis-Setup-<prev>.exe`) or `Metis-<prev>.msi` from Azure DevOps `windows` / `intune` pipeline artifacts.
3. **Verify:** Run `node scripts/verify-signing.mjs` (macOS) or `Get-AuthenticodeSignature` (Windows) and confirm clean launch on a fresh test profile (`scripts/check-packaged-launch.mjs`).

## 3. ExCom Cloudflare Dashboard Reporting Recovery
- Desktop seats queue unsent Operator telemetry locally (`src/main/operator-queue.ts`) and drain automatically on the next 60-second heartbeat (`POST /v1/heartbeat`) once the Cloudflare Worker returns `2xx`.
- If an enrolment token is compromised, revoke its `kid` on the Operator Worker immediately; existing valid SSO seats continue reporting while unauthorized enrolment attempts are rejected.
- To restore the Cloudflare Worker, roll back via `wrangler rollback` in the Operator Worker repository and verify `GET /health` + `POST /v1/heartbeat`.

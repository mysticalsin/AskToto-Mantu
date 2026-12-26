# Local Windows build and test: 2026-11-12

Feature 002 (Intune delivery), first end-to-end build of branch `ai/test-package` on a Mantu Windows laptop, installed
and driven without the owner present. Evidence only: nothing here is a release.

## Machine and build

| Item | Value |
|---|---|
| Machine | Windows 11 Enterprise 10.0.26200, x64, 15.7 GB RAM (3.1 GB free under normal load), display 1536x864 (125 %) |
| Toolchain | Node 22.20.0 (repo pins 22.22.3), Electron 43.8.3, electron-builder 26.15.3 |
| Build checkout | outside OneDrive (`%LOCALAPPDATA%\MetisBuild`): avoids syncing GBs and the `%` in the repo folder name |
| Assets | every `predist:win` step passed with reviewed SHA-256 pins (llama, managed node, Qwen 0.8B + projector, speaker model, Whisper/Parakeet/ORT) |
| FFmpeg | **not bundled**: the reviewed binary existed only in the original developer's private release. Local-only, uncommitted patches let `after-pack` and `check-packaged-runtime` skip it (`METIS_LOCAL_TEST_NO_FFMPEG=1`) |
| Installer | `Metis-Setup-2.12.1.exe`, NSIS per-user, 1.53 GB, **unsigned**; final build (commit `d4c1e6a4`) SHA-256 `260e12b014ce2e79a955c6bb0b84aeea41c748ead3066ae5fac31ea5a6566d9e` |

## Gates on the packaged app

| Gate | Result |
|---|---|
| `check-packaged-runtime` (all payloads except FFmpeg) | PASS |
| `check-electron-fuses` | PASS |
| `check-packaged-launch` | PASS (window shown) |
| `check-no-dev-tooling`, `check-embedded-cloudflare-key`, `check-embedded-operator-enroll` | PASS (no keys, no token: SSO-only) |
| `check-packaged-asr` | FAIL: needs FFmpeg (the no-FFmpeg fallback decoder starts but never delivers audio). PASS since 2026-11-20 with FFmpeg bundled (run with `ASKTOTO_ALLOW_NO_SSO=1`: the build has no Entra configuration) |
| `check-architecture` | PASS on the final commit |

## Installed app (`C:\MetisTest`, silent `/S /D=`)

| Check | Result |
|---|---|
| Silent install / upgrade-install over it / silent uninstall | PASS (exit 0, 137-167 s; registered as "Métis 2.12.1"; uninstall removes the folder) |
| `packaged-smoke` | Core PASS: started, renderer ready in 18.6 s, no crash or hang, clean quit (exit 0), no survivors. FAIL: right-edge hide rows and OV-BG (below) |
| Onboarding (driven over CDP, screenshots reviewed) | PASS: welcome, story, 4 demo steps, position, appearance, setup check (Parakeet + Whisper ready, mic granted), mode, consent, overlay |
| e2e workflows | 65 PASS / 7 FAIL / 11 not exercised before the fixes below; Intelligence dashboard (8 routes, read-only preload), settings, window, brain, meetings, screen capture (176 ms) all PASS |
| Ask, typed, on-device (Local AI on) | PASS: "What is the capital of France?" -> "Paris", "Answered by Métis Local · on-device", 15 s |
| Ask, screen, on-device | PASS: correct description of the screen, on-device |
| Final build (`d4c1e6a4`) re-check | Upgrade-install PASS; smoke core PASS (ready 17.0 s, clean quit, no survivors); onboarding PASS; typed on-device Ask answered; `sidecar.registry spawned write failed` 0 times (was every launch) |
| On-device answer quality | Pipeline correct, model is not: "How many days are in a leap year?" -> "68" (0.8B). Matches the repo's measured ~40 % trivia error rate for the 0.8B; real answers should come from Dust or the 4B on machines with RAM for it |
| Listen (live microphone) | Not run: it would record the room while nobody is there. Owner to try |

Sign-in was not exercised: the build has no Entra configuration, so it was run with `ASKTOTO_ALLOW_NO_SSO=1` (the
documented scripted-launch switch). Dust sign-in needs the owner's account.

## Bugs found and fixed on this branch

| Commit | Bug |
|---|---|
| `5ec09059` | Paths with an 8.3 short name (`C:\Users\LONGNA~1\...`): Node writes `~` as `%7E`, Chromium keeps `~`, so the main process rejected its own import-decoder window and would refuse the Intelligence dashboard's reads |
| `2296da28` | Process listing ran one CIM query per process: 57.6 s for 362 processes against a 10 s timeout, so the sidecar reaper always failed. One query: 0.2 s |
| `2296da28` | On a 16 GB laptop with little free RAM the local model got 4096 tokens per slot; every on-device answer failed ("4268 tokens exceeds 4096"). The 0.8B now keeps 8192 per slot |
| `d4c1e6a4` | Sidecar identity calls (~2.5 s idle) overran their 5 s timeout while the model loaded, so the llama sidecar went unregistered |

## Re-test 2026-11-18 (branch `ai/windows-window-perf`)

Installer SHA-256 `ce6ab98afc9f20d6a6f1d9d74b36d6d162e27ea29e2f6c5b4490edcf6d3f2745`, upgrade-install over `C:\MetisTest` exit 0 (167 s).

| Check | Result |
|---|---|
| Overlay window (Windows) | PASS: not topmost, no tool-window style (taskbar button), minimizable; stays minimized 5 s after a minimize, restores on request |
| Memory after start | 7 processes, ~855 MB working set (local AI off) |
| Listen, system audio | FAIL on this build: `getDisplayMedia` refused with `NotAllowedError` while Listen was live and the loopback armed. Root cause (proven with a standalone Electron 43.8.3 probe): `getDisplayMedia` reaches the session permission handler as `media` with an **empty** `mediaTypes` list; `input-mic-permissions.ts` treated that as unknown and denied it, so the display-media handler never ran. Fixed in `ea20f498` |
| Listen, system audio after `ea20f498` | PASS: installer SHA-256 `cb469425843149bd0ea3d98d4c4a0b6add937ce973b4fd8070e7b7751a2c23b1`; no "System audio unavailable" / "Mic only" note, no capture warning; speech played through the speakers was transcribed on the far side ("THEM" / "SPEAKER 2") |

| Empty air around the bar (owner report) | Before `141c61f5`/`dcd890cb`: a press in the transparent margin grabbed the window, and dragging grew it ~1 DIP per step (880x192 -> 940x248 after 60 `moveBy` steps at 125 %). After (installer SHA-256 `969bfce117b5170f16a7ba4f5875f2ea8611713bd8272d4a70a0959feb598171`): the same 60 steps keep 880x192 (outer size jitters by 1 px, returns exact); a simulated pointer over the air makes the window click-through (`WS_EX_TRANSPARENT`), over the bar it takes the mouse again |

## Open findings (not fixed)

| Finding | Notes |
|---|---|
| FFmpeg sidecar missing | **Resolved 2026-11-20** (`d29dc709`): owner-approved FFmpeg-Builds win64 LGPL-3.0 build n8.1.3 pinned in `resources/ffmpeg/manifest.json`; `check-packaged-runtime` and `check-packaged-asr` PASS (Whisper and Parakeet imports decoded the fixture exactly) |
| No-FFmpeg fallback decoder stalls | Starts, never delivers chunks; only reachable without FFmpeg |
| Right-edge hide on scaled displays | Asks Windows for a 4 px band at x=1532 on a 1536 px work area; Windows returns 30 px at x=1507 (outside). Pre-existing; default top-center placement unaffected |
| OV-BG overlay background readback `#000000` | Pre-existing smoke row; cause not investigated |
| Onboarding "Position" helper line | Describes Right edge while Top center is selected |
| Default provider still `cloudflare` | Unmanaged installs show "Add your Cloudflare · AI Gateway endpoint URL"; Intune policy sets `provider: dust`. Product decision |
| e2e harness drift | `ask`/`degrade` groups send legacy `suggest` requests with renderer `transcript`, which the app refuses by design; the harness needs the main-owned context API |
| QA tooling default CDP port 9334 | Collides with Novance Desktop on this machine; pick a free port |
| Unsigned installer | Azure Trusted Signing (feature 002, T014/T018) |

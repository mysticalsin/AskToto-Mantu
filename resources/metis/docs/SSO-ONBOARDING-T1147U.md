# SSO onboarding t1147u

Base `9341a771dfd51573d053e09a41d72dd49e49b3d6` (main).
Fix `7e7e5320a887f9fef5094af282459d86e7fa3c25`.

The packaged exclusive sign-in gate used `w-full p-1.5` and a `min-h-[360px] rounded-2xl` card, so the wall covered about 40% of the 1800×1169 stage and the rest was the dark bed. Close called a reset-only dismiss. Skip called `onSkip?.()` and App did not pass `onSkip`. IPC from that window was denied when `win` was not that BrowserWindow.

This change paints sign-in on the welcome `onboard-stage`, leaves the wall on Close, records `microsoftAuth: skipped` after a name on Skip, and adopts the `exclusiveOnboarding=1` window as the main window.

## Manual check on a Mac

1. Launch a fresh profile so onboarding is not done and Microsoft sign-in is required.
2. The sign-in surface should cover the exclusive window edge to edge, same stage as welcome. No short card and no empty band under it.
3. Click Close (`Close onboarding`). The sign-in wall goes away and the welcome tour shows. Onboarding stays unfinished.
4. Relaunch, enter a name, click Skip for now. The wall goes away. Agenda, Upcoming, Review, and Microsoft 365 show "Sign in to enable" and do not call Microsoft.
5. Confirm the main log does not repeat `IPC denied: sender is not the main window` for `speech-pack:state` or `window:resize` from the exclusive window.

No merge and no package in this change. Coaching, the chat right edge, and the Code footer (Previous, Next, Replay) are untouched.

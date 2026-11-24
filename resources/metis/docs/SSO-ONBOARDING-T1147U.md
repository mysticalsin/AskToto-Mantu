# SSO onboarding t1147u

Base `9341a771dfd51573d053e09a41d72dd49e49b3d6` (main).
Fix `7e7e5320a887f9fef5094af282459d86e7fa3c25`.

The packaged exclusive sign-in gate used `w-full p-1.5` and a `min-h-[360px] rounded-2xl` card, so the wall covered about 40% of the 1800×1169 stage and the rest was the dark bed. Close called a reset-only dismiss. IPC from that window was denied when `win` was not that BrowserWindow.

A fresh tour opens on the lady. Next reaches Sign-to-Metis when Microsoft sign-in is still required. That wall has Sign in with Microsoft and no Skip. Close remains only on the post-tour wall. This change also adopts this app's exclusive renderer as the main window.

After Skip, Microsoft 365 and the Settings Microsoft account block show "Sign in to enable". They do not render Connect and they do not call `m365.connect`. A top-frame URL is adopted only when onboarding is unfinished and the URL is this app's renderer: a `file:` path ending in `/renderer/index.html`, or a loopback `http:`/`https:` dev URL (`/`, `/index.html`, or `/renderer/index.html`), with the query parameter `exclusiveOnboarding` exactly `1`. Copying that string onto any other page does not make that page the main window.

## Manual check on a Mac

1. Launch a fresh profile so onboarding is not done and Microsoft sign-in is required.
2. The first screen is the lady. Next reaches Sign-to-Metis. That screen has Sign in with Microsoft and no Skip.
3. The sign-in surface covers the exclusive window edge to edge. No short card and no empty band under it.
4. A seat already stored as skipped still shows "Sign in to enable" on Agenda, Upcoming, Review, Microsoft 365, and Settings → Calendar. Microsoft 365 does not show Connect and does not call `m365.connect`. Settings does not show "Connect Microsoft account". There is no Skip control that creates that state.
5. Confirm the main log does not repeat `IPC denied: sender is not the main window` for `speech-pack:state` or `window:resize` from the exclusive window.

No merge and no package in this change. Coaching, the chat right edge, and the Code footer (Previous, Next, Replay) are untouched.

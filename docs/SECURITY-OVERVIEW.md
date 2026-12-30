# Security overview

One page. Detail and known remaining risks: [security/THREAT-MODEL.md](security/THREAT-MODEL.md).

| Topic | How it works |
|---|---|
| Where data is | Meetings, notes and settings are files on the user's computer, or in the folder the user chose (which may be synced). |
| At rest | Saved meetings are encrypted by default (AES-256-GCM, key held by the operating system). Quick voice memos, API keys and sign-in tokens are encrypted too. An administrator can add a second public key with `escrowPubKey`. |
| What leaves | Text or audio goes to the AI and speech providers that the user or the administrator chose. Every host: [NETWORK-EGRESS.md](NETWORK-EGRESS.md). |
| Telemetry | Crash reports stay on the computer. No analytics library. Usage reporting applies only when a reporting address is set, and `operatorReporting: false` stops it. |
| Sign-in | Microsoft Entra ID, limited to one tenant and to allowed email domains. |
| App hardening | Windows run sandboxed, with context isolation and no Node.js. The page has a content security policy. |
| Updates | Downloaded over HTTPS. A signed Windows build also checks the signature of the downloaded installer. No downgrade. |
| Audit | A local log without meeting content, each line chained to the one before: [AUDIT-LOG.md](AUDIT-LOG.md). |
| Central control | [ADMIN-GUIDE.md](ADMIN-GUIDE.md) and [POLICY-KEYS.md](POLICY-KEYS.md). |
| Reporting a problem | [SECURITY.md](../SECURITY.md). |

Telling the other people in a meeting is the user's duty. One thing the app can post for them: with "Tell the Teams
meeting chat" on (`teamsChatNotice`, on by default), Listen on a call that matches a Teams meeting in the calendar
posts a recording notice in that chat, in the user's name. In every other case the app tells nobody.

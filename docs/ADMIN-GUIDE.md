# Administrator guide

For the people who install Métis on company computers and support it. Users: [QUICK-START.md](QUICK-START.md).

Métis needs Windows 10 version 1809 or later (64-bit), or macOS 14.4 or later. 2 processor cores and 4 GB of memory are
enough: the app then picks a small speech model (TinyASR for English and French, otherwise Whisper Base).

## Install and uninstall without a window

| Package | For | Install | Uninstall | Updates itself |
|---|---|---|---|---|
| `Metis-Setup-<version>.exe` | one user, no admin rights, `%LOCALAPPDATA%\Programs\Metis` | `Metis-Setup-<version>.exe /S` | `"%LOCALAPPDATA%\Programs\Metis\Uninstall Metis.exe" /S` | yes, unless a policy says no |
| `Metis-<version>.msi` | whole PC, admin rights, Program Files | `msiexec /i Metis-<version>.msi /qn` | `msiexec /x Metis-<version>.msi /qn` | no |

A silent install or uninstall closes a running app, also during a meeting. Uninstalling keeps the user's data.

Intune: [deploy/intune/README.md](../deploy/intune/README.md) has the commands, the detection script, upgrades and
rollback. Detection is by file version of `Metis.exe`: the same or a newer version counts as installed.

## The policy file

| System | Path |
|---|---|
| Windows | `%ProgramData%\Métis\managed-config.json` |
| macOS | `/Library/Application Support/Métis/managed-config.json` |

On Windows this is the `ProgramData` folder on the drive Windows runs from, normally `C:\ProgramData`. An installed app does
not ask the variable of that name, because the person at the PC can set it. It does not find a `ProgramData` folder that was
moved to another drive when Windows was installed.

It is a JSON object. Keys that start with `_` are ignored, so use them for comments. Every key is listed in
[POLICY-KEYS.md](POLICY-KEYS.md).

```json
{
  "disableAutoUpdate": true,
  "allowedProviders": ["anthropic"],
  "encryptTranscripts": true,
  "transcriptRetentionDays": 90,
  "locked": ["encryptTranscripts", "transcriptRetentionDays"]
}
```

**Who may write it.** Windows: the file must belong to SYSTEM or Administrators and ordinary users must not be able to
write it. macOS: owned by root, not writable by group or others. Otherwise the app ignores it. On Windows the app
checks this with PowerShell: where PowerShell is blocked, the file is ignored and the log says so. A file of more than
1 MB is ignored too.

**When a change counts.** A running app looks at the file again about once a second, so a new, changed or removed policy
counts within seconds, without a restart. If the disk does not answer, the policy that was last read stays in force until
it does. A changed file whose permissions cannot be read is not applied, and the log says so.

**Per-user file.** `managed-config.json` in the user's data folder can give defaults and add restrictions. Rules that
grant something or redirect something are read from the machine file only.

**What wins.** Built-in default, then the per-user file, then the machine file, then the user's own choice. A setting
named in `locked` cannot be changed by the user.

**Where people sign in.** The machine file's `azure` block wins over the values built into the installer. On a Mac the
login Keychain comes next (`METIS_AZURE_CLIENT_ID`, `METIS_AZURE_TENANT_ID`, `METIS_ALLOWED_DOMAIN`), then Settings. When
none of them gives a value any more, the last values that came from the machine file or Settings stay in use. The
variables `AZURE_CLIENT_ID`, `AZURE_TENANT_ID` and `ASKTOTO_ALLOWED_DOMAIN` count in a development run only.

**Get the file right.** Save it as UTF-8. A file that is not valid JSON does not stop the app: rules such as
`disableAutoUpdate`, `updateFeedUrl` and `allowedProviders` are then **not applied**. A value of the wrong type is
ignored for that key. Test the file on one PC before you roll it out.

## Updates

- Off: `disableAutoUpdate: true`, or deploy the MSI. The app then says updates are managed by your organisation.
- Pinned: with updates off, the version you deploy is the version that runs. To serve updates yourself, set
  `updateFeedUrl` to an https folder holding `latest.yml` and the installer you want people to have.
- The app never installs an older version. To go back, ship the old code under a higher version number.

## Firewall and proxy

Hosts per feature, with the switch that turns each one off: [NETWORK-EGRESS.md](NETWORK-EGRESS.md). Allow only what you
use. `egressAllowlist` enforces a list inside the app, but some connections bypass it (listed there), so keep the same
list on the proxy.

Most connections use the system proxy, including a PAC script, or `HTTPS_PROXY` / `HTTP_PROXY` when set. The app trusts the
certificates in the operating system store, so a proxy that inspects HTTPS needs its root certificate installed there.
This has not been tested behind a real inspecting proxy.

## The Windows helper program

`metis-win-helper.exe` is part of Métis, in `resources\win-helper\` inside the install folder (per user:
`%LOCALAPPDATA%\Programs\Metis`). It runs as the signed-in user and tells the app the title and process of the window
in front, which of Ctrl, Alt, Shift and Windows are held (hold to talk), whether a file is on the PC or only in the
cloud, which processes started which, and the battery level. It never installs a keyboard hook, types or clicks,
writes a file or uses the network, and it never reports which other key was pressed. If your antivirus or application
control blocks unknown programs, allow this file, by publisher (signed releases sign it like `Metis.exe`) or by path.
If it is blocked, removed or stops, Métis does the same jobs with PowerShell and uses more memory. When the file is
there but fails, the log gets a `[win-helper]` line and that job stays with PowerShell until Métis is restarted. If
PowerShell is blocked too, what depends on those answers stops working.

## The library of TinyASR

`resources\tinyasr-core\tinyasr-core.win32-x64.node` runs the TinyASR speech model. It is a native library that is not
signed on its own, also in a signed release. If your application control blocks unsigned libraries, allow it by path or
hash. When it is blocked or removed, meetings run on Whisper and say so.

## When something is blocked

| Cause | What the user sees | Audit log |
|---|---|---|
| Provider not in `allowedProviders` | "... is not on your organization's approved provider list." | |
| `allowedProviders: []` | "Your organization allows no AI. Ask your IT team." | |
| Host not in `egressAllowlist` | The same messages as when offline | `net.egress.blocked` (host name) |
| Updates off | "Updates are managed by your organisation." | |
| Setting in `locked` | The control is greyed, often with "Managed by your organization" | |
| On-device speech blocked | "On-device speech is turned off by your organization." | |
| Sign-in from another organisation | "That account is outside your organization." | `auth.denied` |
| Tool server not on the company's list | "Blocked by your organisation." with the rule name. Under Connections, "Your organisation decides which tool servers can be used" | `custom_mcp.call` with `policy_blocked`, for a call that was refused. The rule name stands on screen only |

The audit log is described in [AUDIT-LOG.md](AUDIT-LOG.md).

## Support

Ask the user for one of these. Neither is sent anywhere by itself.

1. **Settings, Privacy, Export diagnostics bundle.** Logs, crash notes and version history, with a preview before saving.
   Meetings and settings are not included. Keys, email addresses, account names in file paths and content fields are
   removed. A name written in the middle of an ordinary log sentence cannot be recognised: look at the preview.
2. **Tray icon, Troubleshooting, Copy diagnostics summary.** Counts only, on the clipboard.

User data is in `%APPDATA%\asktoto` (macOS: `~/Library/Application Support/asktoto`). Meetings are in the folder shown
in Settings, Meetings. "Delete all my data" is in the same place.

# Runbook: custom MCP and Microsoft 365 research (administrator)

How an administrator enables the two features this block controls: **custom MCP servers** (which Ask can use for the
read-only tools an owner opts in) and the **Microsoft 365** connection in Settings. Both are **off by default**.
Nothing is admitted until the machine-wide managed config says so. Status of what is proven:
[`docs/RELEASE-NOTES-2.12.md`](../RELEASE-NOTES-2.12.md) (CAP-30 is pending qualification). Hosts contacted:
[`docs/NETWORK-EGRESS.md`](../NETWORK-EGRESS.md).

> **What is on in this build.** Everything is **off by default**; an administrator turns each part on. Microsoft 365
> needs an **Entra app registration per organisation** (section 1); without it the Settings card says it is not
> configured. **Ask does not use Microsoft 365 in this version**: `m365.enabled` only lets users connect in Settings, and
> no mail, calendar or file content is sent to an AI provider. **Entra bearer registrations** for remote servers are
> wired: when an administrator lists a single-resource scope for a server, Métis mints a short-lived token silently, per
> call, from the signed-in **session account** only (never another cached account), and sends it only to that server.
> It is never stored or logged. If there is no signed-in session, or the tenant, the allowed e-mail domain or the
> account differs, the call is refused and the user sees that the Microsoft sign-in must be renewed. Nothing here has
> been run against a real Microsoft 365 tenant or a real Windows machine.

Examples use fake placeholders (`<tenant-id>`, `<client-id>`, `mcp.example.com`). Replace them with your own; never
paste real identifiers into tickets or chat.

## 1. Microsoft 365: app registration

You need one **Entra app registration per organisation** (single-tenant, the same one Métis sign-in uses). No
multi-tenant app and no publisher verification are needed.

1. Platform: **Mobile and desktop applications**, redirect `http://localhost` (Métis uses a loopback address with a
   random port and PKCE).
2. Supported account types: this organisation only. Put the client id and tenant id in the existing Azure SSO
   settings of the managed config (see `docs/ENTERPRISE_RELEASE.md`).
3. API permissions, Microsoft Graph, **Delegated** only:

| Scope | Used for |
| --- | --- |
| `User.Read` | Sign-in identity |
| `Calendars.Read` | Upcoming events |
| `Mail.Read` | Mail search |
| `Files.Read` | Search of the signed-in user's own OneDrive |

Métis refuses to request or accept any other scope: no `Sites.Read.All`, no `Files.Read.All`, no `*.All`, no
`ReadWrite` and no `.default`. SharePoint site search is not offered in 2.12.

## 2. Admin consent

`Mail.Read` and `Files.Read` are asked for incrementally when the user chooses Connect for Microsoft 365 in Settings.
If your tenant blocks user consent, grant tenant-wide admin consent for the four delegated scopes above in the Entra
admin centre first, otherwise the user sees a consent-required message. Consent can be withdrawn there at any time.
Not yet verified against a real tenant (see the release notes).

## 3. Managed config: the `customMcp` block

Put the block in the machine-wide file: `/Library/Application Support/Métis/managed-config.json` on macOS,
`%ProgramData%\Métis\managed-config.json` on Windows. On Windows the file must be owned by an administrator and not
writable by ordinary users, or Métis ignores it and denies. Only this file can grant; the per-user file can only
restrict. A malformed block denies everything (`customMcp.invalid`).

```json
{
  "customMcp": {
    "allow": true,
    "killSwitch": false,
    "m365": { "enabled": true },
    "allowedHosts": ["mcp.example.com"],
    "allowPrivateNetwork": false,
    "maxTools": 20,
    "servers": [
      {
        "url": "https://mcp.example.com/mcp",
        "tools": ["search_docs"],
        "scopes": ["api://00000000-0000-0000-0000-000000000000/Research.Read"]
      }
    ],
    "allowStdio": false,
    "stdioExecutables": []
  }
}
```

| Key | Meaning |
| --- | --- |
| `servers` | The allowlist. **Absent or null: no server is admitted** (`customMcp.notConfigured`). Each entry is an `https` `url` (no query or fragment) or a `command` object (`path`, 64-hex `sha256`, the exact `args` the server runs with, required: `[]` means "no arguments" and a command entry without `args` is never launched; optional `envKeys`); exactly one of the two. |
| `tools` | Optional per entry: only these tool names. Absent means every tool the server lists. |
| `scopes` | Optional per entry: the delegated scopes the server may be given an Entra bearer for. Absent means none. A custom server can only be given a single-resource scope for your own application: `api://<guid>/<name>`, or `https://<host>/<name>` where the host is the server's own host (or shares its registrable domain). Every Microsoft first-party resource (SharePoint, Azure including `management.azure.com`, `vault.azure.net`, Dynamics, Power BI, Graph) and any name containing `.All`, `ReadWrite` or `.default` is refused for a custom server and is never requested; the Graph scopes above belong to the Settings Microsoft 365 connection only. The token is minted per call for the signed-in session account (see the note at the top). |
| `m365.enabled` | Lets users connect Microsoft 365 in Settings (default `false`; the card then says it is not turned on by your organisation). Ask does not use Microsoft 365 in this version, so this switch does not make Ask search it. A `sharePoint` key is invalid. |
| `allowedHosts` | Optional host restriction on top of the egress guard. |
| `allowPrivateNetwork` | Default `false`: private, link-local and cloud-metadata addresses are refused (metadata is always refused). |
| `allowStdio`, `stdioExecutables` | stdio servers (below). Default off. |
| `maxTools` | Upper bound on tools kept per server. |

`npx` servers are refused. Legacy SSE servers are not supported.

### stdio servers

A stdio server runs as a **local process** with the user's rights. Métis's egress guard does not see its network
traffic, so restrict it at the proxy or firewall. List it by absolute path plus SHA-256 and set `allowStdio: true`. On
Windows the file and its folder must not be writable by non-administrators; `.cmd` and `.bat` run only through a
hardened shim that refuses shell metacharacters. The environment passed to the process is a minimal allowlist from Métis
plus the registration's own variables. Without an admin pin a registration may set only `MCP_*` names, `LOG_LEVEL`,
`DEBUG`, `TZ`, `NO_COLOR`, `FORCE_COLOR`, `LC_ALL` and `LC_CTYPE`, and never a secret-looking name; list further exact
names in `envKeys` to allow them. Loader and interpreter hooks (`NODE_OPTIONS`, `LD_PRELOAD`, `DYLD_*`, `ELECTRON_*`)
are always dropped, even if listed.
On macOS the pinned file and its folder must be owned by the user or root and not group- or world-writable, and every
folder above must be owned by the user or root, not world-writable, and group-writable only when root owns it; otherwise
Métis refuses to launch. The file is re-checked after hashing and refused if it changed meanwhile. The process starts in
the pinned file's folder. Interpreters and package runners (`env`, `osascript`, `git`, `awk`, `npm`, `pnpm`, `yarn`,
`bunx`, shells, `python`, `node`, ...) are recognised by the resolved file name too, and run only with their full
arguments pinned in the server entry; `npx` and `npx-cli.js` are refused. In node mode (`node <script>`) only the script
is hashed, so everything inside the script's folder must also be non-writable by others and the tree must stay under
2000 entries; code `require`d from outside that folder is not covered. When a session closes, or Métis quits, the
server's whole process tree is killed.
Windows behaviour is tested on macOS through injected platform seams and, on every push, by the `windows-latest` job of the quality matrix in `build.yml`; a run on an installed Windows build has not been done.

## 4. Kill switch

Set `"killSwitch": true` in the admin file. Every custom MCP call and Microsoft 365 connect are refused with
`customMcp.killSwitch`, even if `allow` is true; the per-user file cannot undo it. To disable only Microsoft 365, set
`m365.enabled` to `false`. Signing out of Métis also turns the sources off for that user. Users can Disconnect
Microsoft 365 in Settings, and remove a server or turn off Use for Ask for a tool.

## 5. What users and admins should know

- Ask sends the question the owner **typed** (secrets removed) to each tool turned on with Use for Ask (at most three in
  parallel), only for a plain typed Ask. Meeting content is never sent: asks built from the live transcript, including a
  typed question asked during a live meeting, do not use research tools. Results reach the model under their own
  "connected research tools" header, cited by source, not as past meetings. Microsoft Graph is not called for an Ask in
  this version. The model never chooses or triggers tool calls.
- Tool output and server descriptions are treated as untrusted data and shown to the model as quoted data.
- Tools that change something wait for the owner's confirmation card; they are never research tools.
- Behind a TLS-inspecting proxy, exempt the hosts or expect connection errors
  (see the corporate TLS inspection note in `docs/NETWORK-EGRESS.md`).

## 6. Checks

The policy rules above are covered by the policy tests; they are resolved here and run in CI:

```bash verify-dry
npx vitest run src/main/features/custom-mcp/policy.test.ts
npx vitest run src/renderer/src/features/settings/DataDisclosureSection.test.ts
```

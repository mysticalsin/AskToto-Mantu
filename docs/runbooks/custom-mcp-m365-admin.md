# Runbook: custom MCP (administrator)

How an administrator decides which **custom MCP servers** (tool servers) Métis may use. There are two kinds:

- **Servers the company approved.** They are **off by default**: there are none until the machine-wide managed config
  lists them (section 2). Each one then has a **Connect** button in Settings, Advanced, Connections, under Custom
  connectors, Custom MCP server. After that the person presses **Review and turn on** and confirms.
- **Servers a person adds** in the same place under **Add custom MCP**: an https address, or a local program that the
  person confirms. The coach can search them. This is the person's own choice while no managed file has a `customMcp`
  block.

With a `customMcp` block only the servers on its list run, a person's own included. The form is closed and names the
rule. A server added earlier is not asked any more, and can only be disconnected and removed. A local program that still
runs stops when that page opens or the coach looks for its sources. The same holds while the company's file is there but
cannot be used.

Polo, Odoo, HubSpot, Spotlight Ref and Pipedream have rows of their own on that page and are not part of this rule.
`egressAllowlist` decides which hosts they can reach.

To allow no custom MCP server at all:

```json
{ "customMcp": { "allow": false } }
```

The Microsoft 365 research connect card is removed. `customMcp.m365.enabled`
is still parsed so an existing file stays valid, and it does not open a card. The kill switch still stops custom MCP.
Entra sign-in, the Outlook agenda, Outlook drafts and Teams transcript backfill stay, and this switch does not
control them. Status of what is proven: [`docs/RELEASE-NOTES-2.12.md`](../RELEASE-NOTES-2.12.md) (CAP-30 is pending
qualification). Hosts contacted: [`docs/NETWORK-EGRESS.md`](../NETWORK-EGRESS.md).

Examples use fake placeholders (`mcp.example.com`). Replace them with your own; never paste real identifiers into
tickets or chat.

## 1. Microsoft 365 research connect

That Settings card is removed. Do not add Graph permissions for it, and do not ask anyone to press Connect.
An admin file may still contain `"m365": { "enabled": true }`. Métis accepts the key and does not open a card.
Entra sign-in, the Outlook agenda, Outlook drafts and Teams transcript backfill use their own sign-in.

## 2. Managed config: the `customMcp` block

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
| `servers` | The allowlist. **Absent or null: no server is admitted** (`customMcp.notConfigured`). Each entry is an `https` `url` (no query or fragment) or a `command` object (`path`, 64-hex `sha256`, optional exact `args` and `envKeys`); exactly one of the two. List each address, and each program with its arguments, once: of two such entries the first counts. |
| `label` | Optional per entry: the name people see, 1 to 60 characters. Without it a server is shown by its host, and a local program as "This device". |
| `catalog` | Optional per entry, for two built-in uses: `spotlight-ref` (sales references for the coach) and `company-brain` (the company's knowledge for Ask: while it is on, it gets each question typed in Ask, without a tick). Leave it out for any other server. When you add, change or remove it, people review again before the new use starts, and the old use stops within seconds. |
| `tools` | Only these tool names. For an https server it is optional, and absent means every tool the server lists. **For a local program it is needed**: absent means none, and **Review and turn on** answers `customMcp.toolNotListed`. |
| `scopes` | Optional per entry: the delegated scopes the server may be given an Entra bearer for. Absent means none. Only `openid`, `profile`, `offline_access`, `User.Read`, `Mail.Read`, `Calendars.Read`, `Files.Read`, or a single-resource scope (`api://<guid>/<name>`, `https://<host>/<name>`) are accepted. |
| `m365.enabled` | Parsed and ignored by the interface (default `false`). It does not open a connect card. A `sharePoint` key is invalid. |
| `allowedHosts` | Optional host restriction on top of the egress guard. |
| `allowPrivateNetwork` | Default `false`: private, link-local and cloud-metadata addresses are refused (metadata is always refused). |
| `allowStdio`, `stdioExecutables` | stdio servers (below). Default off. |
| `maxTools` | Upper bound on tools kept per server. |

`npx` servers are refused. Legacy SSE servers are not supported.

### stdio servers

A stdio server runs as a **local process** with the user's rights. Métis's egress guard does not see its network
traffic, so restrict it at the proxy or firewall. List it by absolute path plus SHA-256, in `stdioExecutables` and in
`servers`, and set `allowStdio: true`. In PowerShell `Get-FileHash <file>` gives the hash.

```json
{
  "customMcp": {
    "allowStdio": true,
    "stdioExecutables": [{ "path": "C:\\Program Files\\Approved Tools\\finder.exe", "sha256": "<64 hex characters>" }],
    "servers": [
      {
        "label": "Reference finder",
        "command": {
          "path": "C:\\Program Files\\Approved Tools\\finder.exe",
          "sha256": "<64 hex characters>",
          "args": []
        },
        "tools": ["search_references"]
      }
    ]
  }
}
```

On Windows the file and its folder must not be writable by non-administrators, as under Program Files; `.cmd` and `.bat`
run only through a hardened shim that refuses shell metacharacters. The environment passed to the process is limited to
the names you list in `envKeys`; loader and interpreter hooks (`NODE_OPTIONS`, `LD_PRELOAD`, `DYLD_*`, `ELECTRON_*`) are
always dropped.

A script (`.js`, `.mjs`, `.cjs`) as `path` runs with the Node that comes with Métis. On Windows that Node must not be
writable by non-administrators either. In the usual installation, per user, it is, so such a script is refused there
(`customMcp.stdioUntrustedAcl`). Approve a program instead, or `node.exe` under Program Files with the script in `args`.
Shells and interpreters are admitted only with `args`, and the hash then covers the interpreter, not the script: keep the
script where only administrators can write.

One program can serve several servers, for example two scripts for PowerShell. Give each its own entry in `servers` with
its own `args`; an entry with exactly these arguments goes before one without `args`. In `stdioExecutables` a path counts
once, with the first hash listed for it.

Windows behaviour is tested on macOS through injected platform seams and, on every push, by the `windows-latest` job of
the quality matrix in `build.yml`. The packaged app was tried once on two hosted Windows machines, from Connect to the
answer ([what was tried](../qa/CAP-30-WINDOWS-TEST-PLAN.md#3-tried-in-the-packaged-app)). A PC managed by a company, with
a standard user, has not been tried.

## 3. Kill switch

Set `"killSwitch": true` in the admin file. Every custom MCP call is refused with `customMcp.killSwitch`, even if
`allow` is true; the per-user file cannot undo it. Setting `m365.enabled` to `false` does not sign the user out of
Entra and does not turn off the Outlook agenda, Outlook drafts or Teams transcript backfill. Users remove a server
or turn off Use for Ask for a tool.

## 4. What users and admins should know

- Ask sends the question the owner **typed** (secrets removed) to each tool turned on with Use for Ask (at most three
  over all servers; a further tick is refused) and to the company's knowledge server while it is on, only for a plain
  typed Ask. Meeting content is never sent: asks built from the live transcript or from a
  coach card, and a typed question asked during a live meeting, do not use research tools. What is on the screen is never
  sent. While Métis takes the screen along, a typed question that points at it with a word like "this" or "here" ("What
  does this slide say?") is not sent either. Results reach the model under their own "connected research tools" header,
  cited by source, not as past meetings. Microsoft Graph is not called for an Ask. The model never chooses or triggers
  tool calls.
- Each of these servers has up to eight seconds. The answer waits up to ten seconds in all, and 1.5 seconds when the AI
  is a command-line tool, counted from the look into the person's own notes. Then it goes out with what has arrived; only
  the slow server is left out. When the look into the notes takes all that time, no server is asked. A question goes to
  each server once, also when another AI takes over. A knowledge server that failed, or gave no answer in its eight
  seconds, is asked again after 30 seconds.
- A change of the `customMcp` block, except of a `label`, asks people to press **Review and turn on** again for the
  servers that are on, and to tick Use for Ask again. One that reads Degraded, because its last check failed,
  needs **Refresh tools** first. A server the new rules do not admit (another address, path,
  argument or scope, a host that is no longer allowed, more tools than `maxTools`, or tool servers switched off) is
  blocked instead. Once you allow it again, they press **Connect** again.
- A server that is on again after a failed check keeps its Use for Ask ticks as far as three over all servers allow.
- Métis asks the rules when Connections opens and before every call. A switch that was set and lifted while it was closed
  changes nothing on that PC.
- Tool output and server descriptions are treated as untrusted data and shown to the model as quoted data.
- Tools that change something wait for the owner's confirmation card; they are never research tools.
- Behind a TLS-inspecting proxy, exempt the hosts or expect connection errors
  (see the corporate TLS inspection note in `docs/NETWORK-EGRESS.md`).

## 5. Checks

The policy rules above are covered by `src/main/features/custom-mcp/policy.test.ts`, which runs in GitHub Actions.

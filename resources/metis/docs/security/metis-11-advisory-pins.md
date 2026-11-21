# METIS-11 advisory pins (proposal only)

No dependency was changed. Tony has to approve any lockfile or package.json edit.

`npm audit --omit=dev` on 2026-11-21 reported moderate advisories. Reachability from this tree looks poor. The license server uses `express.json()` and `qs.parse`, not `qs.stringify` with `arrayFormat: 'comma'`. Desktop production code uses the MCP client. `McpServer` appears in `src/main/mcp/mcpClient.test.ts`, not in the shipped main process.

## Proposed changes (not applied)

License server, `resources/metis/license-server/package.json` override `"qs": "6.16.0"`:

- Move the override to a `qs` release above 6.16.0.
- Re-run `npm audit --omit=dev` in `license-server` and refresh `package-lock.json` with `npm ci` only after that override is chosen.
- Advisory: GHSA-6pq8-jhm2-2vcw, `qs` 6.7.0 through 6.16.0, `qs.stringify` throws on a hostile `toString`.

Desktop lockfile, under `@modelcontextprotocol/sdk`:

- `hono@4.13.13` is inside GHSA-4m76-xfj5-7975, GHSA-h7mg-cq63-vhpq, GHSA-46wx-v44x-9hh2, and GHSA-4h7h-rv7c-7m2v (`hono` `<=4.13.15`).
- `@hono/node-server@1.19.17` is inside GHSA-rmxm-3fg6-px4f and GHSA-jpvv-r467-5p4w (`@hono/node-server` `<=2.1.2`).
- Bump `@modelcontextprotocol/sdk`, or add an override, so `hono` is `>=4.13.16` and `@hono/node-server` is `>=2.1.3`. Then refresh the desktop lockfile.

Runtime ranges in `resources/metis/package.json` use `^`. `package-lock.json` is what `npm ci` installs. Electron stays pinned at `43.8.3`. Keep the lockfile in review when those bumps land.

`npm audit --omit=dev` is expected to exit 0 in `license-server` and in the desktop package after the bumps. It does not today. That audit was not re-run here, and the lockfiles were not modified.

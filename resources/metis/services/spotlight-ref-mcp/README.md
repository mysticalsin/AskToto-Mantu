# Spotlight Ref MCP

Read-only stdio server for reference-project search. The coach and Ask call
`search_references` with one `query` argument. `get_reference` fetches one
record by id and is not a research tool.

This package ships a fictitious fixture and a file adapter. It does not choose
where Mantu's real reference library lives. That decision is D-SPOT-01
(pending). Hosted https is one of those options: the same tools would sit
behind another transport in a later brief. Do not point this server at a real
client export in git.

## Run

```bash
node services/spotlight-ref-mcp/scripts/build.mjs
SPOTLIGHT_REF_DATA=/absolute/path/references.json node services/spotlight-ref-mcp/dist/server.mjs
```

With no `SPOTLIGHT_REF_DATA`, the server reads `data/references.json` in the
same folder as the built script (`<folder>/data/references.json`). The path
must be absolute, must not be a `//` or UNC path, and must not contain a `..`
segment or a control character. A missing file, a file over 20 MB, or more
than 50,000 rows exits 2.
The process opens no socket and writes no file. Logs go to stderr and carry
counts and timings only.

## Data file

JSON array, or CSV with a header row (names are case-insensitive). Fields:
`id` (1-64, `[A-Za-z0-9_-]`), `client` (80), `project` (120), `sector` (60),
`country` (60), `year` (integer 1990-2100), `topics` (1-12, each 64),
`summary` (600), `outcome` (400). Optional `fictitious` (`true` or `false`,
any case). In CSV, `topics` is `;`-separated inside one column. Invalid rows
are skipped and the skip count is logged. Strings are trimmed, control and
bidi characters are removed, and fields are capped.

The file adapter is `createFileSource`. A later source only has to implement
`ReferenceSource`. The tracked fixture is `fixtures/fictitious-references.json`.
Every record has `"fictitious": true`. Invented companies only.

Query grammar, the same string the coach builds:

- `Company; tag, tag`
- `tag, tag` (tags only)
- `Company` (company only)
- anything else is a free-text question

`search_references` returns `{"results":[{"id","title","why"}]}` with at most
5 items. `title` is `Client · Project` (80 characters). `why` is the match
reason (120 characters). No match returns `{"results":[]}`.

## Test and build

```bash
npm run test:spotlight-ref
npm run build:spotlight-ref
node services/spotlight-ref-mcp/scripts/print-policy.mjs /absolute/path/server.mjs
```

`build:spotlight-ref` writes one deterministic `dist/server.mjs` (esbuild,
platform node, ESM, target node 22, no sourcemap). Run the test command through
the goal-loop isolate wrapper. It is not chained into root `npm test`.

## Admin policy

IT copies `server.mjs` to an admin-only folder and places the data file at
`data/references.json` in that same folder. `print-policy.mjs` prints the
`servers[]` entry. Métis also requires the same path and hash in
`stdioExecutables`, because a bare `node` launch is pinned on the script.
`allow` and `allowStdio` stay on. The block is:

```json
{
  "customMcp": {
    "allow": true,
    "allowStdio": true,
    "stdioExecutables": [
      { "path": "<deployed>/server.mjs", "sha256": "<hex>" }
    ],
    "servers": [
      {
        "command": {
          "path": "<deployed>/server.mjs",
          "sha256": "<hex>",
          "args": []
        },
        "tools": ["search_references", "get_reference"],
        "label": "Spotlight Ref",
        "catalog": "spotlight-ref"
      }
    ]
  }
}
```

On Windows the file and its folder must be writable only by administrators.
If the data file is not at `data/references.json` beside the script, pin
`SPOTLIGHT_REF_DATA` as `"envKeys": ["SPOTLIGHT_REF_DATA"]` on that command.
The default allowlist does not pass that name through.

In Métis: Settings, Connections, Add, the Spotlight Ref tile, Test, Connect,
then switch Coach on (and Ask if wanted). Coach stays off until that switch.
`label` and `catalog` are read once mcp-hub-1 has merged. Before that, add the
same command through Custom MCP and set the label to `Spotlight Ref`.

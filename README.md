# Métis

Desktop meeting copilot and note-taker (Electron + React + TypeScript), with its supporting services.

Slug: `metis`

This repository follows the Azure DevOps MCP VibeApps App layout. The application source lives in
[`resources/metis/`](resources/metis/README.md); read [`resources/metis/AGENTS.md`](resources/metis/AGENTS.md) before working in
it. `.appengine/`, `.mcp/` and `infra/` hold only a README until the first VibeApps deployment fills them and adds
`azure-pipelines-*.yml`; their content is generated and never hand-edited. See [`resources/metis/docs/vibeapps/README.md`](resources/metis/docs/vibeapps/README.md).

Behaviour is specified with [GitHub Spec Kit](https://github.com/github/spec-kit): rules in
[`.specify/memory/constitution.md`](.specify/memory/constitution.md), area specs and the process in
[`specs/README.md`](specs/README.md), and the `/speckit-*` skills in `.claude/skills/`.

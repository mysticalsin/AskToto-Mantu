# Métis on Azure DevOps (VibeApps)

Internal notes for agents and people working in the Azure DevOps copy of Métis. This folder is not synced to the
public repository; keep these notes out of `AGENTS.md` and every other synced file.

The canonical remote is the public GitHub repository; this VibeApps repo is a mirror. Work pushed here still
passes every station of the code factory procedure (`AGENTS.md`, section 7).

- **Branch names.** The MCP gateway only accepts names that start with `ai/`: use `ai/M2-XXXX-slug` or
  `ai/fix-<slug>` here instead of the `AGENTS.md` section 4 name. The same work keeps its section 4 name on GitHub.
- **No dev merges or deployments.** Never use the gateway's merge-into-`dev` tool or the VibeApps dev deployment
  for this repo. The tool has no human approval step. Staging is a green draft PR; the merge follows the promote station of `AGENTS.md` section 7.
- **File modes.** The gateway writes every file as `644`, so an executable such as
  `resources/metis/license-server/deploy/run.sh` loses its mode. Change those through a normal git push or the web
  editor, then read the mode back from the tree.
- **`.env` files.** The gateway refuses `.env*` paths. Never commit a real `.env` and never work around the refusal.
- **PR descriptions.** Azure DevOps PRs do not load `.github/pull_request_template.md`: copy its sections into the
  description by hand. A description over 4,000 characters was not saved (observed 2026-11-05): keep it shorter
  and read it back.

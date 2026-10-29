# .appengine

Filled by the first VibeApps deployment (`vibeapps_app_deploy`). It then holds `app.json`: the app identity (`appId`, `slug`),
the deployment manifest with each resource's `repoPath`, the dev and prod deployment targets, content hashes and the persisted
Azure resource names.

Never write `app.json` by hand. A hand-written identity makes the MCP treat Métis as an already registered app and fail with an
identity conflict. See [`resources/metis/docs/vibeapps/README.md`](../resources/metis/docs/vibeapps/README.md).

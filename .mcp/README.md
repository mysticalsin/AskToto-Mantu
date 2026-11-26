# .mcp

Filled by the first VibeApps deployment. It then holds the deployment runtime snapshot (`package.json`, `src/`, `scripts/`) and
the pipeline sources (`pipelines/`) that the generated `azure-pipelines-*.yml` call: Validate → Build → Approval → Deploy.

The generated files may be reviewed but their checks must be kept (authoring guide, section 9). Do not copy another app's
`.mcp/`: the runtime is versioned and bound to that app's configuration. See
[`resources/metis/docs/vibeapps/README.md`](../resources/metis/docs/vibeapps/README.md).

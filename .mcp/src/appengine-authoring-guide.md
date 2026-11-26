# VibeApps authoring and deployment contract

This contract applies to every MCP profile that exposes `vibeapps_app_deploy`. Profiles control tool availability, not deployment behaviour. Read this guide before building an app.

## 0. Dev and prod environments

Every app has two environments and the developer chooses which one a deployment targets. Always ask; never guess or default silently. Pass the answer as the required `environment` argument of `vibeapps_app_deploy`.

`dev` registers the app as `<slug>-dev`, provisions into the dev resource group and deploys from the repository's `dev` integration branch: the MCP pushes an `ai/feature-<description>` or `ai/bug-<description>` branch, opens a pull request into `dev` and completes that pull request itself, with no human review and no approval gate. `prod` registers `<slug>`, provisions into the separate prod resource group and keeps the reviewed flow: pull request, human merge, verification that the exact commit belongs to a completed PR into main, then an explicit `ManualValidation@1` human-approval job. Each environment also has its own VibeApps instance: dev apps are registered on https://dev.vibeapps.mantu.com and served at `https://dev.vibeapps.mantu.com/run/<slug>-dev/`; prod apps are registered on https://vibeapps.mantu.com and served at `https://vibeapps.mantu.com/run/<slug>/`. The MCP administrator configures these (`APPLICATION_ENGINE_URL_DEV`, `APPLICATION_ENGINE_URL_PROD`); deployment arguments cannot change them. The two environments never share Azure resources; each has its own container apps, registry, storage, database and app secrets vault, so dev data is never production data.

One repository per app slug holds both. The MCP creates two pipeline definitions, `provision-<slug>-dev` and `provision-<slug>`, and writes both environment configurations into every commit, so the same package can be published to dev first and to prod later without rebuilding. Use `dev` for iteration and `prod` only when the change is ready for review. The choice of environment is MCP-owned: an app repository cannot change which resource group an environment uses, and the dev pipeline cannot deploy a prod-configured commit.

Because the registered slug differs per environment, the public base path differs too: `/run/<slug>-dev/` versus `/run/<slug>/`. Never hardcode either one. The MCP injects `APP_BASE_PATH` (plus `BASE_PATH`, `PUBLIC_URL`, `VITE_BASE_PATH`, `APP_ENVIRONMENT` and `APP_SLUG`) into the static build step, as Docker build arguments for container images, and as container environment variables. Read the base path from `APP_BASE_PATH` in `vite.config` (`base: process.env.APP_BASE_PATH`), in the router basename (`import.meta.env.BASE_URL`), in nginx configuration generated at image build time, and anywhere else a prefix is needed. Declare `ARG APP_BASE_PATH` in the Dockerfile before using it. An app that hardcodes its slug works in one environment and breaks in the other.

## 1. Application routing

Apps are presented under `/run/<slug>/` (`/run/<slug>-dev/` in dev; see section 0). Use relative frontend asset/API URLs and a router/base URL compatible with that prefix. Do not hardcode root `/assets`, `/api`, localhost URLs or build-machine paths. Test browser refresh and deep links, not just the homepage. Vite can use `base: './'`; client routers need the appropriate basename. The proxy may strip the public prefix before forwarding; test both the app's origin routes and the protected URL.

## 2. Databases and persistence

Never use SQLite or a Postgres data directory on Azure Files SMB. Container filesystems and `/tmp` are ephemeral; no implicit database storage is provided. Use the `postgres` or `mysql` resource for a managed database (one engine per app), or explicit `persistence: {"type":"nfs", ...}` for supported application files. A storageaccount dependency does not automatically mount storage or select a database. NFS requests are 100–1000 GiB, one NFS-enabled resource per app; they create approved supporting network/storage resources and require human review. Use the emitted `APP_PERSISTENT_MOUNT` environment variable. Do not rely on local files for durable data.

Managed Postgres credentials are handled automatically by the approved deployment job. On the first deployment of an app it creates one per-app Key Vault, generates an administrator password and a separate least-privilege application password, and reuses both on every later deployment. Passwords are never accepted from, returned to or logged by the model, and are not stored in the repository. `APP_DEPLOYMENT_POSTGRES_SECRET_JSON` remains supported only to point at an existing administrator secret; it is no longer required.

The deployment job also creates the `appuser` login, grants it rights on the requested database, and injects the connection into every containerapp/worker that declares `dependsOn` on the postgres resource. Those containers receive `DATABASE_URL` plus `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` and `PGSSLMODE=require`; `DATABASE_URL` and `PGPASSWORD` are container-app secret references. A container that does not declare the dependency receives nothing. TLS is required, so the application must not disable certificate validation. Schema creation and migrations remain the application's responsibility and must be safe to run repeatedly. No database sidecar manifest is supported.

Managed MySQL (Azure Database for MySQL flexible server) works the same way through the `mysql` resource: the same per-app Key Vault, a generated administrator password and a separate `appuser` login that holds rights on the requested database only and may connect over TLS only. Containers that declare `dependsOn` on the mysql resource receive `DATABASE_URL` (`mysql://appuser:...@<host>:3306/<database>?ssl-mode=REQUIRED`) plus `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD`, `MYSQL_DATABASE` and `MYSQL_SSL_MODE=REQUIRED`; `DATABASE_URL` and `MYSQL_PASSWORD` are container-app secret references. The server refuses unencrypted connections, and MySQL drivers do not agree on a URL option for TLS: if the driver ignores `ssl-mode`, enable TLS in the driver configuration (for example `ssl: { rejectUnauthorized: true }` in mysql2) and keep certificate validation on. An app declares either `postgres` or `mysql`, never both, because both provide `DATABASE_URL`.

## 3. Container application contract

Each containerapp or worker resource is built from one Dockerfile and runs one container. Listen on `0.0.0.0` at the manifest `port` (default 8080); expose the same port in the Dockerfile and provide a health endpoint. Containerapp has HTTP ingress; worker has no public ingress. Frontend and API can be combined in one image/process supervisor if appropriate; do not request an unsupported multi-container/sidecar layout. Write temporary data under `/tmp` or durable files under an explicit NFS mount, not an assumed writable persistent `/app`.

The MCP generates ACR, registry credentials, Container Apps environments, Bicep, deployment scripts and resource names; agent pools, subscription and resource group come from the existing server configuration. Do not submit custom infrastructure templates, arbitrary Azure CLI steps, additional resource types, role assignments, pipeline parameters or deployment-target overrides. The Bicep files in an app PR are review copies: the pipeline regenerates infrastructure from the MCP-provided runtime snapshot under `.mcp/`. This runtime and the YAML live in the app repository and are editable; human review must preserve their checks.

### 3a. Every app is built to run as several instances

This is a general rule for every app, in dev and in prod: build it so several instances can run at once. Any request can reach any instance, and instances can start or stop at any time. `vibeapps_app_preflight` checks this, and the deploy tool and the pipelines refuse apps that fail it.

**How many instances actually run** depends on the environment:

- **dev:** always a single instance that sleeps when idle (scales to zero) to save cost. The first request after a quiet period is slower while it wakes. The MCP forces this; `maxReplicas` is ignored for dev.
- **prod:** the developer decides. **Always ask the developer** before a prod deploy: single instance or multiple instances, and if multiple, what is the maximum (2-5)? Put the answer in the containerapp's `maxReplicas`. Without an answer, prod defaults to a single instance (`maxReplicas: 1`); this also applies to existing apps. Prod always keeps at least one instance running, and with `maxReplicas` above 1 it scales out at 50 concurrent HTTP requests per instance.

The MCP writes the scale block into the generated template; nothing else in the manifest changes it.

**Rules:**

- Don't keep state in memory or on local disk between requests. No in-memory sessions, carts, caches people depend on, or uploaded files on disk.
- Store data in the provided database (`postgres` or `mysql` resource). Store files in Blob Storage (`storageaccount` resource).
- Keep login and session state in signed cookies or the database, not in server memory.
- Don't use SQLite or any file-based database.
- Background or scheduled work must be safe to run more than once at the same time (use a database lock or a unique job key), or run as a separate `worker`.
- Read all configuration from environment variables. Don't write config files at runtime.
- Handle `SIGTERM`: stop accepting new work and finish open requests within 30 seconds.
- Serve under the `/run/<slug>/` path VibeApps assigns (read `APP_BASE_PATH`), and don't rely on sticky sessions.

There are no container-local volumes and no database sidecars. If an app needs a database, declare a managed `postgres` or `mysql` resource. The only supported mount is an explicit NFS `persistence` share, which all instances share; it is not a place for a database.

**Preflight blocks** (errors): in-memory session stores, timers and cron jobs in the web process, writes to local disk outside `/tmp`, and uploads saved to disk. A missing `SIGTERM` handler is a warning.

### Resource naming and existing applications

New top-level resources use `<resource-type>-<registered-app-slug>`. Globally unique names include a stable uniqueness suffix; storage accounts and registries omit hyphens because Azure does not allow them. Provider length limits are respected. Multiple same-type resources get a suffix only when needed to avoid a collision. Database names, explicitly selected queue names, and required child names such as `default` are not renamed by this convention.

Names are persisted per environment in MCP-generated `resourceNaming` metadata and reused on later template generations. Existing resource names, including names recorded in existing Bicep, are preserved; only newly added resource identities receive the new convention. Removed entries stay reserved so removing and re-adding a manifest resource does not change its name. A naming-policy update must never rename, delete, or migrate existing resources, change their resource group, or replace existing credentials. Existing app branches and historical pipeline runs remain unchanged when the MCP server is updated.

## 4. Frontend and API behaviour

For SPAs, serve `index.html` for valid frontend routes and preserve actual missing-file errors. If nginx fronts an API within the same image, configure a working `/api/` proxy to the real backend port. Do not assume an API sidecar exists. For static websites, the package must include the configured index file; a Node frontend must also include a lockfile and `npm run build` producing `dist/`. Otherwise prebuild the site and package the output directory. Untrusted Node build scripts run on a separate hosted build agent without Azure deployment credentials. Private feed credentials are not supplied automatically.

## 5. Authentication, Key Vault and SharePoint

VibeApps authenticates the user before proxying `/run/<slug>/` to the container and forwards the signed-in identity as `X-Forwarded-User-Email`, `X-Forwarded-User-Name` and `X-Forwarded-User-Id`. Read the user from those three headers only; treat them as the authenticated identity and never trust a client-supplied value for them. Easy Auth headers such as `X-Ms-Client-Principal-Name` are never set, because container apps get no authConfigs. A request without those headers did not come through VibeApps: the container FQDN is reachable directly, so protect write operations accordingly instead of assuming the caller is signed in. A dev-only fallback header must be ignored unless an explicit non-production flag is set.

Do not hardcode localhost CORS origins; use approved runtime origins. Keep credentials out of source, ZIPs, metadata, logs and responses. A containerapp/worker with an explicit dependency on a keyvault gets a managed identity, read/list access to secrets and `KEYVAULT_URI`. The MCP never accepts or creates Key Vault secret values. A human supplies the approved secret values after vault creation; the application must handle missing secrets gracefully.

Only the app owner can write those values. On the first deployment the MCP records the signed-in caller as owner (`ownerObjectId` in `.appengine/app.json`) when `ownerEmail` matches the signed-in user, and keeps that owner on later updates. Every manifest `keyvault` then grants the owner secret `set` only: no get, list or delete. Deploy as the owner and pass on the `keyVaultOwnerAccess` block of the deploy result: the owner runs `az keyvault secret set` with the vault name printed in the deployment log. Tell the owner which secret names the app expects. Never ask for secret values in chat and never package `.env` files; read those values from Key Vault at runtime.

For Microsoft Graph/SharePoint, prefer a least-privilege identity and narrowly scoped site permissions. A platform administrator must grant the required application permissions/admin consent and site access. Read application credentials from Key Vault at runtime when an application credential is required. Provisioning a vault does not grant Microsoft Graph permissions. Never request broad tenant permissions merely to make a test pass.

## 6. Allowed resource manifest

The only resource types are `staticwebsite`, `containerapp`, `worker`, `postgres`, `mysql`, `redis`, `storageaccount`, `keyvault`, `queue`. At most 16 resources; one each of storageaccount, keyvault and redis; one database (postgres or mysql, not both); one NFS-enabled container resource. At least one staticwebsite or containerapp is required for VibeApps registration. Resource names are lowercase app-local identifiers and must be unique. `dependsOn` must refer to existing resource names, may not contain cycles, and is used for provisioning order. A queue must depend on exactly one storageaccount; queue names must satisfy Azure's 3–63 character lowercase queue-name rules.

Unknown fields/resource types and unapproved SKUs are rejected. Approved SKUs are Standard_LRS storage, Standard_B1ms Postgres and MySQL, and Basic Redis. PostgreSQL major versions 13–16 are accepted; the default is 16. MySQL version 8.0 is the only accepted version and the default. Supporting ACR/environment/network/file-share resources are generated by the MCP, not arbitrarily requested by the model. No deletion or automatic destructive migration is performed when a resource is removed from a manifest.

### Example: static app

ZIP root contains `web/index.html` and its assets, or a frontend project with a lockfile/build script.

```json
{
  "version": 1,
  "resources": [
    {"type": "staticwebsite", "name": "web", "path": "web", "indexPath": "index.html"}
  ]
}
```

### Example: web container with a vault and storage queue

ZIP root contains `api/Dockerfile` and the application's source. Infrastructure-only resources do not need package folders.

```json
{
  "version": 1,
  "resources": [
    {"type": "keyvault", "name": "vault"},
    {"type": "storageaccount", "name": "store"},
    {"type": "queue", "name": "jobs", "queueName": "app-jobs", "dependsOn": ["store"]},
    {"type": "containerapp", "name": "web", "path": "api", "port": 8080, "maxReplicas": 3, "dependsOn": ["vault", "jobs"]}
  ]
}
```

To add managed Postgres: `{"type":"postgres","name":"db","version":"16","databaseName":"app"}` and make the application depend on `db`. This requires the administrator's existing password-secret reference and application/network wiring described above. To add managed MySQL instead: `{"type":"mysql","name":"db","version":"8.0","databaseName":"app"}` and make the application depend on `db`. To mount application file storage, add `"persistence":{"type":"nfs","mountPath":"/mnt/persistent","sizeGiB":100}` to the container resource. Do not use `dependsOn` as a substitute for runtime connection configuration.

## 7. Mandatory end-to-end tool workflow

1. Read `vibeapps_app_authoring_guide`, choose a stable slug, determine whether this is an existing app and build/test the application locally. Use `update` for an existing app; never create a second identity to bypass an error.
2. Create the ZIP from the intended package root. Exclude `.git`, secrets, `.env` credentials, `node_modules`, generated pipeline YAML and custom Bicep. Paths must be relative and contained in the package; symlinks and path traversal are forbidden.
3. Call `custom_package_create_upload_session`, HTTP PUT the ZIP to the returned uploadUrl using `Authorization: Bearer <uploadToken>` and `Content-Type: application/zip`, then retain its packageId. Never log the temporary token.
4. Run `vibeapps_app_preflight` with the packageId and slug. Fix errors and inspect warnings. Preflight is heuristic and does not replace unit/build/browser tests. The deploy tool runs it again and refuses errors; the pipeline also repeats it on the exact merged commit.
5. Ask the developer whether this goes to `dev` or `prod`, then call `vibeapps_app_deploy` once with operation, environment, slug, name, ownerEmail, ownerName, packageId and deploymentManifest. Also pass `changeType` (`feature` or `bug`) and a short `changeDescription`; they become the working branch name, e.g. `ai/feature-make-things-better`. The shared MCP creates/reuses both pipeline definitions, creates the `dev` branch if missing, pushes the working branch and opens the PR into `dev` (auto-merged) or `main` (human-merged) within the same operation. Do not stop after a low-level branch upload and do not ask the human to merge before creating the pipeline.
6. For `dev`, return the pipeline identifier/link and report `deploying`. Return BOTH the PR and the pipeline for `prod`. In detail: the pushed branch triggers the dev pipeline, which builds, provisions the dev resource group and registers `<slug>-dev` with no merge and no approval. There is nothing for the human to approve. For `prod`, report `pending_merge`. This means setup is complete, not deployed. The human merges the PR into main. The prod pipeline then starts automatically, verifies that its exact commit belongs to a completed PR into main, builds, and waits in an explicit `ManualValidation@1` human-approval job. The job is agentless, rejects on timeout, and prevents the requester from approving their own run. With no named approver list, other users with Queue builds permission can approve; the app owner receives the notification.
7. The MCP-generated runtime then provisions approved resource types, publishes assets and registers exactly once, in the same run and for the same commit. For prod this happens only after approval. Never report deployment success merely because the PR/pipeline was created.

No merge means no deployment for prod; dev has no merge step at all. Feature branches, PR-validation refs and direct main commits without a completed PR cannot deploy. The MCP does not merge, approve, poll indefinitely, queue from a feature branch or require a second model call after merge. `queueRun`, `applicationEngineUrl` and `pipelineClientId` are not deployment-call arguments. Repeating a request for a version already on main does not queue a duplicate run.

## 8. Guardrails and failure handling

Preflight errors, missing runtime/package paths, invalid manifests and identity conflicts are hard failures. The simple workflow does not require `APP_DEPLOYMENT_SECURITY_JSON`, a separate template repository or external approval/branch/template-check configuration. Do not work around them with other write tools, another repository or direct Azure commands. An interrupted request can leave a repository/pipeline/branch behind: inspect the returned error and existing objects; retry the same valid request while its ZIP session remains usable. Pipeline identity conflicts must not overwrite someone else's pipeline. An expired/consumed ZIP requires a fresh upload.

Rejected/timed-out deployment approvals do not deploy. Registration failures fail the deployment job rather than being hidden. A human can retry the failed Azure DevOps job after resolving its cause without returning to the model. Resource creation is incremental, not an all-or-nothing transaction; a failed deployment may leave partially provisioned resources. Do not delete them automatically.

## 9. Simple workflow: requirements and security boundary

No new trusted-template repository, reviewed check fingerprints or `APP_DEPLOYMENT_SECURITY_JSON` is required. The MCP includes the deployment runtime and target configuration under `.mcp/` in the app PR and generates the complete YAML: Validate → Build → Approval → Deploy. Preserve these generated files during review. They are not independently protected from repository edits.

The existing deployment service connection, deployment subscription/resource group, app registration endpoint and agent pools must remain configured and usable. The caller needs existing Azure DevOps permissions to create the repository, pipeline and PR. The project Build Service needs to read the app repository and query completed PRs. An administrator may need to authorize the new pipeline to use the existing service connection/agent pool; this is ordinary Azure DevOps resource authorization, not a new trusted-template setup.

The dev pipeline triggers on `refs/heads/dev` only and verifies that the exact commit belongs to a completed pull request into `dev`, but it has no approval job: the MCP is permitted to complete its own pull request into `dev` and only into `dev`. Merging into any other branch, including `main`, is rejected by the MCP before the request is sent, and branch policies are never bypassed. The dev pipeline can only ever deploy into the dev resource group under the `<slug>-dev` registration. Treat dev as a disposable environment, not a protected one; anyone who can merge into `dev` can change the dev app.

The generated prod pipeline triggers on main only, verifies that the exact commit belongs to a completed PR into main, and repeats that verification before deployment. A separate agentless ManualValidation job requires human approval; reject/timeout prevents Deploy. The requester cannot approve their own run, so another user with Queue builds permission must approve. Static application scripts execute on an isolated hosted build agent without Azure deployment credentials. Registration runs once in the same deployment job.

These checks are inside the application's YAML/runtime, not external protected-resource checks. An authorized person editing those files can weaken or remove them. This is the deliberately simpler design: review and repository permissions are the trust boundary. Existing optional service-connection checks still apply if an administrator already configured them; the MCP neither creates nor disables them. An administrator can retain stronger external checks independently.

Existing apps adopt this workflow through their next deployment PR. Merely updating the MCP does not change existing app branches or historical pipeline runs. There is no manual return to the model after merge: the pipeline handles the remaining build, approval and deployment stages.

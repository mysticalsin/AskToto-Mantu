# Runbook: set up the Métis Operator and connect the installers

This runbook stands up the Métis Operator (the ExCom dashboard) and points the desktop installers at it. The Operator is a
Cloudflare Worker with a D1 database. Every Métis install reports usage and health to it, and never reports meeting content.

Reader: a platform or Azure DevOps administrator who knows Azure DevOps and Cloudflare, not this codebase.

Rules for this page:

- Secrets are named, never written. Enter values only at a hidden `wrangler secret put` prompt.
- `<operator-url>`, `<staging-url>`, `<team>` and `<admin-email-1>` are placeholders. Use your own values.
- Each step ends with "Done when". Do not move on until it is true.

## At a glance

Where things stand today: no installer reports to the dashboard yet. No pipeline or release workflow has the Operator URL or
an enrolment token set, and the Azure DevOps copy of the app predates the build-time URL embed.

| Order | What | Who needs access | Section |
|---|---|---|---|
| 1 | Get the Operator source from the Azure DevOps repo | Azure DevOps repo read | 0, 1 |
| 2 | Create the D1 databases, set the secrets, migrate and deploy staging | Cloudflare account admin | 2 to 6 |
| 3 | Put Cloudflare Access in front of the console, then smoke test | Cloudflare Zero Trust admin | 7, 8 |
| 4 | Deploy production, then create an enrolment token in the console | Cloudflare admin, an owner email | 9, 10 |
| 5 | Bring the Azure DevOps app tree up to GitHub `main`, set the pipeline variables, build | Azure DevOps pipeline admin | 11a |
| 6 | Set the `release` environment secret and variables on GitHub | GitHub repository admin | 11b |
| 7 | Point already-installed seats at the Operator | Intune or a seat's Settings | 11c |
| 8 | Check a test seat shows "Connected" and appears on the dashboard | Any admin | 12 |

Steps 1 to 4 make the dashboard exist. Steps 5 and 6 make new installers report to it. Step 7 covers machines already out
there.

## 0. Where the source lives

The Operator source is not in this repository any more. It was removed from the public GitHub repo (commit `30d2bf11a`,
"clean desktop repo"). On December 24, 2026 it is still on the branch `main` of the Azure DevOps repo `metis`, under the app
folder `resources/metis/`. The branch `dev` no longer has it, so the next merge of `dev` into `main` takes it out there too.
After that, use the history of `main` (commit `154e82943`):

| What | Path in the Azure DevOps repo |
|---|---|
| Operator Worker, schema, scripts | `resources/metis/operator/` |
| Cloudflare provider Worker | `resources/metis/cloudflare-proxy/` |
| Original operator runbook | `resources/metis/docs/operator/RUNBOOKS.md` |
| Installer pipelines | `resources/metis/pipelines/mac-installer.yml`, `windows-installer.yml` |

The last GitHub copy is in git history at `30d2bf11a^` (for example `git show 30d2bf11a^:operator/README.md`).

"The app folder" below means the folder that holds `operator/`: `resources/metis/` in the Azure DevOps repo. Run every
`node operator/...` and `npm` command from there. Run every `npx wrangler@4` command from `operator/` inside it.

## 1. Prerequisites

- A Cloudflare account with Workers, D1 and Zero Trust (Access) enabled.
- Node 22 (the app folder pins `22.22.3`) and `openssl`.
- A clone of the Azure DevOps repo with a remote named `origin`. The production deploy checks against `origin/main`.
- The people who will use the dashboard: one or more admins, and at least one owner (an owner is also an admin).

```bash
cd <app-folder>
npm ci
cd operator && npx wrangler@4 login
```

Done when `npx wrangler@4 whoami` (run in `operator/`) prints your Cloudflare account.

## 2. Create the two D1 databases and edit the Worker config

There are two environments. Production is the Worker `metis-operator` with database `metis-operator`. Staging is the Worker
`metis-operator-staging` with database `metis-operator-staging`. Staging always goes first.

```bash
cd <app-folder>/operator
npx wrangler@4 d1 create metis-operator
npx wrangler@4 d1 create metis-operator-staging
```

Each command prints a `database_id`. Edit `operator/wrangler.jsonc`:

| Setting | Where | Set it to |
|---|---|---|
| `database_id` for `metis-operator` | top-level `d1_databases` | the id printed for production. The file ships with an id from another account, so replace it. |
| `database_id` for `metis-operator-staging` | `env.staging.d1_databases` | the id printed for staging. It ships as `REPLACE_AFTER_D1_CREATE`. |
| `TEAM_DOMAIN` | top-level `vars` and `env.staging.vars` | `https://<team>.cloudflareaccess.com`, your Zero Trust team domain. Change both places. |

Leave these as they are: the bindings `DB`, `SPEECH_SESSION_DO` and `ENROLL_IP_LIMITER`, the cron `17 3 * * *` (the daily
retention job), and the `assets` block. `ENROLL_IP_LIMITER` is a per-IP brake on enrolment (20 requests a minute); it is
optional and keeps no IP in D1.

Commit this edit. The deploy script refuses a dirty tree, and a production deploy needs the commit to be on `origin/main`
(step 9), so merge it to `main` before you deploy production.

Done when `git status` is clean and `grep -c REPLACE_AFTER_D1_CREATE operator/wrangler.jsonc` prints `0`.

## 3. Generate the secrets

Generate on your own machine. Never paste a value into chat, a ticket, a pipeline log or a shell argument.

```bash
openssl rand -base64 32                       # OPERATOR_INGEST_SECRET
openssl rand -base64 32                       # OPERATOR_PROMPT_KEY (must decode to 32 bytes)
openssl rand -base64 32                       # OPERATOR_VAULT_KEY (must decode to 32 bytes)
openssl genpkey -algorithm ed25519 -out skill.pem   # OPERATOR_SKILL_PRIVATE_KEY (keep this file private, never commit it)
```

Use a different value for staging and for production.

Done when you hold four values or files per environment and none is in a file tracked by git.

## 4. Set the secrets in Cloudflare

Run each command for production (no flag) and again for staging (`--env staging`). Wrangler asks for the value at a hidden
prompt. For `OPERATOR_SKILL_PRIVATE_KEY`, paste the contents of `skill.pem`.

```bash
cd <app-folder>/operator
npx wrangler@4 secret put <NAME>
npx wrangler@4 secret put <NAME> --env staging
```

Wrangler may ask whether to create the Worker first. Answer yes. (The source does not describe this prompt; it is Wrangler's
own behaviour.)

| Secret | Needed | What it is |
|---|---|---|
| `OPERATOR_INGEST_SECRET` | yes | Shared signing secret for device requests. It is a legacy credential: a seat now enrols for its own licence, so you do not type this into installs. The Worker still needs it. |
| `OPERATOR_PROMPT_KEY` | yes | 32-byte base64 key. No longer encrypts Ask text (none is stored). It is the fallback source for the admin session cookie. |
| `OPERATOR_VAULT_KEY` | yes | 32-byte base64 key. Encrypts provider keys and the Cloudflare account token stored in D1. |
| `OPERATOR_SKILL_PRIVATE_KEY` | yes | Ed25519 PEM. Signs skill packs pushed to seats. |
| `ADMIN_EMAILS` | yes | Comma-separated admin sign-in emails, for example `<admin-email-1>,<admin-email-2>`. Empty or missing denies every admin request. |
| `OWNER_EMAILS` | yes for enrolment tokens | Comma-separated owners, a subset of `ADMIN_EMAILS`. Only owners can create or revoke enrolment tokens. Unset means nobody can. |
| `POLICY_AUD` | after step 7 | The audience tag of the Cloudflare Access application. |
| `ENROLL_SSO_TENANT_ID` | for SSO enrolment | Your Microsoft Entra tenant GUID. |
| `ENROLL_SSO_CLIENT_IDS` | for SSO enrolment | Comma-separated Entra app (client) GUIDs the installers use. |
| `ENROLL_SSO_ALLOWED_DOMAINS` | for SSO enrolment | Comma-separated email domains allowed to enrol. |
| `OPERATOR_SESSION_SECRET` | optional | Signs the admin session cookie independently of `OPERATOR_PROMPT_KEY`. |
| `CF_OAUTH_CLIENT_ID`, `CF_OAUTH_CLIENT_SECRET` | optional | Only for the Keys page "connect Cloudflare" flow. |
| `OAUTH_<KIND>_CLIENT_ID`, `OAUTH_<KIND>_CLIENT_SECRET` | optional | Only for CRM or Microsoft connectors that use OAuth. Set per kind (see `operator/README.md`). |

All three `ENROLL_SSO_*` secrets must be set, or SSO enrolment answers `enroll-unconfigured`. The enrolment-token path
(step 10) does not depend on them.

Rotation warnings. Read before you rotate anything:

- `OPERATOR_INGEST_SECRET`: every seat or device that signs with the old value stops verifying until it is updated.
- `OPERATOR_VAULT_KEY`: stored provider keys and the Cloudflare token become unreadable. Add them again. There is no
  re-encryption path.
- `OPERATOR_PROMPT_KEY`: if `OPERATOR_SESSION_SECRET` is unset, every signed-in admin is signed out. The older runbook says
  old Ask text becomes unreadable; the README says no Ask text is stored, so the session effect is what matters.
- `OPERATOR_SKILL_PRIVATE_KEY`: a new key means seats reject new pushes until a build ships the matching public key (step 11,
  note on skill packs).
- `POLICY_AUD`: a wrong value rejects every Access sign-in. Sessions already open last up to 12 hours.

Done when `npx wrangler@4 secret list` and `npx wrangler@4 secret list --env staging` show the required names.

## 5. Migrate staging

Run the dry run first. It prints the statements and changes nothing.

```bash
cd <app-folder>
node operator/scripts/migrate.mjs --dry-run --env staging
node operator/scripts/migrate.mjs --remote --env staging
```

The runner is safe to repeat. It refuses to run against a database whose id is still the placeholder. The deploy in the
next step runs the migration again before it ships code.

Done when the last line says `Métis Operator migration: complete.`

## 6. Deploy staging

```bash
node operator/scripts/deploy.mjs --dry-run --env staging      # read the plan
node operator/scripts/deploy.mjs --env staging
```

The deploy refuses a dirty tree, then type-checks, runs the operator tests, builds the console bundles, migrates, deploys,
and runs the smoke checks against the new URL. Any failing step stops the rest. It prints a receipt with the Worker URL.
That URL is `<staging-url>`.

Done when the receipt shows `smoke: all checks passed`.

## 7. Cloudflare Access for the console

Do this for staging, then again for production with the production host.

1. In Zero Trust, create a self-hosted application on the Worker's host.
2. Add an Allow policy for exactly the admin emails (the same list as `ADMIN_EMAILS`). Use the one-time PIN identity
   provider.
3. Add a Bypass policy for each of these paths. The seats and the smoke checks do not use Access, so Access must not wrap
   them:

   | Path |
   |---|
   | `/health` |
   | `/v1/ingest` |
   | `/v1/heartbeat` |
   | `/v1/use` |
   | `/v1/ask` |
   | `/v1/skills/manifest` |
   | `/v1/integrations` |
   | `/v1/model-policy` |
   | `/v1/enroll` |
   | `/v1/speech/sessions` and `/v1/speech/sessions/*` |
   | `/assets/*` |

   Do not add Access over `/v1/admin/*`. The Worker already answers it with a JSON 401.
4. Never click "Protect this Worker". It wraps every path and locks out every seat.
5. Copy the application's audience tag and store it:

```bash
cd <app-folder>/operator
npx wrangler@4 secret put POLICY_AUD            # production
npx wrangler@4 secret put POLICY_AUD --env staging
```

The Bypass list above is the `ACCESS_BYPASS_PATHS` list in `operator/src/access.ts`. It is longer than the lists in the
README and the original runbook, which are out of date. If the file differs from this page, the file wins.

Done when `curl -s -o /dev/null -w '%{http_code}\n' -X POST <staging-url>/v1/heartbeat` prints `401` (not a redirect to a login
page) and opening `<staging-url>/` in a browser sends you to the Access sign-in.

## 8. Smoke test

Read-only and safe at any time.

```bash
node operator/scripts/smoke.mjs --url <staging-url> --team-domain https://<team>.cloudflareaccess.com
```

Pass `--team-domain` explicitly. The script has a built-in default team domain that is not yours, and the Access redirect
check compares against it. The script runs eight checks: health, the console JS asset, the world map asset, the Access
redirect, the admin API refusing anonymous calls, `GET /v1/ingest` never answering 200, and the heartbeat and integrations
routes refusing unsigned calls.

Also read the health endpoint:

```bash
curl -s <staging-url>/health
```

Done when the smoke exits 0 and `/health` shows `"configured":true` (both `OPERATOR_INGEST_SECRET` and
`OPERATOR_PROMPT_KEY` are bound).

## 9. Deploy production

Repeat steps 4 to 8 for production (secrets without `--env`, Access application on the production host). Then deploy.

```bash
node operator/scripts/deploy.mjs --dry-run --env production
node operator/scripts/deploy.mjs --env production --owner-confirm
```

A production deploy is refused unless all of these hold: you pass `--owner-confirm`, the tree is clean (and
`--allow-dirty` is not used), the shell is not CI or an agent (the script checks `CI`, `GITHUB_ACTIONS` and a few agent
variables), and `HEAD` is reachable from a freshly fetched `origin/main`. A pipeline therefore cannot run it. Run it by
hand from a terminal.

Then smoke production (step 8 with `<operator-url>`).

Done when the receipt shows `smoke: all checks passed` and `<operator-url>/health` shows `"configured":true`.

## 10. Create the enrolment token

An enrolment token lets an installer enrol itself with no user action. It is not a login. It can only enrol, always at the
`reporting` tier, and each licence it mints lasts at most 30 days. It is safe to ship inside an installer because of that
narrow scope, and you can revoke it.

An owner creates it in the console (Settings, Enrolment) or with `POST /v1/admin/enroll-tokens`:

| Field | Meaning |
|---|---|
| `label` | A name for you, for example the pipeline. |
| `channel` | `release`, `qa` or `staging`. The Worker accepts only its own channel: production takes `release`, staging takes `staging` (or `qa` when `OPERATOR_ENV` is `qa`). Make the production token on the production Worker. |
| `expiresInDays` | Optional, 1 to 365, default 180. |
| `maxDevices` | Optional, 1 to 100000, default 5000. |
| `dailyCap` | Optional, 1 to 100000, default 500. |

The reply holds the token once, in the form `METIS-ENR-1.<kid>.<secret>`. Copy it straight into the secret store in step 11.
It cannot be shown again. To revoke: `POST /v1/admin/enroll-tokens/<kid>/revoke` or the console.

Without a token, a seat enrols through Microsoft sign-in (SSO). That needs the three `ENROLL_SSO_*` secrets from step 4.
A token seat appears as "Unverified" in the console until its user signs in; the SSO licence then replaces the token one.

Done when the console lists the token (label, channel, `0 / <maxDevices>` enrolled) and you have stored the full value in a
secret store.

## 11. Connect the installers

Until this step is done, installers do not report to the dashboard. Installers built from the Azure DevOps repo cannot
report yet, because that source predates the build-time URL embed. Check each place below before you assume it is set.

Two facts shape the wiring:

- The URL is baked in at build time (`electron.vite.config.ts` reads `METIS_OPERATOR_URL`, or `METIS_OPERATOR_ENROLL_URL`).
  Only `https://` is accepted. Nothing is hardcoded in source.
- The embedded token is used only when its URL equals the URL the app resolves. Set the same URL for both.

### 11a. Azure DevOps pipelines `metis-mac-installer` and `metis-windows-installer`

1. Sync the app source. The pipeline YAML is read from `resources/metis/pipelines/<name>.yml` in the Azure DevOps repo.
   That copy is older than the GitHub `main` copy. It has no "SSO and ExCom Operator build-time config" step and does not pass
   the token to the build. The app source in that repo also lacks the build-time URL embed (`embeddedOperatorUrl` in
   `src/shared/operator.ts` and the `__METIS_EMBEDDED_OPERATOR_URL__` define in `electron.vite.config.ts`). So syncing the
   two YAML files alone is not enough: bring the whole app tree up to a GitHub `main` commit that has them, then queue a
   build. The enrolment code (`src/main/operator-enrollment.ts`) and the embed scripts are already in the Azure DevOps copy.
2. In each pipeline, open Edit, Variables, and add:

   | Variable | Type | Value |
   |---|---|---|
   | `METIS_OPERATOR_URL` | plain | `<operator-url>` (https, no trailing path) |
   | `METIS_OPERATOR_ENROLL_TOKEN` | secret | the token from step 10 |
   | `METIS_OPERATOR_ENROLL_REQUIRED` | plain, optional | `1` to fail the build when the token is missing or malformed |

   Instead of the plain variable, you can pass the `operatorUrl` parameter when you queue a run. A parameter wins over the
   variable. If `METIS_OPERATOR_URL` is empty the step falls back to `METIS_OPERATOR_ENROLL_URL`. An undefined secret reaches
   the step as the literal text `$(METIS_OPERATOR_ENROLL_TOKEN)`; the pipelines treat that as "not set".
3. The pipeline files carry a header comment saying no Operator enrolment token is embedded. The code below the comment does
   pass the token to the build, so the comment is out of date.
4. Queue a build on each pipeline.

Done when the build log of each pipeline contains `Operator / ExCom reporting URL set: <operator-url>` and the later step
"Embed the Operator enrolment blob" reports it wrote the encrypted blob. The packaging check in step 12 passes.

Note on the enrol token and `METIS_OPERATOR_ENROLL_REQUIRED`: the setting is read from the build environment. The pipeline
files do not set it themselves, so the pipeline variable is what turns it on. That ADO exposes plain pipeline variables to the
script steps as environment variables is standard Azure DevOps behaviour and is not shown in this repo.

### 11b. GitHub Release workflow (tag `v*`)

The workflow `.github/workflows/release.yml` runs on a tag push `v*` and uses the GitHub environment `release`. In the
repository settings, environment `release`, add:

| Name | Type | Value |
|---|---|---|
| `METIS_OPERATOR_ENROLL_TOKEN` | secret | the production token from step 10 |
| `METIS_OPERATOR_ENROLL_URL` | variable | `<operator-url>` |
| `METIS_OPERATOR_ENROLL_REQUIRED` | variable | `1` (fail closed: a release without a valid token is refused) |

If you leave `METIS_OPERATOR_ENROLL_REQUIRED` unset, a missing token only prints a warning and that build enrols through SSO
only.

Done when the next tagged release's logs show the `check:release-secrets` step without the "not set" warning and the packaging
check says `OK - encrypted enrolment blob bound to <operator-url>`.

### 11c. Seats that are already installed

An installed copy needs the URL, and then enrols by SSO or by an embedded token once it has one:

- By hand: Settings, Privacy, Organisation reporting, then "Advanced: use a licence from IT", field "Operator URL". Enter
  `<operator-url>` and leave the field. Changing the URL disconnects any licence on that seat, so enter it before enrolment.
- By policy: set the key `operatorUrl` in the machine-wide `managed-config.json`. The field then shows as locked. The file
  goes to `/Library/Application Support/Métis/managed-config.json` on macOS and `%ProgramData%\Métis\managed-config.json` on
  Windows. How your Intune setup should deliver that file: unknown. The source names only the paths. Any method that places the
  file there, owned by an administrator, works.
- By environment: the app also reads `METIS_OPERATOR_URL` at start if Settings has no address. This is intended for
  managed setups; the source does not show a recommended way to set it fleet-wide.

An installed copy with no token (it was built before step 11a) can still enrol by SSO once the three `ENROLL_SSO_*` secrets are
set and the user is signed in.

IT can switch reporting off for a machine with `"operatorReporting": false` in the machine-wide file. The per-user file is
ignored for that key.

Done when Settings, Privacy, Organisation reporting shows "Connected" on a test seat.

## 12. Verify end to end

1. The build log shows `Operator / ExCom reporting URL set: <operator-url>` (step 11a).
2. Run the packaging check on the folder electron-builder wrote:

   ```bash
   npm run check:embedded-operator-enroll -- <output-directory>
   ```

   The lean pipelines already run it. It finds the packaged resources (`win-unpacked/resources`, `resources`, or an `.app`).
   It then checks:
   - the blob `operator-embed/enroll.json` was staged for this build and is in the package, and the reverse (a stale blob
     with no staging fails);
   - the blob decrypts, and holds a `METIS-ENR-1.<kid>.<secret>` token and an https URL;
   - the plaintext token appears nowhere in the packaged resources.

   With no blob it passes with a warning ("this build enrols through SSO only"), unless `METIS_OPERATOR_ENROLL_REQUIRED=1`,
   which makes it fail. It never prints the token. Exit code 0 means pass, 1 means fail, 2 means no directory was given.
3. `node operator/scripts/smoke.mjs --url <operator-url> --team-domain https://<team>.cloudflareaccess.com` exits 0.
4. Install a fresh build on a test machine, sign in, and keep the app open for a few minutes. The seat sends a heartbeat about
   every 60 seconds. Open the console: the seat appears in Sessions and the Settings, Enrolment count goes up by one. On the
   seat, Settings shows "Connected".

Done when the test seat shows in the console and the smoke passes.

## 13. Rollback, backup and recovery

- Roll back code: `cd operator && npx wrangler@4 rollback` (production) or `npx wrangler@4 rollback --env staging`. A
  rollback does not undo a D1 migration. If the bad deploy also ran a migration, you need a data restore.
- Prefer D1 Time Travel for a bad write or migration (30 days of point-in-time history, no export needed):

  ```bash
  cd operator
  npx wrangler@4 d1 time-travel info metis-operator
  npx wrangler@4 d1 time-travel restore metis-operator --timestamp=<ISO-8601>
  ```

- Export a copy: `node operator/scripts/backup.mjs` (production) or `--env staging`. It writes a `.sql` file under
  `operator/backups/`, which is gitignored. That file is a full data dump. Keep it out of git and tickets.
  `node operator/scripts/backup.mjs --dry-run` prints the command and does nothing.
- Restore from an export: `node operator/scripts/backup.mjs --restore <file.sql>` only prints the plan. It runs nothing
  unless you add `--yes`. The safe route is a fresh database, then repoint `database_id` and redeploy.
- Pause all enrolment at once, with no deploy: an owner sets `paused: true` with `POST /v1/admin/settings/enroll`.
- Read live logs: `cd operator && npx wrangler@4 tail --format=pretty`. Quote the `cf-ray` value of a failing request.

Original detail for each of these is in `resources/metis/docs/operator/RUNBOOKS.md` (Azure DevOps repo).

## 14. Things in the source that disagree

The Operator source was written over time. Where two files differ, this runbook follows the code, not the prose.

- The Access Bypass list in the README and the original runbook omits `/v1/model-policy` and `/v1/speech/sessions` (with
  `/*`). The code (`operator/src/access.ts`) has them.
- The original runbook says rotating `OPERATOR_PROMPT_KEY` makes stored Ask text unreadable. The README says no Ask text is
  stored. This page follows the README.
- The production database id and `TEAM_DOMAIN` in `operator/wrangler.jsonc`, and the default team domain in
  `operator/scripts/smoke.mjs`, belong to a previous setup. Replace them (steps 2 and 8).
- Skill packs: the app verifies pushed packs with the public key in `resources/operator/pubkey.json` inside the installed
  app, and falls back to a development key. If you want to use "push" in the console, place the public half of your
  `OPERATOR_SKILL_PRIVATE_KEY` in that file before you build (`{"publicKey": "<ed25519 public x>"}`). Whether the installer
  packaging copies that file into the app is not shown in the files this runbook was checked against. The dashboard and
  enrolment work without it.

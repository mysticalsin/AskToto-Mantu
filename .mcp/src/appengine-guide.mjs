import { readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import nodePath from "node:path";

// Versioned so agents and callers can detect changes to the guidance.
export const APPENGINE_GUIDE_VERSION = "2026-11-16.mysql-flexible-server";

// The authoring guide is returned on demand by the vibeapps_app_authoring_guide tool.
// It encodes the concrete rules learned from real VibeApps App deployments so an
// agent can inspect app code, suggest changes, and implement them so the app
// runs flawlessly behind VibeApps App and its resources are provisioned correctly.
export function appengineAuthoringGuide() {
  return readFileSync(new URL("./appengine-authoring-guide.md", import.meta.url), "utf8");
}

const SKIP_DIRS = new Set([".mcp", "node_modules", ".git", "dist", "build", ".next", "coverage", ".turbo", "out"]);
const TEXT_EXT = new Set([
  ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".json", ".bicep", ".yml", ".yaml",
  ".conf", ".env", ".sh", ".html", ".css", ".md", ".dockerfile",
]);
const MAX_FILE_BYTES = 512 * 1024;

async function collectFiles(rootDir) {
  const entries = await readdir(rootDir, { recursive: true, withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const parent = entry.parentPath || entry.path || rootDir;
    const abs = nodePath.join(parent, entry.name);
    const rel = nodePath.relative(rootDir, abs).split(nodePath.sep).join("/");
    if (rel.split("/").some((part) => SKIP_DIRS.has(part))) continue;
    const base = entry.name.toLowerCase();
    const ext = nodePath.extname(base);
    const isDockerfile = base === "dockerfile" || base.startsWith("dockerfile");
    if (!TEXT_EXT.has(ext) && !isDockerfile) continue;
    files.push({ rel, abs, base, ext, isDockerfile });
  }
  return files;
}

async function readText(file) {
  try {
    const buf = await readFile(file.abs);
    if (buf.length > MAX_FILE_BYTES) return buf.subarray(0, MAX_FILE_BYTES).toString("utf8");
    return buf.toString("utf8");
  } catch {
    return "";
  }
}

function finding(id, severity, path, message, suggestion, rule) {
  return { id, severity, path, message, suggestion, rule };
}

// Static analysis of an extracted app directory against the VibeApps App rules.
export async function runAppenginePreflight({ rootDir, slug = "" }) {
  const files = await collectFiles(rootDir);
  const findings = [];
  const cache = new Map();
  const textOf = async (file) => {
    if (!cache.has(file.rel)) cache.set(file.rel, await readText(file));
    return cache.get(file.rel);
  };

  const byBase = (name) => files.filter((f) => f.base === name);
  const viteConfigs = files.filter((f) => /^vite\.config\.(js|ts|mjs|cjs)$/.test(f.base));
  const dockerfiles = files.filter((f) => f.isDockerfile);
  const bicepFiles = files.filter((f) => f.ext === ".bicep");
  const nginxConfigs = files.filter((f) => f.base === "nginx.conf");
  const packageJsons = byBase("package.json");
  const runHint = slug ? `/run/${slug}/` : "/run/<slug>/";

  // 1. Vite base path.
  for (const f of viteConfigs) {
    const text = await textOf(f);
    if (!/\bbase\s*:/.test(text)) {
      findings.push(finding("vite-base-missing", "error", f.rel,
        "vite.config has no 'base' set; assets will 404 under the VibeApps App /run/<slug>/ prefix.",
        `Set base: '${runHint}' (or derive it from an env var) in defineConfig.`, "1"));
    } else if (/\bbase\s*:\s*['"]\/['"]/.test(text)) {
      findings.push(finding("vite-base-root", "error", f.rel,
        "vite.config base is '/', which breaks assets behind the /run/<slug>/ prefix.",
        `Set base: '${runHint}'.`, "1"));
    }
  }

  // 2. React Router basename.
  for (const f of files) {
    if (!(f.ext === ".jsx" || f.ext === ".tsx" || f.ext === ".js" || f.ext === ".ts")) continue;
    const text = await textOf(f);
    if (/BrowserRouter|createBrowserRouter/.test(text) && !/basename/.test(text)) {
      findings.push(finding("router-basename-missing", "warning", f.rel,
        "React Router is used without a basename; deep links will break under the /run/<slug>/ prefix.",
        "Set the router basename to import.meta.env.BASE_URL (or the /run/<slug>/ prefix).", "1"));
    }
  }

  // 3. Hardcoded API base / localhost in frontend + Dockerfile.
  for (const f of dockerfiles) {
    const text = await textOf(f);
    if (/VITE_API_BASE_URL\s*=/.test(text)) {
      findings.push(finding("frontend-hardcoded-api", "warning", f.rel,
        "VITE_API_BASE_URL is baked into the image; the API base should resolve relative to BASE_URL at runtime.",
        "Remove the hardcoded VITE_API_BASE_URL from the Dockerfile; derive the API base from import.meta.env.BASE_URL.", "1"));
    }
  }

  // 4. SQLite usage. Code usage is an error; a leftover package.json dependency is a warning.
  const sqliteRe = /better-sqlite3|(["'])sqlite3?\1|:sqlite:|\.sqlite\b|type:\s*['"]sqlite['"]/;
  let sqliteInCode = false;
  let sqliteInDeps = null;
  for (const f of files) {
    const isCode = ["js","ts","mjs","cjs","tsx","jsx"].includes(f.ext.slice(1));
    if (!isCode && f.base !== "package.json") continue;
    const text = await textOf(f);
    if (!sqliteRe.test(text)) continue;
    if (f.base === "package.json") { sqliteInDeps = sqliteInDeps || f.rel; }
    else { sqliteInCode = true; }
  }
  if (sqliteInCode) {
    findings.push(finding("sqlite-unsupported", "error", sqliteInDeps || "",
      "SQLite is used in code; it fails on Azure Files (SMB) with 'database is locked'.",
      "Use a managed postgres or mysql resource in the deployment manifest instead of SQLite.", "2"));
  } else if (sqliteInDeps) {
    findings.push(finding("sqlite-dependency-leftover", "warning", sqliteInDeps,
      "A SQLite dependency (e.g. better-sqlite3) is declared but not used in code; it can cause native build issues and hints at unsupported storage.",
      "Remove the unused SQLite dependency; use a managed postgres or mysql resource for persistence.", "2"));
  }

  // 5. Postgres data on Azure Files (SMB): only flag when a pg/postgres-named volume is itself AzureFile.
  const pgAzureFileRe = /\{[^{}]*name\s*:\s*['"][^'"]*(?:pgdata|postgres)[^'"]*['"][^{}]*storageType\s*:\s*['"]AzureFile['"][^{}]*\}|\{[^{}]*storageType\s*:\s*['"]AzureFile['"][^{}]*name\s*:\s*['"][^'"]*(?:pgdata|postgres)[^'"]*['"][^{}]*\}/i;
  for (const f of bicepFiles) {
    const text = await textOf(f);
    if (pgAzureFileRe.test(text)) {
      findings.push(finding("postgres-on-azurefiles", "error", f.rel,
        "A Postgres data volume is defined with storageType AzureFile (SMB); SMB lacks the 0700 perms and POSIX locking Postgres needs.",
        "Use a managed Postgres resource, an EmptyDir volume (ephemeral, dev only), or Azure Files NFS (requires a VNet-injected environment).", "2"));
    }
  }

  // 6. ACR pull auth in bicep.
  for (const f of bicepFiles) {
    const text = await textOf(f);
    const usesAcr = /\.azurecr\.io|loginServer|registries?\b/i.test(text) || /acr/i.test(text);
    const hasRegistriesBlock = /registries\s*:/.test(text);
    const hasSecrets = /secrets\s*:/.test(text);
    if (usesAcr && (!hasRegistriesBlock || !hasSecrets)) {
      findings.push(finding("acr-registry-auth-missing", "error", f.rel,
        "Container app pulls from ACR but is missing a registries: and/or secrets: block; image pull will fail UNAUTHORIZED.",
        "Add a registries: entry (with server + a secret ref) and the matching secrets: entry, or use managed-identity pull.", "3"));
    }
  }

  // 7. Unguarded dot access on containerImages-like objects in bicep.
  for (const f of bicepFiles) {
    const text = await textOf(f);
    if (/containerImages\.[a-zA-Z]/.test(text) && !/contains\(\s*containerImages/.test(text)) {
      findings.push(finding("bicep-unguarded-property", "warning", f.rel,
        "Dot access on containerImages without a contains() guard can throw InvalidTemplate when the property is absent.",
        "Guard with contains(containerImages,'name') ? containerImages.name : '' before dot access.", "3"));
    }
  }

  // 8. UPLOAD_DIR / writable path under /app.
  for (const f of files) {
    if (!["js","ts","mjs","cjs","tsx","jsx"].includes(f.ext.slice(1)) && f.ext !== ".env" && !f.isDockerfile) continue;
    const text = await textOf(f);
    if (/UPLOAD_DIR\s*[=:]\s*['"]?\/app\b/.test(text) || /UPLOAD_DIR\s*[=:]\s*['"]?\.?\/uploads/.test(text)) {
      findings.push(finding("upload-dir-not-writable", "warning", f.rel,
        "UPLOAD_DIR points at the app directory; /app is read-only at runtime.",
        "Point UPLOAD_DIR at a mounted volume or an ephemeral path such as /tmp.", "3"));
    }
  }

  // 9. nginx SPA fallback + /api/ proxy.
  for (const f of nginxConfigs) {
    const text = await textOf(f);
    if (!/try_files[^;]*\/index\.html/.test(text)) {
      findings.push(finding("nginx-spa-fallback-missing", "warning", f.rel,
        "nginx.conf has no SPA fallback; client-side routes will 404.",
        "Add: try_files $uri $uri/ /index.html;", "4"));
    }
    if (!/location\s+\/api\/?\s*\{[^}]*proxy_pass/.test(text)) {
      findings.push(finding("nginx-api-proxy-missing", "info", f.rel,
        "nginx.conf has no /api/ proxy_pass to the API sidecar.",
        "Add a location /api/ block proxying to the API port (e.g. http://127.0.0.1:3000/api/).", "4"));
    }
  }

  // 10. Hardcoded CORS localhost origins.
  for (const f of files) {
    if (!["js","ts","mjs","cjs"].includes(f.ext.slice(1))) continue;
    const text = await textOf(f);
    if (/origin\s*:\s*\[?\s*['"]https?:\/\/localhost/i.test(text)) {
      findings.push(finding("cors-hardcoded-localhost", "warning", f.rel,
        "CORS origin is hardcoded to localhost; the deployed origin behind VibeApps App will be blocked.",
        "Read allowed origins from an env var (e.g. CORS_ORIGIN).", "5"));
    }
  }

  // 11. Multiple instances (rule 3a). General rule for every app and environment: patterns that
  // break with several instances are errors and block deployment. Missing SIGTERM is a warning.
  const serverRe = /\.listen\s*\(|createServer\s*\(|from\s+['"](?:express|fastify|koa|hono|@nestjs\/[a-z-]+)['"]|require\(\s*['"](?:express|fastify|koa)['"]\s*\)/;
  let serverFile = null;
  let sigtermHandled = false;
  for (const f of files) {
    if (!["js","ts","mjs","cjs"].includes(f.ext.slice(1))) continue;
    const text = await textOf(f);
    if (/SIGTERM/.test(text)) sigtermHandled = true;
    const isServer = serverRe.test(text);
    if (isServer && !serverFile) serverFile = f.rel;
    const usesNodeFs = /from\s+['"](?:node:)?fs(?:\/promises)?['"]|require\(\s*['"](?:node:)?fs(?:\/promises)?['"]\s*\)/.test(text);
    if (/new\s+MemoryStore\b|['"]memorystore['"]/.test(text)
      || (/['"]express-session['"]/.test(text) && /session\s*\(\s*\{/.test(text) && !/\bstore\s*:/.test(text))) {
      findings.push(finding("memory-session-store", "error", f.rel,
        "Sessions are kept in server memory; with several instances a user's next request can land on an instance that does not know the session.",
        "Use signed cookies or a database-backed session store (e.g. connect-pg-simple with the provided DATABASE_URL).", "3a"));
    }
    if ((isServer || /['"]node-cron['"]|['"]cron['"]|['"]node-schedule['"]/.test(text))
      && /\bsetInterval\s*\(|cron\.schedule\s*\(|new\s+CronJob\s*\(|scheduleJob\s*\(/.test(text)) {
      findings.push(finding("in-process-scheduler", "error", f.rel,
        "A timer or cron job runs inside the web process; every instance runs it, so it executes several times at once.",
        "Make the job safe to run concurrently (database lock or unique job key) or move it to a separate worker/Container Apps Job.", "3a"));
    }
    if (usesNodeFs && /\b(?:writeFile|appendFile|createWriteStream|mkdir)(?:Sync)?\s*\(/.test(text)
      && !/\/tmp\b|tmpdir\s*\(|APP_PERSISTENT_MOUNT/.test(text)) {
      findings.push(finding("local-disk-write", "error", f.rel,
        "Writes to the local filesystem; local disk is per-instance and lost on restart.",
        "Store data in the database and files in Blob Storage. Use /tmp only for scratch data.", "3a"));
    }
    if (/multer\s*\(\s*\{[^}]*\bdest\s*:|diskStorage\s*\(/.test(text)) {
      findings.push(finding("uploads-on-local-disk", "error", f.rel,
        "Uploads are saved to local disk; other instances cannot see them and they are lost on restart.",
        "Upload to Blob Storage (storageaccount resource) instead.", "3a"));
    }
  }
  if (serverFile && !sigtermHandled) {
    findings.push(finding("sigterm-not-handled", "warning", serverFile,
      "No SIGTERM handler found; instances are stopped during scale-in and deployments.",
      "On SIGTERM stop accepting new work and finish open requests within 30 seconds (e.g. server.close()).", "3a"));
  }

  const severityRank = { error: 0, warning: 1, info: 2 };
  findings.sort((a, b) => (severityRank[a.severity] - severityRank[b.severity]) || a.rel?.localeCompare?.(b.rel));

  const counts = findings.reduce((acc, f) => {
    acc[f.severity] = (acc[f.severity] || 0) + 1;
    return acc;
  }, {});

  return {
    version: APPENGINE_GUIDE_VERSION,
    slug: slug || undefined,
    filesScanned: files.length,
    summary: {
      errors: counts.error || 0,
      warnings: counts.warning || 0,
      info: counts.info || 0,
      ready: (counts.error || 0) === 0,
    },
    findings,
    note: "Rule numbers reference sections in the vibeapps_app_authoring_guide tool. Fix all 'error' findings before publishing. Deployment enforces preflight again; a passed result is not proof of application correctness.",
  };
}

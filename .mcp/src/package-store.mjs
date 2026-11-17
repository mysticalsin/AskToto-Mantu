import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const DEFAULT_PACKAGE_UPLOAD_DIR = path.join(tmpdir(), "ado-mcp-packages");
const DEFAULT_PACKAGE_TTL_MINUTES = 10;
const DEFAULT_PACKAGE_USED_GRACE_MINUTES = 10;
const DEFAULT_PACKAGE_MAX_SIZE_MB = 50;

function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(String(value || ""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function packageStoreConfigFromEnv(env = process.env) {
  return {
    mode: String(env.PACKAGE_STORAGE_MODE || "local").toLowerCase(),
    uploadDir: env.PACKAGE_UPLOAD_DIR || DEFAULT_PACKAGE_UPLOAD_DIR,
    ttlMinutes: parsePositiveInt(env.PACKAGE_TTL_MINUTES, DEFAULT_PACKAGE_TTL_MINUTES),
    maxSizeBytes: parsePositiveInt(env.PACKAGE_MAX_SIZE_MB, DEFAULT_PACKAGE_MAX_SIZE_MB) * 1024 * 1024,
    usedGraceMinutes: parsePositiveInt(env.PACKAGE_USED_GRACE_MINUTES, DEFAULT_PACKAGE_USED_GRACE_MINUTES),
  };
}

function assertLocalMode(config) {
  if (config.mode !== "local") {
    throw new Error(`unsupported_package_storage_mode:${config.mode}`);
  }
}

function assertOwner(owner) {
  const objectId = String(owner?.objectId || owner?.oid || "").trim();
  const email = String(owner?.email || owner?.upn || owner?.userPrincipalName || "").trim();
  if (!objectId && !email) throw new Error("package_owner_required");
  return {
    objectId,
    email,
    displayName: String(owner?.displayName || owner?.name || "").trim(),
  };
}

function assertPackageId(packageId) {
  const value = String(packageId || "").trim();
  if (!/^pkg_[a-f0-9-]{36}$/i.test(value)) throw new Error(`invalid_package_id:${packageId}`);
  return value;
}

function packagePaths(config, packageId) {
  const safeId = assertPackageId(packageId);
  const basePath = path.join(config.uploadDir, safeId);
  return {
    basePath,
    zipPath: path.join(basePath, "package.zip"),
    metadataPath: path.join(basePath, "metadata.json"),
  };
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function tokenHash(token) {
  return sha256(Buffer.from(String(token || ""), "utf8"));
}

function safeTokenEquals(providedToken, expectedHash) {
  const providedHash = Buffer.from(tokenHash(providedToken), "hex");
  const expected = Buffer.from(String(expectedHash || ""), "hex");
  if (providedHash.length !== expected.length) return false;
  return timingSafeEqual(providedHash, expected);
}

function publicMetadata(metadata) {
  const { uploadTokenSha256: _uploadTokenSha256, downloadTokenSha256: _downloadTokenSha256, ...safe } = metadata;
  return safe;
}

export async function ensurePackageStore(config = packageStoreConfigFromEnv()) {
  assertLocalMode(config);
  await mkdir(config.uploadDir, { recursive: true, mode: 0o700 });
  return config;
}

export async function createUploadSession({ fileName, owner }, config = packageStoreConfigFromEnv()) {
  await ensurePackageStore(config);

  const normalizedFileName = String(fileName || "package.zip").trim();
  if (!normalizedFileName.toLowerCase().endsWith(".zip")) throw new Error("package_must_be_zip");

  const safeOwner = assertOwner(owner);
  const packageId = `pkg_${randomUUID()}`;
  const uploadToken = `upt_${randomBytes(32).toString("base64url")}`;
  const paths = packagePaths(config, packageId);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + config.ttlMinutes * 60 * 1000);

  const metadata = {
    packageId,
    fileName: path.basename(normalizedFileName),
    sha256: null,
    sizeBytes: null,
    uploadedByObjectId: safeOwner.objectId,
    uploadedByEmail: safeOwner.email,
    uploadedByDisplayName: safeOwner.displayName,
    createdAt: now.toISOString(),
    expiresAt: expiresAt.toISOString(),
    uploadedAt: null,
    usedAt: null,
    uploadTokenSha256: tokenHash(uploadToken),
  };

  await mkdir(paths.basePath, { recursive: true, mode: 0o700 });
  await writeFile(paths.metadataPath, JSON.stringify(metadata, null, 2), { mode: 0o600 });

  return { ...publicMetadata(metadata), uploadToken, maxSizeBytes: config.maxSizeBytes };
}

export async function completeUploadPackage({ packageId, uploadToken, buffer }, config = packageStoreConfigFromEnv()) {
  await ensurePackageStore(config);

  if (!Buffer.isBuffer(buffer)) throw new Error("package_buffer_required");
  if (buffer.length <= 0) throw new Error("package_empty");
  if (buffer.length > config.maxSizeBytes) throw new Error(`package_too_large:${buffer.length}:${config.maxSizeBytes}`);

  const paths = packagePaths(config, packageId);
  const metadata = JSON.parse(await readFile(paths.metadataPath, "utf8"));
  const expiresAt = new Date(metadata.expiresAt).getTime();
  if (Number.isFinite(expiresAt) && expiresAt < Date.now()) throw new Error(`package_expired:${packageId}`);
  if (metadata.uploadedAt) throw new Error(`package_already_uploaded:${packageId}`);
  if (!safeTokenEquals(uploadToken, metadata.uploadTokenSha256)) throw new Error("invalid_upload_token");

  const updated = {
    ...metadata,
    sha256: sha256(buffer),
    sizeBytes: buffer.length,
    uploadedAt: new Date().toISOString(),
  };

  await writeFile(paths.zipPath, buffer, { mode: 0o600 });
  await writeFile(paths.metadataPath, JSON.stringify(updated, null, 2), { mode: 0o600 });

  return publicMetadata(updated);
}

export async function createDownloadPackage({ fileName, owner, buffer }, config = packageStoreConfigFromEnv()) {
  await ensurePackageStore(config);

  if (!Buffer.isBuffer(buffer)) throw new Error("package_buffer_required");
  if (buffer.length <= 0) throw new Error("package_empty");
  if (buffer.length > config.maxSizeBytes) throw new Error(`package_too_large:${buffer.length}:${config.maxSizeBytes}`);

  const normalizedFileName = String(fileName || "repository.zip").trim();
  if (!normalizedFileName.toLowerCase().endsWith(".zip")) throw new Error("package_must_be_zip");

  const safeOwner = assertOwner(owner);
  const packageId = `pkg_${randomUUID()}`;
  const downloadToken = `dlt_${randomBytes(32).toString("base64url")}`;
  const paths = packagePaths(config, packageId);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + config.ttlMinutes * 60 * 1000);

  const metadata = {
    packageId,
    fileName: path.basename(normalizedFileName),
    sha256: sha256(buffer),
    sizeBytes: buffer.length,
    uploadedByObjectId: safeOwner.objectId,
    uploadedByEmail: safeOwner.email,
    uploadedByDisplayName: safeOwner.displayName,
    createdAt: now.toISOString(),
    expiresAt: expiresAt.toISOString(),
    uploadedAt: now.toISOString(),
    usedAt: null,
    uploadTokenSha256: null,
    downloadTokenSha256: tokenHash(downloadToken),
  };

  await mkdir(paths.basePath, { recursive: true, mode: 0o700 });
  await writeFile(paths.zipPath, buffer, { mode: 0o600 });
  await writeFile(paths.metadataPath, JSON.stringify(metadata, null, 2), { mode: 0o600 });

  return { ...publicMetadata(metadata), downloadToken, maxSizeBytes: config.maxSizeBytes };
}

export async function getDownloadPackage({ packageId, downloadToken }, config = packageStoreConfigFromEnv()) {
  await ensurePackageStore(config);
  const paths = packagePaths(config, packageId);
  const metadata = JSON.parse(await readFile(paths.metadataPath, "utf8"));
  const expiresAt = new Date(metadata.expiresAt).getTime();
  if (Number.isFinite(expiresAt) && expiresAt < Date.now()) throw new Error(`package_expired:${packageId}`);
  if (!metadata.downloadTokenSha256) throw new Error("package_not_downloadable");
  if (!safeTokenEquals(downloadToken, metadata.downloadTokenSha256)) throw new Error("invalid_download_token");
  await stat(paths.zipPath);
  return { metadata: publicMetadata(metadata), zipPath: paths.zipPath };
}

export async function getPackageMetadata(packageId, config = packageStoreConfigFromEnv()) {
  await ensurePackageStore(config);
  const paths = packagePaths(config, packageId);
  const metadata = JSON.parse(await readFile(paths.metadataPath, "utf8"));
  const expiresAt = new Date(metadata.expiresAt).getTime();
  if (Number.isFinite(expiresAt) && expiresAt < Date.now()) {
    throw new Error(`package_expired:${packageId}`);
  }
  return publicMetadata(metadata);
}

export async function assertPackageOwner(packageId, owner, config = packageStoreConfigFromEnv()) {
  await ensurePackageStore(config);
  const paths = packagePaths(config, packageId);
  const metadata = JSON.parse(await readFile(paths.metadataPath, "utf8"));
  const expiresAt = new Date(metadata.expiresAt).getTime();
  if (Number.isFinite(expiresAt) && expiresAt < Date.now()) throw new Error(`package_expired:${packageId}`);

  const safeOwner = assertOwner(owner);
  const objectIdMatches = safeOwner.objectId && metadata.uploadedByObjectId && safeOwner.objectId === metadata.uploadedByObjectId;
  const emailMatches = safeOwner.email && metadata.uploadedByEmail && safeOwner.email.toLowerCase() === metadata.uploadedByEmail.toLowerCase();
  if (!objectIdMatches && !emailMatches) throw new Error(`package_owner_mismatch:${packageId}`);

  return publicMetadata(metadata);
}

export async function getPackageZipPath(packageId, owner, config = packageStoreConfigFromEnv()) {
  const metadata = await assertPackageOwner(packageId, owner, config);
  if (!metadata.uploadedAt) throw new Error(`package_not_uploaded:${packageId}`);
  if (metadata.usedAt) throw new Error(`package_already_used:${packageId}`);
  const paths = packagePaths(config, packageId);
  await stat(paths.zipPath);
  return paths.zipPath;
}

export async function markPackageUsed(packageId, owner, config = packageStoreConfigFromEnv()) {
  await assertPackageOwner(packageId, owner, config);
  const paths = packagePaths(config, packageId);
  const metadata = JSON.parse(await readFile(paths.metadataPath, "utf8"));
  const updated = { ...metadata, usedAt: new Date().toISOString() };
  await writeFile(paths.metadataPath, JSON.stringify(updated, null, 2), { mode: 0o600 });
  return publicMetadata(updated);
}

export async function deletePackage(packageId, owner, config = packageStoreConfigFromEnv()) {
  await assertPackageOwner(packageId, owner, config);
  const paths = packagePaths(config, packageId);
  await rm(paths.basePath, { recursive: true, force: true });
  return { packageId, deleted: true };
}

export async function cleanupExpiredPackages(config = packageStoreConfigFromEnv()) {
  await ensurePackageStore(config);
  const { readdir } = await import("node:fs/promises");
  const entries = await readdir(config.uploadDir, { withFileTypes: true }).catch(() => []);
  const now = Date.now();
  const usedGraceMs = config.usedGraceMinutes * 60 * 1000;
  let deleted = 0;
  const deletedPackages = [];

  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith("pkg_")) continue;
    const paths = packagePaths(config, entry.name);
    try {
      const metadata = JSON.parse(await readFile(paths.metadataPath, "utf8"));
      const expiresAt = new Date(metadata.expiresAt).getTime();
      const usedAt = metadata.usedAt ? new Date(metadata.usedAt).getTime() : null;
      const isExpired = Number.isFinite(expiresAt) && expiresAt < now;
      const isUsedPastGrace = Number.isFinite(usedAt) && usedAt + usedGraceMs < now;
      if (isExpired || isUsedPastGrace) {
        await rm(paths.basePath, { recursive: true, force: true });
        deleted += 1;
        deletedPackages.push({ packageId: entry.name, reason: isExpired ? "expired" : "used" });
      }
    } catch {
      await rm(paths.basePath, { recursive: true, force: true }).catch(() => undefined);
      deleted += 1;
      deletedPackages.push({ packageId: entry.name, reason: "corrupt" });
    }
  }

  return { deleted, deletedPackages };
}

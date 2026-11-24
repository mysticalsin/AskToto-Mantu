import { readFile } from "node:fs/promises";
import path from "node:path";

const DEFAULT_MAX_FILES = 500;
const DEFAULT_MAX_UNCOMPRESSED_MB = 200;

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_DIRECTORY_SIGNATURE = 0x02014b50;
const ZIP64_SENTINEL = 0xffffffff;
const UNIX_FILE_TYPE_MASK = 0o170000;
const UNIX_SYMLINK_TYPE = 0o120000;

function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(String(value || ""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function zipPolicyConfigFromEnv(env = process.env) {
  return {
    maxFiles: parsePositiveInt(env.PACKAGE_MAX_FILES, DEFAULT_MAX_FILES),
    maxUncompressedBytes: parsePositiveInt(env.PACKAGE_MAX_UNCOMPRESSED_MB, DEFAULT_MAX_UNCOMPRESSED_MB) * 1024 * 1024,
  };
}

function findEndOfCentralDirectory(buffer) {
  const minOffset = Math.max(0, buffer.length - 0xffff - 22);
  for (let offset = buffer.length - 22; offset >= minOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) === EOCD_SIGNATURE) return offset;
  }
  throw new Error("invalid_zip_missing_eocd");
}

function isAbsoluteOrDrivePath(name) {
  return (
    name.startsWith("/") ||
    name.startsWith("\\") ||
    /^[a-zA-Z]:[\\/]/.test(name) ||
    name.includes(":\\")
  );
}

function normalizeZipPath(name) {
  const value = String(name || "").replaceAll("\\", "/");
  if (!value || value.includes("\0")) throw new Error("zip_entry_invalid_name");
  if (isAbsoluteOrDrivePath(value)) throw new Error(`zip_entry_absolute_path:${value}`);

  const parts = value.split("/").filter(Boolean);
  if (parts.length === 0) throw new Error("zip_entry_invalid_name");
  for (const part of parts) {
    if (part === "." || part === "..") throw new Error(`zip_entry_path_traversal:${value}`);
  }

  const normalized = parts.join("/");
  const posixNormalized = path.posix.normalize(normalized);
  if (posixNormalized.startsWith("../") || posixNormalized === "..") throw new Error(`zip_entry_path_traversal:${value}`);
  return posixNormalized;
}

function isBlockedPath(normalizedPath) {
  const parts = normalizedPath.toLowerCase().split("/");
  const base = parts.at(-1) || "";

  if (parts.includes(".git")) return true;
  if (parts.includes(".azure") || parts.includes(".aws")) return true;
  if (base === ".env" || base.startsWith(".env.")) return true;
  if (base === ".npmrc" || base === ".pypirc") return true;
  if (["id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"].includes(base)) return true;
  if (["known_hosts", "authorized_keys"].includes(base)) return true;
  if (base.endsWith(".pem") || base.endsWith(".key") || base.endsWith(".pfx") || base.endsWith(".p12")) return true;
  if (base.endsWith(".kubeconfig")) return true;

  return false;
}

function isSymlink(versionMadeBy, externalAttrs) {
  const madeBySystem = versionMadeBy >> 8;
  if (madeBySystem !== 3 && madeBySystem !== 19) return false;
  const unixMode = (externalAttrs >>> 16) & 0xffff;
  return (unixMode & UNIX_FILE_TYPE_MASK) === UNIX_SYMLINK_TYPE;
}

export function scanZipBuffer(buffer, config = zipPolicyConfigFromEnv()) {
  if (!Buffer.isBuffer(buffer)) throw new Error("zip_buffer_required");
  if (buffer.length < 22) throw new Error("invalid_zip_too_small");

  const eocdOffset = findEndOfCentralDirectory(buffer);
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralDirectorySize = buffer.readUInt32LE(eocdOffset + 12);
  const centralDirectoryOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (totalEntries === 0) throw new Error("zip_empty");
  if (totalEntries > config.maxFiles) throw new Error(`zip_too_many_entries:${totalEntries}:${config.maxFiles}`);
  if (centralDirectoryOffset === ZIP64_SENTINEL || centralDirectorySize === ZIP64_SENTINEL) throw new Error("zip64_not_supported");
  if (centralDirectoryOffset + centralDirectorySize > buffer.length) throw new Error("invalid_zip_central_directory_bounds");

  const entries = [];
  let offset = centralDirectoryOffset;
  let totalUncompressedBytes = 0;

  for (let index = 0; index < totalEntries; index += 1) {
    if (offset + 46 > buffer.length) throw new Error("invalid_zip_central_directory_entry_bounds");
    if (buffer.readUInt32LE(offset) !== CENTRAL_DIRECTORY_SIGNATURE) throw new Error("invalid_zip_central_directory_signature");

    const versionMadeBy = buffer.readUInt16LE(offset + 4);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const fileNameLength = buffer.readUInt16LE(offset + 28);
    const extraFieldLength = buffer.readUInt16LE(offset + 30);
    const fileCommentLength = buffer.readUInt16LE(offset + 32);
    const externalAttrs = buffer.readUInt32LE(offset + 38);
    const nameStart = offset + 46;
    const nextOffset = nameStart + fileNameLength + extraFieldLength + fileCommentLength;

    if (nextOffset > buffer.length) throw new Error("invalid_zip_entry_name_bounds");
    if (compressedSize === ZIP64_SENTINEL || uncompressedSize === ZIP64_SENTINEL) throw new Error("zip64_not_supported");

    const rawName = buffer.subarray(nameStart, nameStart + fileNameLength).toString("utf8");
    const isDirectory = rawName.endsWith("/");
    const normalizedPath = normalizeZipPath(rawName);

    if (isSymlink(versionMadeBy, externalAttrs)) throw new Error(`zip_symlink_not_allowed:${normalizedPath}`);
    if (isBlockedPath(normalizedPath)) throw new Error(`zip_blocked_path:${normalizedPath}`);

    if (!isDirectory) {
      totalUncompressedBytes += uncompressedSize;
      if (totalUncompressedBytes > config.maxUncompressedBytes) {
        throw new Error(`zip_uncompressed_too_large:${totalUncompressedBytes}:${config.maxUncompressedBytes}`);
      }
    }

    entries.push({
      path: normalizedPath,
      isDirectory,
      compressedSize,
      uncompressedSize,
    });

    offset = nextOffset;
  }

  return {
    entries,
    fileCount: entries.filter((entry) => !entry.isDirectory).length,
    entryCount: entries.length,
    totalUncompressedBytes,
  };
}

export async function scanZipFile(zipPath, config = zipPolicyConfigFromEnv()) {
  const buffer = await readFile(zipPath);
  return scanZipBuffer(buffer, config);
}

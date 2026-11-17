import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import yauzl from "yauzl";
import { scanZipFile, zipPolicyConfigFromEnv } from "./zip-policy.mjs";

function normalizeZipPath(name) {
  const value = String(name || "").replaceAll("\\", "/");
  const parts = value.split("/").filter(Boolean);
  if (parts.length === 0) throw new Error("zip_entry_invalid_name");
  for (const part of parts) {
    if (part === "." || part === "..") throw new Error(`zip_entry_path_traversal:${value}`);
  }
  const normalized = path.posix.normalize(parts.join("/"));
  if (normalized.startsWith("../") || normalized === "..") throw new Error(`zip_entry_path_traversal:${value}`);
  return normalized;
}

function assertDestinationInsideRoot(root, candidate) {
  const relative = path.relative(root, candidate);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`zip_extract_outside_destination:${candidate}`);
  }
}

function openZip(zipPath) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, decodeStrings: true, validateEntrySizes: true }, (error, zipFile) => {
      if (error) reject(error);
      else resolve(zipFile);
    });
  });
}

function openReadStream(zipFile, entry) {
  return new Promise((resolve, reject) => {
    zipFile.openReadStream(entry, (error, readStream) => {
      if (error) reject(error);
      else resolve(readStream);
    });
  });
}

export async function extractSafeZip(zipPath, destinationDir, config = zipPolicyConfigFromEnv()) {
  const scan = await scanZipFile(zipPath, config);
  const allowedFiles = new Set(scan.entries.filter((entry) => !entry.isDirectory).map((entry) => entry.path));
  const allowedDirs = new Set(scan.entries.filter((entry) => entry.isDirectory).map((entry) => entry.path));

  const root = path.resolve(destinationDir);
  await rm(root, { recursive: true, force: true });
  await mkdir(root, { recursive: true, mode: 0o700 });

  const zipFile = await openZip(zipPath);
  let extractedFiles = 0;

  try {
    await new Promise((resolve, reject) => {
      let done = false;

      function fail(error) {
        if (done) return;
        done = true;
        reject(error);
      }

      function nextEntry() {
        if (!done) zipFile.readEntry();
      }

      zipFile.once("end", () => {
        if (done) return;
        done = true;
        resolve();
      });
      zipFile.once("error", fail);

      zipFile.on("entry", async (entry) => {
        try {
          const normalized = normalizeZipPath(entry.fileName);
          const isDirectory = entry.fileName.endsWith("/");

          if (isDirectory) {
            if (!allowedDirs.has(normalized)) throw new Error(`zip_unscanned_directory:${normalized}`);
            const directoryPath = path.resolve(root, normalized);
            assertDestinationInsideRoot(root, directoryPath);
            await mkdir(directoryPath, { recursive: true, mode: 0o700 });
          } else {
            if (!allowedFiles.has(normalized)) throw new Error(`zip_unscanned_file:${normalized}`);
            const outputPath = path.resolve(root, normalized);
            assertDestinationInsideRoot(root, outputPath);
            await mkdir(path.dirname(outputPath), { recursive: true, mode: 0o700 });
            const readStream = await openReadStream(zipFile, entry);
            const { createWriteStream } = await import("node:fs");
            await pipeline(readStream, createWriteStream(outputPath, { mode: 0o600, flags: "wx" }));
            extractedFiles += 1;
          }

          nextEntry();
        } catch (error) {
          fail(error);
        }
      });

      nextEntry();
    });
  } finally {
    zipFile.close();
  }

  return {
    destinationDir: root,
    extractedFiles,
    entryCount: scan.entryCount,
    totalUncompressedBytes: scan.totalUncompressedBytes,
  };
}

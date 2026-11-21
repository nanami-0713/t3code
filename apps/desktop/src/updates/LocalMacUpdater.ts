// @effect-diagnostics nodeBuiltinImport:off - Local macOS updater performs streaming SHA-256 verification, ditto extraction, and detached app-bundle swap.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { compareSemverVersions } from "@t3tools/shared/semver";

export const LOCAL_DIR_UPDATE_PROVIDER = "local-dir" as const;
export const LOCAL_MAC_UPDATE_MANIFEST_FILE = "latest-mac.json";

export interface LocalDirFeedOptions {
  readonly provider: typeof LOCAL_DIR_UPDATE_PROVIDER;
  readonly dir: string;
}

export interface LocalMacUpdateFileEntry {
  readonly arch: string;
  readonly fileName: string;
  readonly sha256: string;
  readonly size?: number | undefined;
}

export interface LocalMacUpdateManifest {
  readonly version: string;
  readonly releaseDate?: string | undefined;
  readonly releaseName?: string | undefined;
  readonly releaseNotes?: string | undefined;
  readonly files: ReadonlyArray<LocalMacUpdateFileEntry>;
}

export interface LocalMacUpdaterOptions {
  readonly feedDir: string;
  readonly getCurrentVersion: () => string;
  readonly getExecPath: () => string;
  readonly getProcessArch: () => string;
  readonly isRunningUnderArm64Translation: () => boolean;
  readonly quitApp: () => void;
  readonly extractZip?: (zipPath: string, destinationDir: string) => Promise<void>;
  readonly spawnSwapHelper?: (args: {
    readonly script: string;
    readonly pid: number;
    readonly targetAppPath: string;
    readonly stagedAppPath: string;
    readonly stagingDir: string;
    readonly logFilePath: string;
  }) => void;
}

export interface LocalMacUpdaterInstance {
  channel: string | null;
  allowPrerelease: boolean;
  allowDowngrade: boolean;
  fullChangelog: boolean;
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  disableDifferentialDownload: boolean;
  checkForUpdates(): Promise<void>;
  downloadUpdate(): Promise<void>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(eventName: string, listener: (...args: Array<unknown>) => void): this;
  removeListener(eventName: string, listener: (...args: Array<unknown>) => void): this;
}

export function isLocalDirFeedOptions(value: unknown): value is LocalDirFeedOptions {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { readonly provider?: unknown; readonly dir?: unknown };
  return (
    candidate.provider === LOCAL_DIR_UPDATE_PROVIDER &&
    typeof candidate.dir === "string" &&
    candidate.dir.trim().length > 0
  );
}

/**
 * Extracts the enclosing `.app` bundle path from a macOS executable path such as
 * `/Applications/T3 Code (Beta) 3.app/Contents/MacOS/T3 Code (Beta)`.
 */
export function resolveMacAppBundlePath(execPath: string): string | null {
  const normalized = execPath.trim();
  const match = /^(.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(normalized);
  return match?.[1] ?? null;
}

/**
 * Resolves a manifest archive filename strictly inside `feedDir`, rejecting path traversal.
 */
export function resolveLocalFeedFilePath(feedDir: string, fileName: string): string | null {
  const trimmed = fileName.trim();
  if (
    trimmed.length === 0 ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed === "." ||
    trimmed === ".."
  ) {
    return null;
  }
  const resolvedRoot = NodePath.resolve(feedDir);
  const candidate = NodePath.resolve(resolvedRoot, trimmed);
  if (NodePath.dirname(candidate) !== resolvedRoot) {
    return null;
  }
  return candidate;
}

export function parseLocalMacUpdateManifest(raw: string): LocalMacUpdateManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw new Error(`Invalid ${LOCAL_MAC_UPDATE_MANIFEST_FILE} JSON.`, { cause });
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error(`${LOCAL_MAC_UPDATE_MANIFEST_FILE} must be a JSON object.`);
  }
  const record = parsed as Record<string, unknown>;
  if (typeof record.version !== "string" || record.version.trim().length === 0) {
    throw new Error(`${LOCAL_MAC_UPDATE_MANIFEST_FILE} is missing a valid "version" string.`);
  }
  if (!Array.isArray(record.files) || record.files.length === 0) {
    throw new Error(`${LOCAL_MAC_UPDATE_MANIFEST_FILE} must list at least one archive in "files".`);
  }
  const files: LocalMacUpdateFileEntry[] = [];
  for (const rawEntry of record.files) {
    if (typeof rawEntry !== "object" || rawEntry === null) {
      throw new Error(`${LOCAL_MAC_UPDATE_MANIFEST_FILE} contains an invalid file entry.`);
    }
    const entry = rawEntry as Record<string, unknown>;
    if (
      typeof entry.arch !== "string" ||
      entry.arch.trim().length === 0 ||
      typeof entry.fileName !== "string" ||
      entry.fileName.trim().length === 0 ||
      typeof entry.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/i.test(entry.sha256.trim())
    ) {
      throw new Error(
        `${LOCAL_MAC_UPDATE_MANIFEST_FILE} file entries require arch, fileName, and 64-char hex sha256.`,
      );
    }
    files.push({
      arch: entry.arch.trim(),
      fileName: entry.fileName.trim(),
      sha256: entry.sha256.trim().toLowerCase(),
      ...(typeof entry.size === "number" && Number.isFinite(entry.size) && entry.size >= 0
        ? { size: entry.size }
        : {}),
    });
  }

  return {
    version: record.version.trim(),
    ...(typeof record.releaseDate === "string" ? { releaseDate: record.releaseDate } : {}),
    ...(typeof record.releaseName === "string" ? { releaseName: record.releaseName } : {}),
    ...(typeof record.releaseNotes === "string" ? { releaseNotes: record.releaseNotes } : {}),
    files,
  };
}

export function selectLocalUpdateFile(
  manifest: LocalMacUpdateManifest,
  runtimeArch: string,
  preferArm64: boolean,
): LocalMacUpdateFileEntry | null {
  const preferredOrder = preferArm64
    ? ["arm64", "universal", runtimeArch]
    : [runtimeArch, "universal"];
  for (const arch of preferredOrder) {
    const match = manifest.files.find((entry) => entry.arch === arch);
    if (match) return match;
  }
  return null;
}

/**
 * POSIX `/bin/sh` helper spawned detached on quit. All paths arrive as positional arguments
 * (`$1`..`$5`) so spaces and parentheses in `.app` bundle names are always preserved safely.
 */
export function buildMacAppSwapHelperScript(): string {
  return [
    'PID="$1"',
    'TARGET_APP="$2"',
    'STAGED_APP="$3"',
    'STAGING_DIR="$4"',
    'LOG_FILE="$5"',
    'BACKUP_APP="${TARGET_APP}.t3-update-backup-${PID}"',
    'exec >>"$LOG_FILE" 2>&1',
    'echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] Starting local update swap pid=${PID} target=${TARGET_APP}"',
    "WAITED=0",
    'while kill -0 "$PID" 2>/dev/null; do',
    '  if [ "$WAITED" -ge 150 ]; then',
    '    echo "Timed out waiting for app pid ${PID} to exit."',
    "    exit 1",
    "  fi",
    "  sleep 0.2",
    "  WAITED=$((WAITED + 1))",
    "done",
    'if [ ! -d "$STAGED_APP" ]; then',
    '  echo "Staged app missing: ${STAGED_APP}"',
    "  exit 1",
    "fi",
    'if [ -e "$BACKUP_APP" ]; then rm -rf "$BACKUP_APP"; fi',
    'if [ -e "$TARGET_APP" ]; then',
    '  mv "$TARGET_APP" "$BACKUP_APP" || { echo "Failed to back up existing app."; exit 1; }',
    "fi",
    'if ! mv "$STAGED_APP" "$TARGET_APP"; then',
    '  echo "Failed to move staged app into place; restoring backup."',
    '  if [ -e "$BACKUP_APP" ]; then mv "$BACKUP_APP" "$TARGET_APP" || true; fi',
    "  exit 1",
    "fi",
    '/usr/bin/xattr -dr com.apple.quarantine "$TARGET_APP" >/dev/null 2>&1 || true',
    '/usr/bin/touch "$TARGET_APP" >/dev/null 2>&1 || true',
    'rm -rf "$BACKUP_APP" "$STAGING_DIR" || true',
    'echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] Swap succeeded; relaunching ${TARGET_APP}"',
    '/usr/bin/open "$TARGET_APP"',
  ].join("\n");
}

function defaultExtractZipWithDitto(zipPath: string, destinationDir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn("/usr/bin/ditto", ["-x", "-k", zipPath, destinationDir], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`ditto failed with exit code ${String(code)}: ${stderr.trim()}`));
      }
    });
  });
}

function defaultSpawnSwapHelper(args: {
  readonly script: string;
  readonly pid: number;
  readonly targetAppPath: string;
  readonly stagedAppPath: string;
  readonly stagingDir: string;
  readonly logFilePath: string;
}): void {
  const child = NodeChildProcess.spawn(
    "/bin/sh",
    [
      "-c",
      args.script,
      "t3-local-mac-updater",
      String(args.pid),
      args.targetAppPath,
      args.stagedAppPath,
      args.stagingDir,
      args.logFilePath,
    ],
    {
      detached: true,
      stdio: "ignore",
    },
  );
  child.unref();
}

async function hashFileSha256(
  filePath: string,
  expectedSize: number | undefined,
  onProgress: (percent: number) => void,
): Promise<string> {
  const stat = await NodeFSP.stat(filePath);
  const totalBytes = expectedSize && expectedSize > 0 ? expectedSize : stat.size;
  return await new Promise((resolve, reject) => {
    const hash = NodeCrypto.createHash("sha256");
    let readBytes = 0;
    const stream = NodeFS.createReadStream(filePath);
    stream.on("data", (chunk) => {
      hash.update(chunk);
      readBytes += chunk.length;
      if (totalBytes > 0) {
        const percent = Math.min(60, Math.floor((readBytes / totalBytes) * 60));
        onProgress(percent);
      }
    });
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

async function findExtractedMacAppBundle(stagingDir: string): Promise<string> {
  const entries = await NodeFSP.readdir(stagingDir);
  const appDirs = entries.filter((entry) => entry.endsWith(".app"));
  if (appDirs.length !== 1) {
    throw new Error(
      `Expected exactly one .app bundle in update archive, found ${String(appDirs.length)}.`,
    );
  }
  const stagedAppPath = NodePath.join(stagingDir, appDirs[0]!);
  const plistPath = NodePath.join(stagedAppPath, "Contents", "Info.plist");
  await NodeFSP.access(plistPath, NodeFS.constants.R_OK);
  return stagedAppPath;
}

interface PendingLocalUpdate {
  readonly manifest: LocalMacUpdateManifest;
  readonly file: LocalMacUpdateFileEntry;
}

interface DownloadedLocalUpdate {
  readonly manifest: LocalMacUpdateManifest;
  readonly stagedAppPath: string;
  readonly stagingDir: string;
}

export function createLocalMacUpdater(options: LocalMacUpdaterOptions): LocalMacUpdaterInstance {
  const emitter = new NodeEvents.EventEmitter();
  const extractZip = options.extractZip ?? defaultExtractZipWithDitto;
  const spawnSwapHelper = options.spawnSwapHelper ?? defaultSpawnSwapHelper;

  let pendingUpdate: PendingLocalUpdate | null = null;
  let downloadedUpdate: DownloadedLocalUpdate | null = null;

  const updater: LocalMacUpdaterInstance = {
    channel: "latest",
    allowPrerelease: false,
    allowDowngrade: false,
    fullChangelog: false,
    autoDownload: false,
    autoInstallOnAppQuit: false,
    disableDifferentialDownload: false,

    on(eventName, listener) {
      emitter.on(eventName, listener);
      return this;
    },

    removeListener(eventName, listener) {
      emitter.removeListener(eventName, listener);
      return this;
    },

    async checkForUpdates() {
      emitter.emit("checking-for-update");
      const manifestPath = NodePath.join(options.feedDir, LOCAL_MAC_UPDATE_MANIFEST_FILE);
      let raw: string;
      try {
        raw = await NodeFSP.readFile(manifestPath, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          pendingUpdate = null;
          emitter.emit("update-not-available", { version: options.getCurrentVersion() });
          return;
        }
        throw error;
      }

      const manifest = parseLocalMacUpdateManifest(raw);
      const selectedFile = selectLocalUpdateFile(
        manifest,
        options.getProcessArch(),
        options.isRunningUnderArm64Translation(),
      );
      if (!selectedFile) {
        throw new Error(
          `No matching macOS update archive for architecture "${options.getProcessArch()}" in ${LOCAL_MAC_UPDATE_MANIFEST_FILE}.`,
        );
      }

      const currentVersion = options.getCurrentVersion();
      const cmp = compareSemverVersions(manifest.version, currentVersion);
      const shouldOffer = updater.allowDowngrade ? cmp !== 0 : cmp > 0;
      if (!shouldOffer) {
        pendingUpdate = null;
        emitter.emit("update-not-available", { version: currentVersion });
        return;
      }

      pendingUpdate = { manifest, file: selectedFile };
      emitter.emit("update-available", {
        version: manifest.version,
        releaseName: manifest.releaseName ?? `T3 Code ${manifest.version}`,
        releaseNotes: manifest.releaseNotes,
        releaseDate: manifest.releaseDate,
      });
    },

    async downloadUpdate() {
      const candidate = pendingUpdate;
      if (!candidate) {
        throw new Error("No local update is currently available to download.");
      }

      const zipPath = resolveLocalFeedFilePath(options.feedDir, candidate.file.fileName);
      if (!zipPath) {
        throw new Error(`Invalid local update filename: ${candidate.file.fileName}`);
      }

      emitter.emit("download-progress", { percent: 0 });
      const actualSha256 = await hashFileSha256(zipPath, candidate.file.size, (percent) => {
        emitter.emit("download-progress", { percent });
      });
      if (actualSha256 !== candidate.file.sha256) {
        throw new Error(
          `Checksum mismatch for ${candidate.file.fileName}: expected ${candidate.file.sha256}, got ${actualSha256}.`,
        );
      }

      emitter.emit("download-progress", { percent: 70 });
      const safeVersionDir = candidate.manifest.version.replace(/[^0-9A-Za-z._-]/g, "_");
      const stagingDir = NodePath.join(options.feedDir, ".staging", safeVersionDir);
      await NodeFSP.rm(stagingDir, { recursive: true, force: true });
      await NodeFSP.mkdir(stagingDir, { recursive: true });

      try {
        await extractZip(zipPath, stagingDir);
        const stagedAppPath = await findExtractedMacAppBundle(stagingDir);
        downloadedUpdate = {
          manifest: candidate.manifest,
          stagedAppPath,
          stagingDir,
        };
      } catch (error) {
        await NodeFSP.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
        throw error;
      }

      emitter.emit("download-progress", { percent: 100 });
      emitter.emit("update-downloaded", {
        version: candidate.manifest.version,
        releaseName: candidate.manifest.releaseName ?? `T3 Code ${candidate.manifest.version}`,
        releaseNotes: candidate.manifest.releaseNotes,
        releaseDate: candidate.manifest.releaseDate,
      });
    },

    quitAndInstall() {
      const ready = downloadedUpdate;
      if (!ready) {
        throw new Error("No downloaded local update is ready to install.");
      }

      const targetAppPath = resolveMacAppBundlePath(options.getExecPath());
      if (!targetAppPath) {
        throw new Error(
          `Cannot determine macOS .app bundle path from executable "${options.getExecPath()}".`,
        );
      }

      if (!NodeFS.existsSync(ready.stagedAppPath)) {
        throw new Error(`Staged update bundle no longer exists at "${ready.stagedAppPath}".`);
      }

      const parentDir = NodePath.dirname(targetAppPath);
      NodeFS.accessSync(parentDir, NodeFS.constants.W_OK);

      const logFilePath = NodePath.join(options.feedDir, "last-install.log");
      spawnSwapHelper({
        script: buildMacAppSwapHelperScript(),
        pid: process.pid,
        targetAppPath,
        stagedAppPath: ready.stagedAppPath,
        stagingDir: ready.stagingDir,
        logFilePath,
      });

      options.quitApp();
    },
  };

  return updater;
}

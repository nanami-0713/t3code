#!/usr/bin/env node
/**
 * Build a local macOS T3 Code desktop artifact and publish it to ~/.t3/local-updates/
 * so a running custom T3 Code app automatically detects, verifies, and installs the update.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { loadRemoteMirrorConfig } from "./sync-remote-runtime.mjs";

const __dirname = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const repoRoot = NodePath.resolve(__dirname, "..");

const DEFAULT_FEED_DIR_CONFIG = "~/.t3/local-updates";
const DEFAULT_PRODUCT_NAME = "t3 (Beta)";
const DEFAULT_ENV_BACKUP_PATH = NodePath.join(NodeOS.homedir(), ".t3", "custom-build.env");
const MANIFEST_FILE = "latest-mac.json";
const MAX_KEPT_RELEASES = 1;

function detectMacArch() {
  try {
    const machine = NodeChildProcess.execFileSync("uname", ["-m"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return machine === "x86_64" ? "x64" : "arm64";
  } catch {
    return "arm64";
  }
}

function parseArgs(argv) {
  const args = {
    arch: detectMacArch(),
    feedDir:
      process.env.T3CODE_LOCAL_UPDATE_DIR ||
      NodePath.join(NodeOS.homedir(), ".t3", "local-updates"),
    feedDirConfig: process.env.T3CODE_DESKTOP_LOCAL_UPDATE_DIR || DEFAULT_FEED_DIR_CONFIG,
    productName: process.env.T3CODE_DESKTOP_PRODUCT_NAME || DEFAULT_PRODUCT_NAME,
    releaseBaseUrl: process.env.T3CODE_RELEASE_BASE_URL || undefined,
    remoteMirrorConfig: process.env.T3CODE_REMOTE_MIRROR_CONFIG || undefined,
    syncRemote: undefined,
    version: undefined,
    notes: undefined,
    skipBuild: false,
    keepDmg: false,
    verbose: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--arch" && argv[i + 1]) {
      args.arch = argv[++i];
    } else if (arg === "--feed-dir" && argv[i + 1]) {
      const next = argv[++i];
      args.feedDir = expandHome(next);
      args.feedDirConfig = next;
    } else if (arg === "--product-name" && argv[i + 1]) {
      args.productName = argv[++i];
    } else if (arg === "--release-base-url" && argv[i + 1]) {
      args.releaseBaseUrl = argv[++i];
    } else if (arg === "--remote-mirror-config" && argv[i + 1]) {
      args.remoteMirrorConfig = argv[++i];
    } else if (arg === "--sync-remote") {
      args.syncRemote = true;
    } else if (arg === "--no-sync-remote") {
      args.syncRemote = false;
    } else if (arg === "--version" && argv[i + 1]) {
      args.version = argv[++i];
    } else if (arg === "--notes" && argv[i + 1]) {
      args.notes = argv[++i];
    } else if (arg === "--skip-build") {
      args.skipBuild = true;
    } else if (arg === "--keep-dmg") {
      args.keepDmg = true;
    } else if (arg === "--verbose") {
      args.verbose = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        [
          "Usage: node scripts/publish-local-mac-update.mjs [options]",
          "",
          "Options:",
          "  --arch <arm64|x64>      Target architecture (default: host arch)",
          "  --feed-dir <path>       Local update feed directory (default: ~/.t3/local-updates)",
          "  --product-name <name>   Packaged macOS app name (default: t3 (Beta))",
          "  --release-base-url <url> Mirror base URL baked into app-update.yml for SSH runtimes",
          "  --remote-mirror-config <path> Remote mirror JSON path (default: ~/.t3/remote-mirror.json)",
          "  --[no-]sync-remote      Build & publish matching Linux x64 runtime via sync-remote-runtime.mjs",
          "  --version <semver>      Explicit version (default: auto-increment <base>-local.<YYYYMMDD>.<n>)",
          "  --notes <markdown>      Custom release notes (default: recent git commits)",
          "  --skip-build            Pass --skip-build to build-desktop-artifact.ts",
          "  --keep-dmg              Also copy the .dmg into the feed directory (default: zip only)",
          "  --verbose               Pass --verbose to build-desktop-artifact.ts",
        ].join("\n"),
      );
      process.exit(0);
    }
  }
  return args;
}

function expandHome(input) {
  if (input === "~") return NodeOS.homedir();
  if (input.startsWith("~/")) return NodePath.join(NodeOS.homedir(), input.slice(2));
  return NodePath.resolve(input);
}

function todayStamp() {
  const now = new Date();
  const y = String(now.getFullYear());
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

function readExistingManifest(feedDir) {
  const manifestPath = NodePath.join(feedDir, MANIFEST_FILE);
  if (!NodeFS.existsSync(manifestPath)) return null;
  try {
    return JSON.parse(NodeFS.readFileSync(manifestPath, "utf8"));
  } catch {
    return null;
  }
}

function computeNextLocalVersion(baseVersion, existingManifest) {
  const cleanBase = baseVersion.split("-", 1)[0].split("+", 1)[0];
  const today = todayStamp();
  let seq = 1;

  if (existingManifest && typeof existingManifest.version === "string") {
    const match = /^([^-+]+)-local\.(\d{8})\.(\d+)$/.exec(existingManifest.version.trim());
    if (match && match[1] === cleanBase && match[2] === today) {
      seq = Number.parseInt(match[3], 10) + 1;
    }
  }

  return `${cleanBase}-local.${today}.${seq}`;
}

function collectReleaseNotes(existingManifest) {
  try {
    const previousCommit =
      existingManifest && typeof existingManifest.commit === "string"
        ? existingManifest.commit.trim()
        : "";
    const gitArgs = previousCommit
      ? ["log", `${previousCommit}..HEAD`, "--pretty=format:- %s"]
      : ["log", "-n", "8", "--pretty=format:- %s"];
    const out = NodeChildProcess.execFileSync("git", gitArgs, {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (out) return out;
  } catch {
    // Fall back to a simple timestamp note if git log fails.
  }
  return `- Local macOS build (${new Date().toISOString()})`;
}

function currentGitCommit(short = true) {
  try {
    const args = short ? ["rev-parse", "--short=12", "HEAD"] : ["rev-parse", "HEAD"];
    return NodeChildProcess.execFileSync("git", args, {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
}

function assertCleanWorktreeForRemoteSync() {
  const status = NodeChildProcess.execFileSync("git", ["status", "--porcelain"], {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  if (status.length > 0) {
    throw new Error(
      "Working tree has uncommitted changes; commit and push before syncing remote Linux runtime (or pass --no-sync-remote).",
    );
  }
}

async function sha256File(filePath) {
  return await new Promise((resolve, reject) => {
    const hash = NodeCrypto.createHash("sha256");
    const stream = NodeFS.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

async function pruneOldReleases(feedDir, keepFiles) {
  const entries = await NodeFSP.readdir(feedDir);
  const archives = [];
  for (const entry of entries) {
    if (!entry.startsWith("T3-Code-") || (!entry.endsWith(".zip") && !entry.endsWith(".dmg"))) {
      continue;
    }
    if (keepFiles.has(entry)) continue;
    const fullPath = NodePath.join(feedDir, entry);
    const stat = await NodeFSP.stat(fullPath).catch(() => null);
    if (stat && stat.isFile()) {
      archives.push({ entry, fullPath, mtimeMs: stat.mtimeMs });
    }
  }
  archives.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const keepOlderCount = Math.max(0, (MAX_KEPT_RELEASES - 1) * 2);
  for (const stale of archives.slice(keepOlderCount)) {
    await NodeFSP.rm(stale.fullPath, { force: true }).catch(() => undefined);
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const repoEnvPath = NodePath.join(repoRoot, ".env");
  if (!NodeFS.existsSync(repoEnvPath) && NodeFS.existsSync(DEFAULT_ENV_BACKUP_PATH)) {
    await NodeFSP.copyFile(DEFAULT_ENV_BACKUP_PATH, repoEnvPath);
    console.log(`[local-update] Restored .env from ${DEFAULT_ENV_BACKUP_PATH}`);
  }
  const serverPkg = JSON.parse(
    NodeFS.readFileSync(NodePath.join(repoRoot, "apps", "server", "package.json"), "utf8"),
  );
  const remoteMirror = loadRemoteMirrorConfig(options.remoteMirrorConfig);
  const publishGitHubRelease =
    typeof remoteMirror?.publishGitHubRelease === "boolean"
      ? remoteMirror.publishGitHubRelease
      : true;
  const resolvedReleaseBaseUrl = (
    options.releaseBaseUrl ||
    (typeof remoteMirror?.releaseBaseUrl === "string" ? remoteMirror.releaseBaseUrl : undefined) ||
    (publishGitHubRelease && typeof remoteMirror?.repo === "string" && remoteMirror.repo.trim()
      ? `https://github.com/${remoteMirror.repo.trim()}/releases/download`
      : undefined)
  )?.trim();
  const shouldSyncRemote =
    options.syncRemote ??
    Boolean(remoteMirror && remoteMirror.autoSyncOnPublish === true && remoteMirror.builderHost);
  if (shouldSyncRemote) {
    assertCleanWorktreeForRemoteSync();
  }

  const existingManifest = readExistingManifest(options.feedDir);
  const version = options.version || computeNextLocalVersion(serverPkg.version, existingManifest);
  const outputDir = NodePath.join(repoRoot, "release-local");

  console.log(`[local-update] Building T3 Code ${version} (${options.arch})...`);
  console.log(`[local-update] Feed directory: ${options.feedDir}`);

  const buildArgs = [
    NodePath.join(repoRoot, "scripts", "build-desktop-artifact.ts"),
    "--platform",
    "mac",
    "--target",
    "dmg",
    "--arch",
    options.arch,
    "--build-version",
    version,
    "--output-dir",
    outputDir,
    "--local-update-dir",
    options.feedDirConfig,
    "--product-name",
    options.productName,
  ];
  if (resolvedReleaseBaseUrl) {
    buildArgs.push("--release-base-url", resolvedReleaseBaseUrl);
  }
  if (options.skipBuild) buildArgs.push("--skip-build");
  if (options.verbose) buildArgs.push("--verbose");

  const result = NodeChildProcess.spawnSync(process.execPath, buildArgs, {
    cwd: repoRoot,
    stdio: "inherit",
    env: process.env,
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }

  const zipName = `T3-Code-${version}-${options.arch}.zip`;
  const dmgName = `T3-Code-${version}-${options.arch}.dmg`;
  const builtZipPath = NodePath.join(outputDir, zipName);
  const builtDmgPath = NodePath.join(outputDir, dmgName);

  if (!NodeFS.existsSync(builtZipPath)) {
    throw new Error(`Expected packaged zip not found: ${builtZipPath}`);
  }

  const commit = currentGitCommit(true);
  const fullCommit = currentGitCommit(false);

  if (shouldSyncRemote) {
    console.log("");
    console.log(
      `[local-update] Syncing remote Linux x64 runtime mirror for ${version} before exposing desktop update...`,
    );
    const syncArgs = [
      NodePath.join(repoRoot, "scripts", "sync-remote-runtime.mjs"),
      "--version",
      version,
      ...(fullCommit ? ["--ref", fullCommit] : []),
      ...(resolvedReleaseBaseUrl ? ["--release-base-url", resolvedReleaseBaseUrl] : []),
      ...(options.remoteMirrorConfig ? ["--config", options.remoteMirrorConfig] : []),
    ];
    const syncResult = NodeChildProcess.spawnSync(process.execPath, syncArgs, {
      cwd: repoRoot,
      stdio: "inherit",
      env: process.env,
    });
    if (syncResult.status !== 0) {
      await NodeFSP.rm(outputDir, { recursive: true, force: true }).catch(() => undefined);
      throw new Error(
        `Remote runtime sync failed with exit code ${String(syncResult.status)}; local update feed was left untouched.`,
      );
    }
  }

  await NodeFSP.mkdir(options.feedDir, { recursive: true });
  const targetZipPath = NodePath.join(options.feedDir, zipName);
  await NodeFSP.copyFile(builtZipPath, targetZipPath);

  let targetDmgPath;
  if (options.keepDmg && NodeFS.existsSync(builtDmgPath)) {
    targetDmgPath = NodePath.join(options.feedDir, dmgName);
    await NodeFSP.copyFile(builtDmgPath, targetDmgPath);
  }

  const [sha256, stat] = await Promise.all([
    sha256File(targetZipPath),
    NodeFSP.stat(targetZipPath),
  ]);
  const manifest = {
    version,
    releaseDate: new Date().toISOString(),
    releaseName: `${options.productName} ${version}`,
    releaseNotes: options.notes || collectReleaseNotes(existingManifest),
    ...(commit ? { commit } : {}),
    files: [
      {
        arch: options.arch,
        fileName: zipName,
        sha256,
        size: stat.size,
      },
    ],
  };

  const manifestPath = NodePath.join(options.feedDir, MANIFEST_FILE);
  const tempManifestPath = `${manifestPath}.tmp.${process.pid}`;
  await NodeFSP.writeFile(tempManifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  await NodeFSP.rename(tempManifestPath, manifestPath);

  const keepFiles = new Set([zipName, ...(targetDmgPath ? [dmgName] : [])]);
  await pruneOldReleases(options.feedDir, keepFiles);
  await NodeFSP.rm(outputDir, { recursive: true, force: true });

  console.log("");
  console.log(`[local-update] Published ${version} to ${options.feedDir}`);
  console.log(`  Manifest: ${manifestPath}`);
  console.log(`  Archive:  ${targetZipPath} (${(stat.size / (1024 * 1024)).toFixed(1)} MB)`);
  if (targetDmgPath) {
    console.log(`  DMG:      ${targetDmgPath}`);
  }
  console.log(`  SHA-256:  ${sha256}`);
  console.log("");
  console.log(
    "[local-update] Running T3 Code will detect this update within ~15s (or immediately via Check for Updates).",
  );
}

main().catch((error) => {
  console.error("[local-update] Failed:", error);
  process.exit(1);
});

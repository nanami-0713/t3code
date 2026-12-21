#!/usr/bin/env node
/**
 * Build the matching Linux x64 T3 CLI runtime archive on a remote Linux builder
 * (for example `vm13`), atomically install it on the builder, and optionally
 * publish the archive + SHA256SUMS to a GitHub Releases mirror so every SSH
 * host can auto-download local fork versions via `T3CODE_RELEASE_BASE_URL`.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const __dirname = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const repoRoot = NodePath.resolve(__dirname, "..");

const DEFAULT_CONFIG_PATH = NodePath.join(NodeOS.homedir(), ".t3", "remote-mirror.json");
const DEFAULT_LOCAL_FEED_MANIFEST = NodePath.join(
  NodeOS.homedir(),
  ".t3",
  "local-updates",
  "latest-mac.json",
);
const EXACT_VERSION_PATTERN =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
const SAFE_GIT_REF_PATTERN = /^[0-9A-Za-z._/-]+$/u;
const SAFE_HOST_PATTERN = /^[0-9A-Za-z._@:-]+$/u;
const SAFE_REPO_PATTERN = /^[0-9A-Za-z._-]+\/[0-9A-Za-z._-]+$/u;

function expandHome(input) {
  if (input === "~") return NodeOS.homedir();
  if (input.startsWith("~/")) return NodePath.join(NodeOS.homedir(), input.slice(2));
  return NodePath.resolve(input);
}

function shellSingleQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function readJsonIfExists(filePath) {
  if (!NodeFS.existsSync(filePath)) return null;
  try {
    return JSON.parse(NodeFS.readFileSync(filePath, "utf8"));
  } catch (cause) {
    throw new Error(`Failed to parse JSON config at ${filePath}: ${String(cause)}`, { cause });
  }
}

export function loadRemoteMirrorConfig(configPath = DEFAULT_CONFIG_PATH) {
  const resolvedPath = expandHome(configPath);
  const raw = readJsonIfExists(resolvedPath);
  if (raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Remote mirror config must be a JSON object: ${resolvedPath}`);
  }
  return raw;
}

function parseArgs(argv) {
  const args = {
    configPath: process.env.T3CODE_REMOTE_MIRROR_CONFIG || DEFAULT_CONFIG_PATH,
    version: undefined,
    ref: undefined,
    branch: undefined,
    builderHost: undefined,
    remoteRepoDir: undefined,
    repo: undefined,
    releaseBaseUrl: undefined,
    githubProxy: undefined,
    installOnBuilder: undefined,
    publishGitHubRelease: undefined,
    skipInstallDeps: false,
    dryRun: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--config" && argv[i + 1]) {
      args.configPath = argv[++i];
    } else if (arg === "--version" && argv[i + 1]) {
      args.version = argv[++i];
    } else if (arg === "--ref" && argv[i + 1]) {
      args.ref = argv[++i];
    } else if (arg === "--branch" && argv[i + 1]) {
      args.branch = argv[++i];
    } else if (arg === "--builder-host" && argv[i + 1]) {
      args.builderHost = argv[++i];
    } else if (arg === "--remote-repo-dir" && argv[i + 1]) {
      args.remoteRepoDir = argv[++i];
    } else if (arg === "--repo" && argv[i + 1]) {
      args.repo = argv[++i];
    } else if (arg === "--release-base-url" && argv[i + 1]) {
      args.releaseBaseUrl = argv[++i];
    } else if (arg === "--github-proxy" && argv[i + 1]) {
      args.githubProxy = argv[++i];
    } else if (arg === "--no-install-builder") {
      args.installOnBuilder = false;
    } else if (arg === "--install-builder") {
      args.installOnBuilder = true;
    } else if (arg === "--no-publish-release") {
      args.publishGitHubRelease = false;
    } else if (arg === "--publish-release") {
      args.publishGitHubRelease = true;
    } else if (arg === "--skip-install-deps") {
      args.skipInstallDeps = true;
    } else if (arg === "--dry-run") {
      args.dryRun = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        [
          "Usage: node scripts/sync-remote-runtime.mjs [options]",
          "",
          "Options:",
          "  --config <path>            Config JSON path (default: ~/.t3/remote-mirror.json)",
          "  --version <semver>         Target t3 version (default: ~/.t3/local-updates/latest-mac.json)",
          "  --ref <git-ref>            Git commit/branch to build on the builder (default: manifest commit or HEAD)",
          "  --branch <name>            Git branch to fetch on builder (default: feat/restrained-telemetry-ui)",
          "  --builder-host <ssh-host>  SSH host alias of the Linux x64 builder (e.g. vm13)",
          "  --remote-repo-dir <path>   Repo checkout path on builder (default: /root/.t3/src/t3code)",
          "  --repo <owner/name>        GitHub repository for release mirror (e.g. nanami-0713/t3code)",
          "  --release-base-url <url>   Release mirror base URL",
          "  --github-proxy <url>       Optional HTTPS proxy for gh release commands",
          "  --[no-]install-builder     Atomically install built runtime on builderHost (default: true)",
          "  --[no-]publish-release     Upload tarball + SHA256SUMS to GitHub Releases (default: true)",
          "  --skip-install-deps        Skip `vp install` on builder even if lockfile changed",
          "  --dry-run                  Print resolved plan without running remote commands",
        ].join("\n"),
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

function currentGitCommit() {
  try {
    return NodeChildProcess.execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
}

function resolveSyncOptions(argv) {
  const cli = parseArgs(argv);
  const config = loadRemoteMirrorConfig(cli.configPath) ?? {};
  const localManifest = readJsonIfExists(DEFAULT_LOCAL_FEED_MANIFEST);

  const version = (
    cli.version ??
    (typeof localManifest?.version === "string" ? localManifest.version : undefined) ??
    ""
  ).trim();
  if (!EXACT_VERSION_PATTERN.test(version)) {
    throw new Error(
      `Invalid or missing target version "${version}". Pass --version or publish a local macOS update first.`,
    );
  }

  const builderHost = (
    cli.builderHost ?? (typeof config.builderHost === "string" ? config.builderHost : "")
  ).trim();
  if (!builderHost || !SAFE_HOST_PATTERN.test(builderHost)) {
    throw new Error(
      `Invalid or missing builderHost "${builderHost}". Configure builderHost in ${cli.configPath} or pass --builder-host.`,
    );
  }

  const branch = (
    cli.branch ??
    (typeof config.branch === "string" ? config.branch : "feat/restrained-telemetry-ui")
  ).trim();
  if (!SAFE_GIT_REF_PATTERN.test(branch)) {
    throw new Error(`Invalid git branch "${branch}".`);
  }

  const ref = (
    cli.ref ??
    (typeof localManifest?.commit === "string" ? localManifest.commit : undefined) ??
    currentGitCommit() ??
    branch
  ).trim();
  if (!SAFE_GIT_REF_PATTERN.test(ref)) {
    throw new Error(`Invalid git ref "${ref}".`);
  }

  const remoteRepoDir = (
    cli.remoteRepoDir ??
    (typeof config.remoteRepoDir === "string" ? config.remoteRepoDir : "/root/.t3/src/t3code")
  ).trim();
  if (!remoteRepoDir) {
    throw new Error("remoteRepoDir must not be empty.");
  }

  const repo = (cli.repo ?? (typeof config.repo === "string" ? config.repo : "")).trim();
  const publishGitHubRelease =
    cli.publishGitHubRelease ??
    (typeof config.publishGitHubRelease === "boolean" ? config.publishGitHubRelease : true);
  if (publishGitHubRelease && !SAFE_REPO_PATTERN.test(repo)) {
    throw new Error(
      `Invalid or missing GitHub repo "${repo}" for release upload. Set repo in ${cli.configPath} or pass --repo / --no-publish-release.`,
    );
  }

  const releaseBaseUrl = (
    cli.releaseBaseUrl ??
    (typeof config.releaseBaseUrl === "string" ? config.releaseBaseUrl : undefined) ??
    (publishGitHubRelease && repo ? `https://github.com/${repo}/releases/download` : undefined)
  )?.replace(/\/+$/u, "");

  const githubProxy = (
    cli.githubProxy ??
    process.env.HTTPS_PROXY ??
    process.env.https_proxy ??
    (typeof config.githubProxy === "string" ? config.githubProxy : "")
  ).trim();

  const installOnBuilder =
    cli.installOnBuilder ??
    (typeof config.installOnBuilder === "boolean" ? config.installOnBuilder : true);

  return {
    version,
    ref,
    branch,
    builderHost,
    remoteRepoDir,
    repo,
    releaseBaseUrl,
    githubProxy: githubProxy || undefined,
    installOnBuilder,
    publishGitHubRelease,
    skipInstallDeps: cli.skipInstallDeps,
    dryRun: cli.dryRun,
  };
}

function buildRemoteScript(options) {
  const qRepoDir = shellSingleQuote(options.remoteRepoDir);
  const qRepoUrl = shellSingleQuote(`https://github.com/${options.repo}.git`);
  const qBranch = shellSingleQuote(options.branch);
  const qRef = shellSingleQuote(options.ref);
  const qVersion = shellSingleQuote(options.version);
  const archiveName = `t3-${options.version}-linux-x64.tar.gz`;
  const qArchiveName = shellSingleQuote(archiveName);

  return [
    "set -euo pipefail",
    'if [ -f "$HOME/.config/vite-plus/env" ]; then . "$HOME/.config/vite-plus/env"; fi',
    `REPO_DIR=${qRepoDir}`,
    `BRANCH=${qBranch}`,
    `TARGET_REF=${qRef}`,
    `VERSION=${qVersion}`,
    `ARCHIVE_NAME=${qArchiveName}`,
    'mkdir -p "$(dirname "$REPO_DIR")"',
    'if [ ! -d "$REPO_DIR/.git" ]; then',
    options.repo
      ? `  git clone --depth 20 --branch "$BRANCH" ${qRepoUrl} "$REPO_DIR"`
      : '  echo "ERROR: $REPO_DIR does not exist and no --repo was configured to clone it." >&2; exit 1',
    "fi",
    'cd "$REPO_DIR"',
    'PREV_LOCK_HASH="$(sha256sum pnpm-lock.yaml 2>/dev/null | cut -d" " -f1 || true)"',
    'git fetch --depth 50 origin "$BRANCH"',
    'if git rev-parse --verify "origin/${TARGET_REF}^{commit}" >/dev/null 2>&1; then',
    '  git checkout --detach "origin/$TARGET_REF"',
    'elif git rev-parse --verify "${TARGET_REF}^{commit}" >/dev/null 2>&1; then',
    '  git checkout --detach "$TARGET_REF"',
    "else",
    '  echo "ERROR: commit/ref $TARGET_REF not found on origin/$BRANCH. Push your commit first or pass --ref." >&2',
    "  exit 1",
    "fi",
    'ENGINES_NODE="$(node -p "require(\'./package.json\').engines.node")"',
    'NODE_BIN="$HOME/.local/share/vite-plus/js_runtime/node/$ENGINES_NODE/bin/node"',
    'if [ ! -x "$NODE_BIN" ]; then',
    '  vp env install "$ENGINES_NODE"',
    "fi",
    'export PATH="$(dirname "$NODE_BIN"):$HOME/.local/share/vite-plus/bin:$PATH"',
    'echo "[sync-remote] Node: $(which node) ($(node -v))"',
    'NEW_LOCK_HASH="$(sha256sum pnpm-lock.yaml | cut -d" " -f1)"',
    options.skipInstallDeps
      ? 'echo "[sync-remote] Skipping vp install (--skip-install-deps)"'
      : 'if [ ! -d node_modules ] || [ "$PREV_LOCK_HASH" != "$NEW_LOCK_HASH" ]; then vp install --frozen-lockfile; fi',
    'trap "git checkout -- ." EXIT',
    'node scripts/update-release-package-versions.ts "$VERSION"',
    "cargo +stable build --locked --release --manifest-path native/resource-monitor/Cargo.toml",
    'RM_DIR="/tmp/t3-cli-resource-monitor"',
    'rm -rf "$RM_DIR" && mkdir -p "$RM_DIR/linux-x64"',
    'cp native/resource-monitor/target/release/t3-resource-monitor "$RM_DIR/linux-x64/t3-resource-monitor"',
    "vp run --filter t3 build",
    "node scripts/apply-web-brand-assets.ts production apps/server/dist/client",
    "T3CODE_TELEMETRY_CHANNEL=dev node apps/server/scripts/cli.ts build-exe --verbose",
    "rm -rf release-cli",
    'node scripts/build-cli-archive.ts --platform linux --arch x64 --version "$VERSION" --resource-monitor-dir "$RM_DIR" --output-dir release-cli',
    'node scripts/smoke-cli-archive.ts --archive "release-cli/$ARCHIVE_NAME" --expect-version "$VERSION"',
    '(cd release-cli && sha256sum "$ARCHIVE_NAME" > SHA256SUMS && cat SHA256SUMS)',
    ...(options.installOnBuilder
      ? [
          'mkdir -p "$HOME/.t3/runtime/versions"',
          'STAGING="$(mktemp -d "$HOME/.t3/runtime/versions/.staging-XXXXXX")"',
          'tar -xzf "release-cli/$ARCHIVE_NAME" -C "$STAGING" --strip-components=1',
          '"$STAGING/t3" --version',
          'printf "%s\\n" "$VERSION" > "$STAGING/.install-complete"',
          'rm -rf "$HOME/.t3/runtime/versions/$VERSION"',
          'mv "$STAGING" "$HOME/.t3/runtime/versions/$VERSION"',
          'echo "[sync-remote] Installed on builder: $HOME/.t3/runtime/versions/$VERSION"',
        ]
      : []),
  ].join("\n");
}

function runCommand(command, args, options = {}) {
  const result = NodeChildProcess.spawnSync(command, args, {
    stdio: "inherit",
    ...options,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with code ${String(result.status)}`);
  }
}

function publishToGitHubRelease(options) {
  const archiveName = `t3-${options.version}-linux-x64.tar.gz`;
  const tag = `v${options.version}`;
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-remote-mirror-"));
  const ghEnv = {
    ...process.env,
    ...(options.githubProxy ? { HTTPS_PROXY: options.githubProxy } : {}),
  };

  try {
    console.log(
      `[sync-remote] Fetching ${archiveName} and SHA256SUMS from ${options.builderHost}...`,
    );
    runCommand("scp", [
      `${options.builderHost}:${options.remoteRepoDir}/release-cli/${archiveName}`,
      `${options.builderHost}:${options.remoteRepoDir}/release-cli/SHA256SUMS`,
      tempDir,
    ]);

    const archivePath = NodePath.join(tempDir, archiveName);
    const sumsPath = NodePath.join(tempDir, "SHA256SUMS");

    const existsCheck = NodeChildProcess.spawnSync(
      "gh",
      ["release", "view", tag, "--repo", options.repo],
      { env: ghEnv, stdio: "ignore" },
    );
    if (existsCheck.status === 0) {
      console.log(`[sync-remote] Updating existing GitHub release ${tag} in ${options.repo}...`);
      runCommand(
        "gh",
        ["release", "upload", tag, archivePath, sumsPath, "--repo", options.repo, "--clobber"],
        { env: ghEnv },
      );
    } else {
      console.log(`[sync-remote] Creating GitHub release ${tag} in ${options.repo}...`);
      runCommand(
        "gh",
        [
          "release",
          "create",
          tag,
          "--repo",
          options.repo,
          "--target",
          options.ref,
          "--title",
          tag,
          "--notes",
          `Local fork runtime mirror for ${options.version} (linux-x64).`,
          "--prerelease",
          archivePath,
          sumsPath,
        ],
        { env: ghEnv },
      );
    }
  } finally {
    NodeFS.rmSync(tempDir, { recursive: true, force: true });
  }
}

function main() {
  const options = resolveSyncOptions(process.argv.slice(2));
  console.log(
    `[sync-remote] Version=${options.version} Ref=${options.ref} Builder=${options.builderHost}`,
  );
  if (options.releaseBaseUrl) {
    console.log(`[sync-remote] Mirror URL=${options.releaseBaseUrl}/v${options.version}/`);
  }

  const remoteScript = buildRemoteScript(options);
  if (options.dryRun) {
    console.log("[sync-remote] Dry run — remote build script:");
    console.log(remoteScript);
    console.log(
      `[sync-remote] Dry run — publishGitHubRelease=${String(options.publishGitHubRelease)} repo=${options.repo}`,
    );
    return;
  }

  runCommand("ssh", [
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=10",
    options.builderHost,
    `bash -lc ${shellSingleQuote(remoteScript)}`,
  ]);

  if (options.publishGitHubRelease) {
    publishToGitHubRelease(options);
  }

  console.log(`[sync-remote] Runtime mirror aligned for ${options.version}.`);
}

if (import.meta.url === NodeURL.pathToFileURL(process.argv[1] ?? "").href) {
  try {
    main();
  } catch (error) {
    console.error("[sync-remote] Failed:", error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

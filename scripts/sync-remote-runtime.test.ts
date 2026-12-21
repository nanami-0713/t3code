// @effect-diagnostics nodeBuiltinImport:off -- Runs sync-remote-runtime.mjs in a real Node subprocess.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { assert, describe, it } from "@effect/vitest";

const scriptPath = NodeURL.fileURLToPath(new URL("./sync-remote-runtime.mjs", import.meta.url));

function runSyncCli(args: ReadonlyArray<string>) {
  return NodeChildProcess.spawnSync(process.execPath, [scriptPath, ...args], {
    encoding: "utf8",
  });
}

describe("sync-remote-runtime", () => {
  it("loads defaults from config file and derives GitHub releaseBaseUrl in dry-run mode", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-sync-remote-"));
    try {
      const configPath = NodePath.join(dir, "remote-mirror.json");
      NodeFS.writeFileSync(
        configPath,
        JSON.stringify({
          builderHost: "vm13",
          remoteRepoDir: "/root/.t3/src/t3code",
          repo: "nanami-0713/t3code",
          githubProxy: "http://127.0.0.1:7897",
          installOnBuilder: true,
          publishGitHubRelease: true,
        }),
      );

      const result = runSyncCli([
        "--config",
        configPath,
        "--version",
        "0.1.9-local.20261221.2",
        "--ref",
        "e867fb5ef8d9",
        "--dry-run",
      ]);
      assert.equal(result.status, 0, result.stderr);
      assert.include(
        result.stdout,
        "[sync-remote] Version=0.1.9-local.20261221.2 Ref=e867fb5ef8d9 Builder=vm13",
      );
      assert.include(
        result.stdout,
        "[sync-remote] Mirror URL=https://github.com/nanami-0713/t3code/releases/download/v0.1.9-local.20261221.2/",
      );
      assert.include(result.stdout, "publishGitHubRelease=true repo=nanami-0713/t3code");
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects unsafe versions and allows disabling release publishing", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-sync-remote-"));
    try {
      const configPath = NodePath.join(dir, "missing.json");
      const bad = runSyncCli([
        "--config",
        configPath,
        "--version",
        "../evil",
        "--builder-host",
        "vm13",
        "--no-publish-release",
        "--dry-run",
      ]);
      assert.notEqual(bad.status, 0);
      assert.include(bad.stderr, "Invalid or missing target version");

      const ok = runSyncCli([
        "--config",
        configPath,
        "--version",
        "0.1.9-local.20261221.3",
        "--ref",
        "feat/restrained-telemetry-ui",
        "--builder-host",
        "vm13",
        "--no-publish-release",
        "--no-install-builder",
        "--dry-run",
      ]);
      assert.equal(ok.status, 0, ok.stderr);
      assert.include(ok.stdout, "publishGitHubRelease=false");
      assert.notInclude(ok.stdout, "Mirror URL=");
      assert.notInclude(ok.stdout, ".install-complete");
      assert.isBelow(
        ok.stdout.indexOf('git rev-parse --verify "origin/${TARGET_REF}^{commit}"'),
        ok.stdout.indexOf('git rev-parse --verify "${TARGET_REF}^{commit}"'),
      );
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
});

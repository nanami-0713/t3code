// @effect-diagnostics nodeBuiltinImport:off - Unit tests inspect temporary directories and SHA-256 fixtures directly.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";

import {
  buildMacAppSwapHelperScript,
  createLocalMacUpdater,
  LOCAL_MAC_UPDATE_MANIFEST_FILE,
  parseLocalMacUpdateManifest,
  resolveLocalFeedFilePath,
  resolveMacAppBundlePath,
  selectLocalUpdateFile,
} from "./LocalMacUpdater.ts";

describe("LocalMacUpdater", () => {
  it("extracts the running macOS .app bundle path regardless of bundle display name", () => {
    assert.equal(
      resolveMacAppBundlePath("/Applications/T3 Code (Beta) 3.app/Contents/MacOS/T3 Code (Beta)"),
      "/Applications/T3 Code (Beta) 3.app",
    );
    assert.equal(
      resolveMacAppBundlePath("/Users/test/Applications/T3 Code.app/Contents/MacOS/T3 Code"),
      "/Users/test/Applications/T3 Code.app",
    );
    assert.isNull(resolveMacAppBundlePath("/usr/local/bin/t3"));
  });

  it("rejects path traversal in local feed archive names", () => {
    assert.equal(
      resolveLocalFeedFilePath("/tmp/feed", "T3-Code-0.1.9-local.1-arm64.zip"),
      NodePath.resolve("/tmp/feed", "T3-Code-0.1.9-local.1-arm64.zip"),
    );
    assert.isNull(resolveLocalFeedFilePath("/tmp/feed", "../escape.zip"));
    assert.isNull(resolveLocalFeedFilePath("/tmp/feed", "nested/file.zip"));
    assert.isNull(resolveLocalFeedFilePath("/tmp/feed", ""));
  });

  it("selects arm64 on Apple Silicon Rosetta translation and falls back to universal", () => {
    const manifest = parseLocalMacUpdateManifest(
      JSON.stringify({
        version: "0.1.9-local.20261121.2",
        files: [
          {
            arch: "x64",
            fileName: "T3-Code-x64.zip",
            sha256: "a".repeat(64),
          },
          {
            arch: "arm64",
            fileName: "T3-Code-arm64.zip",
            sha256: "b".repeat(64),
          },
        ],
      }),
    );

    assert.equal(selectLocalUpdateFile(manifest, "x64", true)?.fileName, "T3-Code-arm64.zip");
    assert.equal(selectLocalUpdateFile(manifest, "x64", false)?.fileName, "T3-Code-x64.zip");
  });

  it("checks, verifies SHA-256, extracts, and spawns the atomic swap helper", async () => {
    const tempRoot = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-local-updater-"));
    try {
      const feedDir = NodePath.join(tempRoot, "feed");
      const appsDir = NodePath.join(tempRoot, "Applications");
      const fakeExecPath = NodePath.join(
        appsDir,
        "T3 Code (Beta) 3.app",
        "Contents",
        "MacOS",
        "T3 Code (Beta)",
      );
      await NodeFSP.mkdir(feedDir, { recursive: true });
      await NodeFSP.mkdir(NodePath.dirname(fakeExecPath), { recursive: true });

      const zipName = "T3-Code-0.1.9-local.20261121.2-arm64.zip";
      const zipPath = NodePath.join(feedDir, zipName);
      const zipBytes = Buffer.from("fake-zip-archive-payload");
      await NodeFSP.writeFile(zipPath, zipBytes);
      const sha256 = NodeCrypto.createHash("sha256").update(zipBytes).digest("hex");

      const spawnedCalls: Array<{
        readonly pid: number;
        readonly targetAppPath: string;
        readonly stagedAppPath: string;
        readonly stagingDir: string;
        readonly logFilePath: string;
      }> = [];
      let quitCount = 0;

      const updater = createLocalMacUpdater({
        feedDir,
        getCurrentVersion: () => "0.1.9-local.20261121.1",
        getExecPath: () => fakeExecPath,
        getProcessArch: () => "arm64",
        isRunningUnderArm64Translation: () => false,
        quitApp: () => {
          quitCount += 1;
        },
        extractZip: async (_sourceZip, destDir) => {
          const plistDir = NodePath.join(destDir, "T3 Code (Beta).app", "Contents");
          await NodeFSP.mkdir(plistDir, { recursive: true });
          await NodeFSP.writeFile(NodePath.join(plistDir, "Info.plist"), "<plist/>");
        },
        spawnSwapHelper: (args) => {
          spawnedCalls.push({
            pid: args.pid,
            targetAppPath: args.targetAppPath,
            stagedAppPath: args.stagedAppPath,
            stagingDir: args.stagingDir,
            logFilePath: args.logFilePath,
          });
        },
      });

      const events: Array<{ readonly event: string; readonly payload: unknown }> = [];
      for (const name of [
        "checking-for-update",
        "update-available",
        "update-not-available",
        "download-progress",
        "update-downloaded",
      ]) {
        updater.on(name, (payload) => {
          events.push({ event: name, payload });
        });
      }

      // Missing manifest cleanly reports up-to-date.
      await updater.checkForUpdates();
      assert.equal(events.at(-1)?.event, "update-not-available");

      // Write a newer manifest.
      await NodeFSP.writeFile(
        NodePath.join(feedDir, LOCAL_MAC_UPDATE_MANIFEST_FILE),
        JSON.stringify({
          version: "0.1.9-local.20261121.2",
          releaseDate: "2026-11-21T14:00:00.000Z",
          releaseNotes: "- Test note",
          files: [{ arch: "arm64", fileName: zipName, sha256, size: zipBytes.length }],
        }),
      );

      await updater.checkForUpdates();
      assert.equal(events.at(-1)?.event, "update-available");
      assert.equal(
        (events.at(-1)?.payload as { version?: string } | undefined)?.version,
        "0.1.9-local.20261121.2",
      );

      await updater.downloadUpdate();
      assert.equal(events.at(-1)?.event, "update-downloaded");

      updater.quitAndInstall();
      assert.equal(quitCount, 1);
      assert.equal(spawnedCalls.length, 1);
      assert.equal(spawnedCalls[0]?.targetAppPath, NodePath.join(appsDir, "T3 Code (Beta) 3.app"));
      assert.isTrue(spawnedCalls[0]?.stagedAppPath.endsWith("T3 Code (Beta).app"));
      assert.include(buildMacAppSwapHelperScript(), 'mv "$STAGED_APP" "$TARGET_APP"');
    } finally {
      await NodeFSP.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("rejects tampered update archives before staging", async () => {
    const tempRoot = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-local-updater-bad-"));
    try {
      const feedDir = NodePath.join(tempRoot, "feed");
      await NodeFSP.mkdir(feedDir, { recursive: true });
      const zipName = "T3-Code-0.1.9-local.20261121.2-arm64.zip";
      await NodeFSP.writeFile(NodePath.join(feedDir, zipName), Buffer.from("actual-bytes"));
      await NodeFSP.writeFile(
        NodePath.join(feedDir, LOCAL_MAC_UPDATE_MANIFEST_FILE),
        JSON.stringify({
          version: "0.1.9-local.20261121.2",
          files: [{ arch: "arm64", fileName: zipName, sha256: "0".repeat(64) }],
        }),
      );

      const updater = createLocalMacUpdater({
        feedDir,
        getCurrentVersion: () => "0.1.9-local.20261121.1",
        getExecPath: () => "/Applications/T3 Code (Beta) 3.app/Contents/MacOS/T3 Code (Beta)",
        getProcessArch: () => "arm64",
        isRunningUnderArm64Translation: () => false,
        quitApp: () => undefined,
      });

      await updater.checkForUpdates();
      let errorMessage = "";
      try {
        await updater.downloadUpdate();
      } catch (error) {
        errorMessage = error instanceof Error ? error.message : String(error);
      }
      assert.include(errorMessage, "Checksum mismatch");
    } finally {
      await NodeFSP.rm(tempRoot, { recursive: true, force: true });
    }
  });
});

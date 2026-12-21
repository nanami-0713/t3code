import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { assert, describe, it } from "@effect/vitest";

import {
  parseAppUpdateReleaseBaseUrl,
  readAppUpdateReleaseBaseUrl,
  resolveDesktopSshCliRunner,
} from "./DesktopSshEnvironment.ts";

describe("DesktopSshEnvironment release mirror helpers", () => {
  it("parses releaseBaseUrl from app-update.yml", () => {
    assert.equal(
      parseAppUpdateReleaseBaseUrl(
        "provider: local-dir\ndir: ~/.t3/local-updates\nreleaseBaseUrl: https://github.com/nanami-0713/t3code/releases/download\n",
      ),
      "https://github.com/nanami-0713/t3code/releases/download",
    );
    assert.equal(
      parseAppUpdateReleaseBaseUrl('releaseBaseUrl: "https://mirror.example.test/releases"\n'),
      "https://mirror.example.test/releases",
    );
    assert.equal(
      parseAppUpdateReleaseBaseUrl("provider: local-dir\ndir: ~/.t3/local-updates\n"),
      undefined,
    );
  });

  it("prioritizes env releaseBaseUrl over app-update.yml while keeping dev entry path intact", () => {
    assert.deepEqual(
      resolveDesktopSshCliRunner({
        isDevelopment: true,
        devRemoteT3ServerEntryPath: Option.some("/srv/t3/bin.mjs"),
        appVersion: "0.1.9-local.20261221.1",
        nodeEngineRange: "26.13.1",
        configuredReleaseBaseUrl: "https://env.example.test/releases",
        appUpdateReleaseBaseUrl: "https://yml.example.test/releases",
      }),
      {
        nodeScriptPath: "/srv/t3/bin.mjs",
        nodeEngineRange: "26.13.1",
      },
    );

    assert.deepEqual(
      resolveDesktopSshCliRunner({
        isDevelopment: false,
        devRemoteT3ServerEntryPath: Option.none(),
        appVersion: "0.1.9-local.20261221.1",
        nodeEngineRange: "26.13.1",
        configuredReleaseBaseUrl: "https://env.example.test/releases",
        appUpdateReleaseBaseUrl: "https://yml.example.test/releases",
      }),
      {
        archiveVersion: "0.1.9-local.20261221.1",
        releaseBaseUrl: "https://env.example.test/releases",
      },
    );

    assert.deepEqual(
      resolveDesktopSshCliRunner({
        isDevelopment: false,
        devRemoteT3ServerEntryPath: Option.none(),
        appVersion: "0.1.9-local.20261221.1",
        nodeEngineRange: "26.13.1",
        appUpdateReleaseBaseUrl: "https://yml.example.test/releases",
      }),
      {
        archiveVersion: "0.1.9-local.20261221.1",
        releaseBaseUrl: "https://yml.example.test/releases",
      },
    );

    assert.deepEqual(
      resolveDesktopSshCliRunner({
        isDevelopment: false,
        devRemoteT3ServerEntryPath: Option.none(),
        appVersion: "0.1.9",
        nodeEngineRange: "26.13.1",
      }),
      {
        archiveVersion: "0.1.9",
      },
    );
  });

  it.effect("reads releaseBaseUrl from disk and returns undefined when missing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-app-update-yml-" });
      const filePath = path.join(dir, "app-update.yml");

      assert.equal(yield* readAppUpdateReleaseBaseUrl(filePath), undefined);

      yield* fs.writeFileString(
        filePath,
        "provider: local-dir\ndir: ~/.t3/local-updates\nreleaseBaseUrl: https://github.com/nanami-0713/t3code/releases/download\n",
      );
      assert.equal(
        yield* readAppUpdateReleaseBaseUrl(filePath),
        "https://github.com/nanami-0713/t3code/releases/download",
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

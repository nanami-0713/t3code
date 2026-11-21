import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import * as Electron from "electron";
import { AppImageUpdater, autoUpdater } from "electron-updater";

import {
  createLocalMacUpdater,
  isLocalDirFeedOptions,
  type LocalDirFeedOptions,
  type LocalMacUpdaterInstance,
} from "../updates/LocalMacUpdater.ts";

type AutoUpdater = typeof autoUpdater;
type SpawnLog = (cmd: string, args?: Array<string>, ...rest: Array<unknown>) => Promise<boolean>;
type ActiveUpdaterDelegate = AutoUpdater | LocalMacUpdaterInstance;

// Electron holds the AppImage runtime's keepalive pipe and some files without O_CLOEXEC; a
// relaunched AppImage inherits them, so old runtimes and FUSE mounts never exit. bash (AppRun
// already needs it; dash cannot close multi-digit fds) closes them before exec'ing the AppImage.
// -p skips BASH_ENV and exported functions in the helper only; the AppImage still receives both.
const CLOSE_INHERITED_FDS_THEN_EXEC =
  'for fd in /proc/self/fd/*; do fd=${fd##*/}; case $fd in *[!0-9]*|[012]) ;; *) eval "exec $fd>&-" ;; esac; done; exec "$@"';

const relaunchWithoutInheritedDescriptors = (updater: AppImageUpdater) => {
  const spawnLog = (AppImageUpdater.prototype as unknown as { spawnLog: SpawnLog }).spawnLog;
  (updater as unknown as { spawnLog: SpawnLog }).spawnLog = function (cmd, args = [], ...rest) {
    return spawnLog.call(
      this,
      "bash",
      ["-p", "-c", CLOSE_INHERITED_FDS_THEN_EXEC, cmd, cmd, ...args],
      ...rest,
    );
  };
};

export type ElectronUpdaterFeedUrl = Parameters<AutoUpdater["setFeedURL"]>[0] | LocalDirFeedOptions;

export class ElectronUpdaterCheckForUpdatesError extends Schema.TaggedError<ElectronUpdaterCheckForUpdatesError>()(
  "ElectronUpdaterCheckForUpdatesError",
  {
    channel: Schema.NullOr(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Electron updater failed to check for updates on channel ${this.channel ?? "default"}.`;
  }
}

export class ElectronUpdaterDownloadUpdateError extends Schema.TaggedError<ElectronUpdaterDownloadUpdateError>()(
  "ElectronUpdaterDownloadUpdateError",
  {
    channel: Schema.NullOr(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Electron updater failed to download the update on channel ${this.channel ?? "default"}.`;
  }
}

export class ElectronUpdaterQuitAndInstallError extends Schema.TaggedError<ElectronUpdaterQuitAndInstallError>()(
  "ElectronUpdaterQuitAndInstallError",
  {
    channel: Schema.NullOr(Schema.String),
    isSilent: Schema.Boolean,
    isForceRunAfter: Schema.Boolean,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Electron updater failed to quit and install the update on channel ${this.channel ?? "default"} (silent: ${this.isSilent}, force run after: ${this.isForceRunAfter}).`;
  }
}

export const ElectronUpdaterError = Schema.Union([
  ElectronUpdaterCheckForUpdatesError,
  ElectronUpdaterDownloadUpdateError,
  ElectronUpdaterQuitAndInstallError,
]);
export type ElectronUpdaterError = typeof ElectronUpdaterError.Type;

export class ElectronUpdater extends Context.Service<
  ElectronUpdater,
  {
    readonly setFeedURL: (options: ElectronUpdaterFeedUrl) => Effect.Effect<void>;
    readonly setAutoDownload: (value: boolean) => Effect.Effect<void>;
    readonly setAutoInstallOnAppQuit: (value: boolean) => Effect.Effect<void>;
    readonly setChannel: (channel: string) => Effect.Effect<void>;
    readonly setAllowPrerelease: (value: boolean) => Effect.Effect<void>;
    readonly allowDowngrade: Effect.Effect<boolean>;
    readonly setAllowDowngrade: (value: boolean) => Effect.Effect<void>;
    readonly setFullChangelog: (value: boolean) => Effect.Effect<void>;
    readonly setDisableDifferentialDownload: (value: boolean) => Effect.Effect<void>;
    readonly checkForUpdates: Effect.Effect<void, ElectronUpdaterCheckForUpdatesError>;
    readonly downloadUpdate: Effect.Effect<void, ElectronUpdaterDownloadUpdateError>;
    readonly quitAndInstall: (options: {
      readonly isSilent: boolean;
      readonly isForceRunAfter: boolean;
    }) => Effect.Effect<void, ElectronUpdaterQuitAndInstallError>;
    readonly on: <Args extends ReadonlyArray<unknown>>(
      eventName: string,
      listener: (...args: Args) => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("@t3tools/desktop/electron/ElectronUpdater") {}

let activeUpdater: ActiveUpdaterDelegate | null = null;
const registeredListeners = new Map<string, Set<(...args: Array<unknown>) => void>>();

const getActiveUpdater = (): ActiveUpdaterDelegate => (activeUpdater ??= autoUpdater);

const attachListenerTo = (
  target: ActiveUpdaterDelegate,
  eventName: string,
  listener: (...args: Array<unknown>) => void,
) => {
  (
    target as unknown as {
      on: (eventName: string, listener: (...args: Array<unknown>) => void) => void;
    }
  ).on(eventName, listener);
};

const detachListenerFrom = (
  target: ActiveUpdaterDelegate,
  eventName: string,
  listener: (...args: Array<unknown>) => void,
) => {
  (
    target as unknown as {
      removeListener: (eventName: string, listener: (...args: Array<unknown>) => void) => void;
    }
  ).removeListener(eventName, listener);
};

const switchActiveUpdater = (nextUpdater: ActiveUpdaterDelegate) => {
  if (activeUpdater === nextUpdater) return;
  for (const [eventName, listeners] of registeredListeners) {
    for (const listener of listeners) {
      if (activeUpdater !== null) {
        detachListenerFrom(activeUpdater, eventName, listener);
      }
      attachListenerTo(nextUpdater, eventName, listener);
    }
  }
  activeUpdater = nextUpdater;
};

/** @public */
export const make = ElectronUpdater.of({
  setFeedURL: Effect.fn("ElectronUpdater.setFeedURL")(function* (options) {
    const platform = yield* HostProcess.Platform;
    const processArch = yield* HostProcess.Architecture;
    const execPath = yield* HostProcess.ExecutablePath;
    if (isLocalDirFeedOptions(options) && platform === "darwin") {
      const localUpdater = createLocalMacUpdater({
        feedDir: options.dir,
        getCurrentVersion: () => Electron.app.getVersion(),
        getExecPath: () => execPath,
        getProcessArch: () => processArch,
        isRunningUnderArm64Translation: () => Electron.app.runningUnderARM64Translation === true,
        quitApp: () => Electron.app.quit(),
      });
      switchActiveUpdater(localUpdater);
      return;
    }
    switchActiveUpdater(autoUpdater);
    autoUpdater.setFeedURL(options as Parameters<AutoUpdater["setFeedURL"]>[0]);
  }),
  setAutoDownload: Effect.fn("ElectronUpdater.setAutoDownload")(function (value) {
    return Effect.suspend(() => {
      getActiveUpdater().autoDownload = value;
      return Effect.void;
    });
  }),
  setAutoInstallOnAppQuit: Effect.fn("ElectronUpdater.setAutoInstallOnAppQuit")(function (value) {
    return Effect.suspend(() => {
      getActiveUpdater().autoInstallOnAppQuit = value;
      return Effect.void;
    });
  }),
  setChannel: Effect.fn("ElectronUpdater.setChannel")(function (channel) {
    return Effect.suspend(() => {
      getActiveUpdater().channel = channel;
      return Effect.void;
    });
  }),
  setAllowPrerelease: Effect.fn("ElectronUpdater.setAllowPrerelease")(function (value) {
    return Effect.suspend(() => {
      getActiveUpdater().allowPrerelease = value;
      return Effect.void;
    });
  }),
  allowDowngrade: Effect.sync(() => getActiveUpdater().allowDowngrade),
  setAllowDowngrade: Effect.fn("ElectronUpdater.setAllowDowngrade")(function (value) {
    return Effect.suspend(() => {
      getActiveUpdater().allowDowngrade = value;
      return Effect.void;
    });
  }),
  setFullChangelog: Effect.fn("ElectronUpdater.setFullChangelog")(function (value) {
    return Effect.suspend(() => {
      getActiveUpdater().fullChangelog = value;
      return Effect.void;
    });
  }),
  setDisableDifferentialDownload: Effect.fn("ElectronUpdater.setDisableDifferentialDownload")(
    function (value) {
      return Effect.suspend(() => {
        getActiveUpdater().disableDifferentialDownload = value;
        return Effect.void;
      });
    },
  ),
  checkForUpdates: Effect.suspend(() => {
    const target = getActiveUpdater();
    const channel = target.channel;
    return Effect.tryPromise({
      try: async () => {
        await target.checkForUpdates();
      },
      catch: (cause) => new ElectronUpdaterCheckForUpdatesError({ channel, cause }),
    });
  }),
  downloadUpdate: Effect.suspend(() => {
    const target = getActiveUpdater();
    const channel = target.channel;
    return Effect.tryPromise({
      try: async () => {
        await target.downloadUpdate();
      },
      catch: (cause) => new ElectronUpdaterDownloadUpdateError({ channel, cause }),
    });
  }),
  quitAndInstall: Effect.fn("ElectronUpdater.quitAndInstall")(function ({
    isSilent,
    isForceRunAfter,
  }) {
    return Effect.suspend(() => {
      const target = getActiveUpdater();
      const channel = target.channel;
      if (target instanceof AppImageUpdater) {
        relaunchWithoutInheritedDescriptors(target);
      }
      return Effect.try({
        try: () => target.quitAndInstall(isSilent, isForceRunAfter),
        catch: (cause) =>
          new ElectronUpdaterQuitAndInstallError({
            channel,
            isSilent,
            isForceRunAfter,
            cause,
          }),
      });
    });
  }),
  on: Effect.fn("ElectronUpdater.on")(function (eventName, listener) {
    const untypedListener = listener as unknown as (...args: Array<unknown>) => void;
    return Effect.acquireRelease(
      Effect.sync(() => {
        const listeners = registeredListeners.get(eventName) ?? new Set();
        listeners.add(untypedListener);
        registeredListeners.set(eventName, listeners);
        attachListenerTo(getActiveUpdater(), eventName, untypedListener);
      }),
      () =>
        Effect.sync(() => {
          const listeners = registeredListeners.get(eventName);
          listeners?.delete(untypedListener);
          if (listeners && listeners.size === 0) {
            registeredListeners.delete(eventName);
          }
          if (activeUpdater !== null) {
            detachListenerFrom(activeUpdater, eventName, untypedListener);
          }
        }),
    ).pipe(Effect.asVoid);
  }),
});

export const layer = Layer.succeed(ElectronUpdater, make);

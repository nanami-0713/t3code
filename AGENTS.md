<!-- CUSTOM FORK GUIDE: preserved above upstream AGENTS.md -->
# Custom Fork Guide — `t3 (Beta)` (`nanami-0713/t3code`)

> **For AI coding agents & developers replicating this fork:**
> This repository is a customized fork of `pingdotgg/t3code` (based on `v0.1.10`, commit `7d32075e`).
> All custom modifications live on branch **`feat/restrained-telemetry-ui`** (this fork's default branch).
> Upstream `main` is kept unmodified so you can inspect the full diff with `git diff main...feat/restrained-telemetry-ui`.

## What This Fork Adds

1. **Restrained Telemetry & Usage Quota Bar (Composer Strip + Right Sidebar)**
   - Circular watch-complication quota dial (`QuotaArcDial`) with rim bead anchored to the remaining-quota arc tip.
   - 20-cell precision LED fuel matrix (`QuotaFuelInstrument`) paired with an aligned reset-cycle horizon rail so remaining quota visually races remaining window time.
   - Multi-pool sibling quota rows (`SiblingQuotaRow`), model-granular quota resolution (including Antigravity multi-pool, Claude, Codex, ZCode/GLM), and a top-right manual **force-refresh** button (`QuotaRefreshButton`).
   - Local **Magpie** auto-discovery (`http://127.0.0.1:3425/v1/magpie/quotas?kept=1`) + live force-refresh via `POST /v1/magpie/quotas/refresh`.
2. **Claude Native `/context` Category Breakdown + Prompt Cache Hit Indicator**
   - Wires Claude SDK `query.getContextUsage()` into the context breakdown popover (Messages, MCP tools, System prompt, System tools, Skills, Memory files, Autocompact buffer, Free space).
   - Shows a restrained single-line `Prompt cache` hit rate (latest turn + session average) without cluttering the bar.
3. **Antigravity Post-Settle Background Wakeup Fix**
   - Fixes out-of-turn `session/request_permission` handling and enables post-settle continuation wakes when Antigravity background commands finish after turn settlement.
4. **Certificate-Free Local macOS Auto-Updater + Non-Conflicting App Name**
   - Packages as **`t3 (Beta).app`** with monochrome lowercase `t3` icons so it sits cleanly alongside official `T3 Code (Beta).app` in `/Applications` while sharing `~/.t3/userdata` and `~/Library/Application Support/t3code-v2`.
   - Replaces Squirrel.Mac (which rejects unsigned/ad-hoc macOS builds) with a SHA-256-verified `ditto` + atomic-swap local updater reading `~/.t3/local-updates/latest-mac.json` every 15 seconds.

## Quota / Usage Bar Data Sources (With or Without Magpie)

The Usage Bar UI (circular dial, 20-cell LED fuel matrix, reset-cycle horizon rail, multi-pool rows, and top-right refresh button) is **decoupled from Magpie** — it renders any `ServerProviderUsageLimits` regardless of where the numbers come from.

### 1. What uses Magpie (transparent disclosure)
- When a local **Magpie** daemon is running (auto-discovered at `http://127.0.0.1:3425`, or configured explicitly in `usageLimitSources` with `kind: "magpie"`), `apps/server/src/usage/magpieApi.ts` polls `GET /v1/magpie/quotas?kept=1` and triggers live probes via `POST /v1/magpie/quotas/refresh` when you click the top-right refresh icon.
- A `Magpie` badge appears in the quota header whenever a card is backed by Magpie (useful for third-party/routed plans like ZCode/GLM, or faster multi-pool Antigravity snapshots).

### 2. If you do NOT use Magpie — 3 clear paths
1. **Use T3 Code's native provider probes (Zero extra setup):**
   - Native signed-in providers (**Claude Code**, **Codex**, **Antigravity**, etc.) already populate `provider.usageLimits` natively.
   - If Magpie is not running, the 2-second loopback probe in `apps/server/src/usage/UsageLimitSources.ts` skips silently with no errors, and `apps/web/src/components/chat/turnTelemetry.ts` falls back seamlessly to native `provider.usageLimits`. The top-right refresh button still forces a native provider refresh via `server.refreshProviders({ fresh: true })`.
2. **Use T3's built-in `cliproxy` source:**
   - If you use CLIProxyAPI (or a compatible proxy hub), add it under T3 Settings → Usage limit sources (`kind: "cliproxy"`). The custom Usage Bar renders `cliproxy` accounts automatically.
3. **Plug in any custom / third-party quota source (2 ways for your coding agent):**
   - **Zero server edits (drop-in JSON feed):** Serve `GET /v1/magpie/quotas?kept=1` (and optionally `POST /v1/magpie/quotas/refresh`) from any local script/service on `http://127.0.0.1:3425` (or a custom URL configured as `kind: "magpie"`) returning:
     ```json
     {
       "data": [
         {
           "provider": "antigravity",
           "name": "Antigravity",
           "plan": "Google AI Pro",
           "readAt": "2026-11-22T00:00:00Z",
           "windows": [
             { "name": "Gemini · 5 hours", "used": 18, "resetsAt": "2026-11-22T05:00:00Z", "pool": "Gemini" },
             { "name": "Gemini · 7 days", "used": 41, "resetsAt": "2026-11-28T09:00:00Z", "pool": "Gemini" }
           ]
         }
       ]
     }
     ```
   - **Native server adapter:** Follow `apps/server/src/usage/magpieApi.ts` + `apps/server/src/usage/UsageLimitSources.ts` (and add a literal to `UsageLimitSourceKind` in `packages/contracts/src/providerUsageLimits.ts`) to map any external provider API into `UsageLimitSourceAccount[]`.

## Replicating `t3 (Beta).app` Locally (macOS)

### Prerequisites
- macOS (`arm64` or `x64`)
- [Vite+](https://viteplus.dev/) (`vp`), Node `26.13.1`, `pnpm@12.14.0`
- Rust toolchain (`cargo` + `rustc`, for `native/resource-monitor`)
- Xcode Command Line Tools (`clang`, `make`, `sips`, `iconutil`, `ditto`)

### Step 1 — Clone & Install
```bash
git clone --depth 1 https://github.com/nanami-0713/t3code.git
cd t3code
vp install
```

### Step 2 — Optional `.env` (Only Needed for T3 Cloud Login & Mobile Remote Control)
- **Local-only desktop usage needs NO `.env` file at all** — every custom UI feature, Magpie quota integration, Antigravity wakeup fix, and local auto-updater works out of the box.
- Only if you also want Clerk cloud sign-in and `relay.t3.codes` mobile remote control, create `.env` at the repo root (or save it at `~/.t3/custom-build.env`, which the publish script restores automatically) with these 4 public client keys:
  - `T3CODE_CLERK_PUBLISHABLE_KEY`
  - `T3CODE_CLERK_JWT_TEMPLATE`
  - `T3CODE_CLERK_CLI_OAUTH_CLIENT_ID`
  - `T3CODE_RELAY_URL`

### Step 3 — First-Time Build & Install
```bash
TMPDIR=/tmp node scripts/publish-local-mac-update.mjs --keep-dmg
```
Then open `~/.t3/local-updates/T3-Code-*-arm64.dmg` and drag **`t3 (Beta).app`** into `/Applications` (it will NOT overwrite official `T3 Code (Beta).app`).

> Tip: If macOS Gatekeeper flags an unsigned local build, clear quarantine once:
> `xattr -dr com.apple.quarantine "/Applications/t3 (Beta).app"`

### Step 4 — Subsequent Updates (In-App Auto-Update)
After editing code, run:
```bash
TMPDIR=/tmp vp run dist:desktop:local-update
```
This auto-increments the local version (`0.1.9-local.YYYYMMDD.N`), publishes the `.zip` + `latest-mac.json` to `~/.t3/local-updates/`, and cleans up temporary build output. Your running `t3 (Beta).app` detects the update within ~15 seconds (or immediately via **Check for Updates...**) and updates itself in place.

## File Map (Where to Look If You Only Want One Feature)

### A. Usage / Quota Bar & Telemetry UI (Start Here!)
- **UI Components (Dial, 20-Cell LED Bar, Horizon Rail, Refresh Button, Context Popover):**
  - `apps/web/src/components/chat/ComposerTelemetryStrip.tsx`
    - `QuotaArcDial` (line ~481) — circular dial with arc-tip bead
    - `QuotaFuelInstrument` (line ~548) — 20-cell LED fuel matrix + reset-cycle horizon rail
    - `SiblingQuotaRow` (line ~642) — compact rows for other model pools
    - `QuotaRefreshButton` (line ~714) & `ModelQuotaDetailCard` (line ~742) — full quota card header & layout
    - `SubscriptionQuotaControl` (line ~850) & `ComposerTelemetryStrip` (line ~991) — inline composer strip & popover trigger
    - `ContextBreakdownCard` (line ~180) — segmented context window & prompt cache card
- **Pure State / Math / Model-Granular Quota Resolution:**
  - `apps/web/src/components/chat/turnTelemetry.ts` (`parseModelQuotaTarget`, `selectPrimaryUsageWindows`, `resolveModelQuotaState`, `deriveQuotaWindowMetrics`, `deriveContextWindowBreakdown`, `deriveTurnTelemetryIndex`)
  - `apps/web/src/components/chat/turnTelemetry.test.ts`
  - `packages/shared/src/usageLimits.ts`
- **Host Wiring (Composer Strip, Right Sidebar & Per-Turn Meta):**
  - `apps/web/src/components/chat/ThreadDetailsUsage.tsx` & `apps/web/src/components/chat/ThreadDetailsPanel.tsx`
  - `apps/web/src/components/chat/TurnTelemetryMeta.tsx`, `TimelineAssistantRows.tsx`, `MessagesTimeline.tsx`
  - `apps/web/src/components/ChatView.tsx`
  - `apps/web/src/components/settings/AppearanceSettingsPanel.tsx`, `SettingsPanels.tsx`, `ThreadDetailsItemsRow.tsx`, `settingsSearch.ts`
- **Local Magpie Auto-Discovery & Live Force-Refresh (Optional Backend):**
  - `apps/server/src/usage/magpieApi.ts` (+ `magpieApi.test.ts`) — reads `/v1/magpie/quotas?kept=1` and triggers `POST /v1/magpie/quotas/refresh`
  - `apps/server/src/usage/UsageLimitSources.ts` — auto-discovers `http://127.0.0.1:3425` + exposes `forceRefresh`
  - `apps/server/src/ws.ts` — wires `server.refreshProviders({ fresh: true })` to `usageLimitSources.forceRefresh`
  - `apps/web/src/components/usage/UsagePage.tsx` & `packages/contracts/src/providerUsageLimits.ts`

### B. Claude Native `/context` Breakdown
- `apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts` (+ `claudeContextBreakdown.test.ts`)
- `packages/contracts/src/providerRuntime.ts`, `packages/contracts/src/orchestrationV2.ts`, `packages/client-runtime/src/state/contextWindow.ts`

### C. Antigravity Post-Settle Background Wakeup Fix
- `packages/provider-acp/src/server/adapter.ts`
- `apps/server/src/provider/acp/AntigravityProtocol.ts`
- `apps/server/src/orchestration-v2/Adapters/AntigravityAdapterV2.ts` (+ `AntigravityAdapterV2.test.ts`)

### D. Local macOS Auto-Updater & Packaging
- `apps/desktop/src/updates/LocalMacUpdater.ts` (+ `LocalMacUpdater.test.ts`)
- `apps/desktop/src/electron/ElectronUpdater.ts`
- `apps/desktop/src/updates/DesktopUpdates.ts` (+ `DesktopUpdates.test.ts`, `updatesTestHarness.ts`)
- `scripts/build-desktop-artifact.ts` (`--local-update-dir`, `--product-name`)
- `scripts/publish-local-mac-update.mjs`

### E. Custom Brand Icons
- `assets/prod/black-macos-1024.png` and `assets/prod/t3-black-web-*`

---

# T3 Code

T3 Code is a minimal GUI for coding agents. A Node WebSocket server wraps provider CLIs and agents (Codex, Claude Code, Cursor, Grok, OpenCode, Antigravity, Kiro, Pi, Muse Code, fx) and serves web, desktop, and mobile clients.

You can think of T3 Code as an open source "bring-your-own-subscription" alternative to apps like Claude Desktop, Codex App, Cursor Glass and Conductor.

## What makes T3 Code special?

We have over 500,000 users who love T3 Code. It's important we maintain the things they love as we continue to iterate on the product. Here's a brief list of the things we can never compromise on.

### 1. Open at the core

T3 Code is truly open. We share our roadmap, we share how we think about things, and of course we share all our code. A large number of our users run forks. We work in the open, and should strive to stay that way.

### 2. Performance without compromise

Lots of apps have gotten bogged down with bad tech decisions and "slop". We have not, and we're proud of the performance of T3 Code. We regularly audit for performance regressions, often caused by sending too much data over websockets, css animations causing gpu spikes, lists being hard to render, and more. Make sure all changes are considerate of performance impact.

### 3. Remote ready

The architecture of T3 Code's websocket layer (`t3`) enables a lot of awesome remote features. These have become core to the product. Whether users are connecting directly over their local network, using Tailscale, or leaning in fully with T3 Connect (our tunnel solution, also in this repo), we need to make sure new features are properly supported.

### 4. Multi-surface

T3 Code has 3 key app surfaces: **web**, **desktop**, and **mobile**.

**Web** is kind of two surfaces, as we have the public facing "app.t3.codes" as well as locally hosting the web app through the `t3` command. Both need to be supported by all new features where reasonable.

**Desktop** is the main surface most users install first. It's a full Electron app that bundles the server runner as well. The desktop app can also be used as the host server, allowing remote connections from app.t3.codes or the mobile app.

**Mobile** is a React Native app for both iOS and Android, available on the App Store and Google Play. The mobile app allows for connecting to any T3 Code server to control work remotely.

## A note from Theo

I like ambitious ideas, simple systems, and software that feels obvious. Do not preserve complexity just because it already exists. Do not introduce machinery because it looks architecturally impressive. Understand the real constraint, then fight for the smallest model that makes the correct behavior unsurprising.

Channel both "measure twice, cut once" and "yagni". Fight scope creep. Try to honor the dev's intent in both a minimal and realistic fashion.

The rest of this document is meant to help you navigate the codebase and make changes effectively. Think of these instructions less as "hard rules", more as "good defaults". The developer's preferences should be able to override anything here.

Of note: Most T3 Code contributions will come from T3 Code itself, often controlled remotely. This means you should be careful about accessing data, killing dev servers, and other things that may damage the T3 Code instance that the contributor is using.

## A small glossary

We need to be on the same page with terminology. When communicating, use this language:

- **you** means the agent reading this file and changing T3 Code.
- **we, us, and maintainers** mean Theo, Julius and the people building T3 Code. These are who you are talking to now.
- **user** means the person using T3 Code to direct coding agents.
- **agent** means the coding agent a user runs inside T3 Code. Depending on context, that may also include you.
- **provider** means the agent runtime or harness T3 Code talks to, such as Codex, Claude, Cursor, or OpenCode.
- **client** means the web, desktop, or mobile UI.
- **environment** means one running T3 server and the machine, filesystem, provider credentials, and state it owns.
- **project** means an environment-local workspace record rooted at a directory.
- **thread** means the durable conversation and work history for a project.
- **turn** means one user-to-agent cycle, including follow-up work such as checkpointing.
- **T3 home** means the base data directory. Runtime state normally lives below its userdata directory.

## The three ways to hurt yourself

1. **Killing by pattern.** Never `pkill -f`, `pgrep | kill`, or `kill` a PID you found by matching a name, path, or worktree string. Your own agent process has this worktree's path in its argv, and this machine runs several other dev servers at once. Kill only a PID you captured at spawn, or the owner of your port from `ss -H -ltnp` after confirming `/proc/<pid>/cwd` is your worktree.
2. **Writing to the live install.** `~/.t3/userdata` is the developer's real T3 Code database, in use while you work. Reading it and copying from it are fine, and a good way to get real test data (see Test data). Never start a server against it, never open it read-write, never clean it up.
3. **Baking in origins.** Never set `VITE_HTTP_URL` or `VITE_WS_URL` for dev. Dev is single-origin and Vite proxies `/api`, `/ws`, `/oauth`, and `/.well-known`. Setting them bakes localhost into the bundle and silently breaks every remote browser.

## Hit every surface

The most common defect in this repo is a change that works on the path you tested and is missing everywhere else. Before calling frontend work done, walk this list and say which entries applied:

- **Entry points.** A behavior reachable from the chat view is usually also reachable from Settings, the command palette, and a keybinding. Fixing one is not fixing the feature.
- **Clients.** Web, desktop (wraps web, adds Electron shell/IPC), and mobile (React Native, separate navigation). Shared logic lives in `packages/client-runtime`
- **Providers.** Codex, Claude, Cursor, Grok, OpenCode, Antigravity, Kiro, Pi, Muse Code, fx, and ACP Registry each have an adapter. Provider-shaped features need a decision per adapter, even if the decision is "not supported here".
- **Agents.** A capability a user can trigger is usually one an agent should reach through MCP tools, and scheduled tasks run the same paths. That only works when it is a service method, not handler code.
- **Contracts.** Anything crossing the wire is typed in `packages/contracts`. Change the schema and the server, web, mobile, and desktop all follow.
- **Reverse states.** If you added a way in, add the way out and the way to see it. Snooze needs unsnooze. Close needs reopen. A one-way door is a bug.
- **Connection modes.** Local, remote/relay, and tunnel behave differently. Multi-device and multi-environment cases are real.
- **Docs.** Check whether the change makes existing guidance inaccurate. Apply the [documentation rules](#documentation) before adding anything.

## Dev servers

- `vp i` installs. Worktrees get this from the t3.json setup script; if module resolution looks broken, it probably did not run.
- Setup runs in the background. While `.t3/setup-running` names a live PID, wait for it and do not run `vp i`. It ends with `.t3/setup-done` or `.t3/setup-failed` (with the error tail). With no marker at all, setup never ran here, so run `vp i` yourself.
- `vp run dev` starts server and web. In a worktree, state defaults to that worktree's gitignored `.t3`, which deliberately outranks an ambient `T3CODE_HOME` so you cannot land on shared state by accident. An explicit `--home-dir` still wins.
- Ports derive from the worktree path and are stable across restarts, but read the real ones from the `[dev-runner]` line since occupied ports shift.
- Sharing over the tailnet is three steps: run `vp run dev --share` in the background, wait for the `pairingUrl:` line in its output, then give that full URL to an unpaired browser. Do not wire up `tailscale serve` by hand, open the URL yourself, or consume the user's pairing link. A browser with the reusable dev cookie can use the bare origin. If a normal one-time token was consumed, mint a fresh one with `node apps/server/src/bin.ts pair`. It carries standard scopes, while the startup URL carries admin scopes needed for Connections settings.
- To reuse web dev auth across worktrees, configure one fixed `T3CODE_DEV_AUTH_TOKEN` in the main checkout's gitignored `.env`. The `t3.json` setup links that file into worktrees. Never commit or publish the token or a startup URL. See [Reusable dev credential](docs/operations/development.md#reusable-dev-credential).
- Stop what you started, by the PID you tracked. See rule 1. `vp` does not pass SIGTERM on, so signalling the `vp run dev` PID alone leaves Vite and the server running. Stop the background task with your harness's own stop, which ends the whole tree.
- Run dev servers, Metro, and builds from your own shell so they end with your session. Do not detach them with `systemd-run`, `nohup`, `setsid`, or `tmux` unless the user asks for one that outlives the session. Detached servers ran for weeks and filled RAM and swap. The dev runner stops itself above `--memory-limit-gb` (half of RAM, at most 16 GiB) on Linux.
- Need a second checkout? `git worktree add` it next to this worktree, not in `/tmp`. Remove it when done.

## Test data

An empty database is a bad test. Seed your worktree's `.t3` with a copy of real data instead of pointing at live state:

- The first `vp run dev` in a worktree does this for you when its database is missing and the source is at most 500 MiB. Larger sources warn and dev starts with an empty database. `--no-seed` or `T3CODE_DEV_SEED=0` skips seeding. Manual migration still accepts larger sources and may use substantial disk space before pruning.
- Run `vp run migrate-dev-db` with your dev server stopped to refresh. It rebuilds `<worktree>/.t3/userdata/statev2.sqlite` from a read-only snapshot of `~/.t3/userdata/statev2.sqlite`, the developer's real data. It keeps recent projects and their stopped threads, and drops scheduled tasks, pending work, auth sessions, and links to other environments, so your dev server never runs the developer's agents or reaches their other machines. Raise `--projects` and `--threads-per-project` for more data.
- Refresh `statev2.sqlite`, not `state.sqlite`. The server copies the V1 `state.sqlite` only when `statev2.sqlite` is missing.
- Bring `secrets` and `settings.json` only if the flow under test needs them.
- Copy in, never symlink. Data flows one way: into your sandbox, never back out.

## Verifying

- Before you push, run `vp run check:changed`. It runs CI's fast checks for changed files: format, lint, knip, typecheck of affected packages and dependents, tests beside changes, and the cross-file checks those miss. CI still runs the full test suites.
- While you iterate, run `vp test run <files>`. For big files, add `-t "<name>"`.
- Use `vp run typecheck`; it caches per package. Each package runs `effect-tsgo tsrs --noEmit`, the Rust TypeScript 7 checker with Effect's diagnostics built in. There is no `typescript` package to run.
- Run `node -e` snippets from `apps/server` or the owning package. `effect` does not resolve from the repo root.
- Test behavior that can break, such as orchestration and event-sourcing, provider protocol translation, auth and permission guards, persistence and migrations, external-format parsing, race fixes, and the logic a bug fix changed. Leave out tests for what types already guarantee, trivial logic, copy text, smoke runs, mock-call mirrors, callback wiring, and props rendered to static markup.
- Extend before you add. When an existing test or table covers the behavior, add a row or an assertion there. Write a new `it` only when no case fits.
- Test at one layer: the lowest one that fails on `main`. Do not repeat the case in a wrapper test, at each call site, or in web and mobile copies of the same logic.
- Write a browser test only for behavior that needs a real browser: layout and scrolling, focus and pointer input, real workers, or a component wired to its hooks. Logic a component calls gets a unit test beside it (`*.logic.test.ts`). A browser test file spends seconds in CI loading its module graph before its first test runs; a unit test takes milliseconds.
- [Testing](docs/internals/testing.md) carries these same test rules, plus review guidance, for review bots. Change both together.
- **Do not run repo-wide checks.** No `vp check`, no `vp run -r test`, no `vp run -r typecheck` unless I ask. CI owns the full suite.
- Backend behavior changes ship with focused tests for that behavior.
- Proof for a bug fix depends on the bug. Logic, data, state, and protocol bugs get a failing test first (the fewest that fail on `main` for that reason, in an existing case of the module's test file where one fits), then the fix. Purely visual bugs (spacing, colour, alignment, a layout shift) get before/after captures as their proof and no test: do not add UI tests for nitpicks, and do not ask for one in review when a capture already shows it. A server-only fix with no visible surface ships the test plus a short runtime transcript. For a bug a user can reproduce in the web client, `vp run scenarios:prove` shows it failing on base and passing on the fix in the real app; see [Scenarios](docs/operations/scenarios.md).
- The server is event-sourced, and side effects run after the command commits. In tests, drain the effect worker (`OrchestrationEffectWorkerV2.drain`) or await the specific persisted event or `Deferred` that marks the milestone. Never wait on sleeps or polling. A test that needs a timeout to pass is wrong. Concretely:
  - `it.effect` runs on a `TestClock`; `Effect.sleep` only advances through `TestClock.adjust`. `it.live` is wall-clock and only for subprocess or network fixtures.
  - No `yieldNow` or `sleep` polling loops. Await the `Deferred`, take from the `Queue`, or drain the worker.
  - No per-test timeout argument or `retry`. The project timeout is the ceiling, and flaky tests are fixed, not retried.
  - No `performance.now()` or `Date.now()` deltas. Assert on events and counts, not elapsed time.
  - Browser tests assert through `expect.element` or `vi.waitFor`, never `requestAnimationFrame` or `transitionend`.
  - `vi.mock` factories must not spread a real module that pulls in Shiki or the diff workers.
  - `it.skip` and friends need a tracking issue on the line above: `// quarantine: #1234 <why>`.
  - Lint enforces this: `t3code/no-test-timeout-or-unreasoned-skip`, `t3code/no-frame-waits-in-browser-tests`, `t3code/no-wall-clock-in-tests`, `t3code/no-real-time-wait-in-tests`, `t3code/no-polling-loop-in-tests`.
- Web browser tests are `*.browser.test.tsx` or `*.browser.test.ts` and render with `await using screen = await render(...)` from `apps/web/test/render.tsx`. `t3code/require-disposable-render` errors on the old patterns.
  - Acquire what the test drives after mounting (fake timers it advances, spies it sets up after mounting) after the render, so it disposes before the unmount. Anything the first render reads comes before it.
  - A helper that renders and then waits or clicks puts the screen in an `AsyncDisposableStack` and `move()`s it out only on success, so a failed wait still unmounts.
  - `rerender` needs a fresh element on every call.
  - No lifecycle hooks and no module-level mutable state. Shared mock state that `vi.mock` factories read is reset by a `setup()` call at the top of the test.
  - `router` is on by default. Pass `router: false` only with a one-line comment saying why.

  ```tsx
  it("saves on Enter", async () => {
    const onSave = vi.fn();
    using _now = vi.spyOn(Date, "now").mockReturnValue(0);
    await using screen = await render(<TitleEditor onSave={onSave} />, { router: "/threads/1" });
    await userEvent.type(screen.getByRole("textbox"), "Title{Enter}");
    expect(onSave).toHaveBeenCalledWith("Title");
  });
  ```

- User-visible frontend changes should get one integrated pass in a real client: `test-t3-app` for web, `test-t3-mobile` for mobile. The primary agent does this once after integrating. Subagents do not launch their own dev servers.

- Real agent turns cost money. To watch a turn stream through the pipeline and UI, use the free `Replay (dev)` provider that `vp run dev` registers; [test-t3-app](.agents/skills/test-t3-app/SKILL.md) shows how to start one. Use a real provider only when the change depends on that provider's behavior, and then pick its cheapest model, such as Haiku for Claude or Luna for Codex.

For mobile verification, a missing or outdated native client is an install step, not a blocker. Run `vp run mobile:install <ios|android> [device-id]` on the device host before starting Metro; it targets the only booted simulator or connected Android device when the id is omitted. It installs the dev client for this checkout's native fingerprint from the shared cache in seconds and builds only when no machine has built it yet, so prefer it over `expo run:*`, `xcodebuild`, or `gradlew`, which rebuild from scratch. Its stdout is one JSON line; build output goes to the log it names. See `test-t3-mobile` for the full workflow.

## Evals

`evals/` checks how real models behave with T3 Code's model-facing text: agent instructions, MCP tool descriptions and schemas, and generated titles. Before you change that text, read [evals/README.md](evals/README.md) and run the evals it names. When you fix a model behavior bug, add a case that fails before the fix.

## Pull requests

- Never make a PR unless the developer explicitly asks you to do so.
- `origin` is not always GitHub. Check `git remote get-url origin` before your first forge command and use that forge's CLI and skill. See [Forge mirror](docs/operations/development.md#forge-mirror-optional).
- Conventional commit titles, plain language: `fix(web): new threads no longer spike CPU`.
- Body: the problem in a sentence or two, then how you fixed it. End with the model and harness that did the work.
- UI changes need before/after images. Motion or timing needs a short video.
- Upload PR evidence to GitHub. Never commit PR-only screenshots or assets such as `.github/pr-assets/`.
- One request is one PR. Split it only when the maintainer asks. Outside contributions follow the stricter [one problem per PR](CONTRIBUTING.md#one-problem) rule.
- When babysitting: call `watch_pull_request` and end your turn. T3 Code wakes you on checks, comments, or conflicts. Do not poll or sleep. Verify each bot finding against the source, fix real ones, dismiss false positives with a written reason. Stay quiet when nothing is new. Stop when the bots are green on the latest commit.

## Documentation

Most code changes do not need an internal documentation change. Agents can read the code.

- `docs/internals/` is for architectural decisions and their reasons, constraints that span components, and implementation traps that are hard to discover from the source. Before adding a paragraph, ask what a maintainer would get wrong without it. If reading the relevant code answers the question, leave it out.
- Do not document every feature, enumerate fields or methods, narrate control flow, maintain file catalogs, or append PR summaries. Types, tests, and code already record the implementation. The glossary defines shared vocabulary; it is not a feature index.
- A local reason the code can't show goes in a short nearby code comment. Use an internal doc when the reasoning crosses boundaries or needs context the code cannot carry well. Link to the relevant source instead of copying it.
- When a documented decision or constraint changes, rewrite or remove the affected text. Do not append another account of the new behavior. A new internal page needs a distinct, durable reason to exist.
- `docs/user/` helps users accomplish tasks. Give each major feature a concise section explaining what it does, how to start, and anything unintuitive. A settings path is useful; descriptions of visible buttons, icons, layouts, animations, or every UI state are not. Before adding text, ask what task or decision it helps the user with.
- Keep user docs in the shipped product's voice, without implementation details or contributor tooling. Update the relevant feature section when how to use it changes. A UI tweak does not need a documentation entry, and a new control does not need its own page.
- `docs/operations/` holds maintainer setup, release, and debugging procedures. Keep instructions for operating an installed T3 Code server in the user guides.

## Plans and work artifacts

- Do not commit implementation plans, research notes, or agent scratch files. Keep temporary working material outside the worktree. `.plans/` is gitignored only as a safety net for legacy tooling.
- Track active maintainer work in the GitHub issue or project item that owns it. External proposals follow `CONTRIBUTING.md` and belong in Ideas discussions.
- A merged PR is the implementation record. Close or update its tracking item when the work lands; do not preserve a second checklist in the repository.

## How it works

Clients send typed WebSocket requests. The server turns them into _commands_. The _orchestrator_ (`apps/server/src/orchestration-v2/Orchestrator.ts`) serializes commands and decides _events_ without doing any I/O. The _event sink_ commits those events, the _projections_ the UI reads, the _command receipt_, and _outbox_ effects in one transaction. The _effect worker_ then runs the effects, such as starting a provider turn or capturing a checkpoint, and feeds results back as commands. Provider CLIs run as subprocesses; per-provider _adapters_ translate their native protocols into orchestration events. Each turn ends with a _checkpoint_, a hidden git ref, so the app can diff and restore.

Architecture and its constraints: `docs/internals/overview.md`. Glossary: `docs/internals/glossary.md`

## Where code lives

- `apps/server` - WebSocket, orchestration, providers, checkpointing. Effect-heavy: read [Effect services](docs/internals/effect-services.md) before adding server code, and `.repos/effect/LLMS.md` for the Effect library itself.
- `apps/web` - React/Vite UI. `apps/desktop` wraps it, `apps/mobile` is React Native, `apps/marketing` is the site.
- `packages/contracts` - Effect/Schema contracts plus small derived helpers. No heavy runtime logic.
- `packages/shared` - shared runtime utils, subpath exports, no barrel.
- `packages/client-runtime` - client code shared by web and mobile.
- `.repos/` - vendored read-only references. Prefer their patterns over invented ones. Never edit or import from them. Sync with `vpr sync:repos` when bumping the matching dependency. If it is missing (sparse checkout), read a file with `git show origin/main:.repos/<path>`.

## Taste

- Complexity belongs at the adapter boundary. Orchestration stays pure, UI stays dumb.
- Client mutations use `createEnvironmentRpcCommand`. Add protected methods to `CLIENT_GUARDED_RPC_SCOPES` in contracts and use the command's `permissionAtom` for UI availability. Grants are checked at execution against the destination environment; the server remains authoritative. Keep raw RPC clients inside `rpc/`, and extend the permission behavior tests when adding a protected method.
- Server features are services; transports stay thin. A `ws.ts` RPC handler, HTTP route, or MCP tool decodes input, calls one service method, and maps errors. See [Effect services](docs/internals/effect-services.md).
- `apps/web/src/components/ui` exports own their look. Pick a `variant` or `size`; do not restyle one with `className`. If none fits and the look is a generic concept, add a variant to the component; a look that belongs to one feature stays in that feature's own component, not in `components/ui`. Layout classes (width, flex, margin, position) belong on the parent. `shadcn/no-restyle` fails lint on violations. See [Web UI](docs/internals/web-ui.md).
- Reusable Effect functions use `Effect.fn("Service.operation")` with a stable span name, not a
  function wrapping `Effect.gen`. Keep `Effect.gen` for inline programs and layer construction.
  Use `Effect.fnUntraced` only when spans would be too frequent (stream chunks, per-event
  projection, tight loops) or duplicate an existing tracing boundary; explain that choice nearby.
  Named `Effect.fn` creates a span; the unnamed form does not. Preserve existing span names and
  options, and pass combinators as additional function-builder arguments.
- Inferred types over annotations. `any` is the enemy.
- Default to no comment. Write one only for a constraint, an external quirk, or an invariant the code can't show, in one line where you can and four at most. Don't restate names or signatures, narrate steps, record history, or explain the fix you just made; the PR carries that. `t3code/no-low-value-comments` enforces the length cap and the mechanical cases.
- React effects are for synchronizing with something outside React. Derive in render and act in handlers instead of syncing state, but don't hide real lifecycle work in refs or stores to dodge one. The `t3code/no-unreasoned-state-sync` lint rule reports every effect; one that stays states its reason with `// oxlint-disable-next-line t3code/no-unreasoned-state-sync -- <why>`.
- Our users drive agents all day and notice a dropped frame, a lying spinner, and a stale label. No continuously repainting animations; they peg the GPU on high-refresh displays.
- If a rule here fights the task in front of you, say so loudly and get a human sign-off before breaking it.

## Additional tips

- Security is important, but should not be over-indexed on, especially for dev mode/maintainer-only features.

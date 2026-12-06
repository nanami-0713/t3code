import {
  EnvironmentId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
  UsageLimitSourceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  deriveContextWindowBreakdown,
  deriveQuotaWindowMetrics,
  deriveTurnTelemetryIndex,
  formatCompactTokenCount,
  formatLatencyMs,
  formatShortWindowLabel,
  formatTps,
  lookupTurnTelemetry,
  parseModelQuotaTarget,
  resolveModelQuotaState,
  resolveQuotaAccountScopeKey,
  resolveQuotaHealthTone,
  selectPrimaryUsageWindows,
  sumMergedIntervalDurationMs,
  type TurnTelemetryProjectionInput,
} from "./turnTelemetry";

const utc = (iso: string) => DateTime.makeUnsafe(iso);

function makeItem(input: {
  id: string;
  type: "reasoning" | "assistant_message" | "command_execution" | "user_message";
  runId: RunId;
  providerTurnId: ProviderTurnId;
  ordinal: number;
  startedAt: string;
  completedAt: string | null;
}) {
  const base = {
    id: TurnItemId.make(input.id),
    threadId: ThreadId.make("thread-1"),
    runId: input.runId,
    nodeId: NodeId.make("node-1"),
    providerThreadId: ProviderThreadId.make("pt-thread-1"),
    providerTurnId: input.providerTurnId,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: input.ordinal,
    status: input.completedAt ? ("completed" as const) : ("in_progress" as const),
    title: null,
    startedAt: utc(input.startedAt),
    completedAt: input.completedAt ? utc(input.completedAt) : null,
  };
  if (input.type === "reasoning") {
    return { ...base, type: "reasoning" as const, streaming: false };
  }
  if (input.type === "assistant_message") {
    return { ...base, type: "assistant_message" as const, messageId: null, streaming: false };
  }
  if (input.type === "command_execution") {
    return {
      ...base,
      type: "command_execution" as const,
      updatedAt: utc(input.completedAt ?? input.startedAt),
      input: { command: "ls" },
    };
  }
  return {
    ...base,
    type: "user_message" as const,
    updatedAt: utc(input.startedAt),
    messageId: null,
    text: "hi",
  };
}

function makeProvider(input: {
  instanceId: string;
  driver: string;
  displayName?: string;
  authLabel?: string;
  authEmail?: string;
  authWorkspaceId?: string;
  usageLimits?: ServerProviderUsageLimits;
}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(input.instanceId),
    driver: ProviderDriverKind.make(input.driver),
    displayName: input.displayName,
    enabled: true,
    installed: true,
    status: "ready",
    auth: {
      status: "authenticated",
      ...(input.authLabel ? { label: input.authLabel } : {}),
      ...(input.authEmail ? { email: input.authEmail } : {}),
      ...(input.authWorkspaceId ? { workspaceId: input.authWorkspaceId } : {}),
    },
    models: [],
    slashCommands: [],
    skills: [],
    ...(input.usageLimits ? { usageLimits: input.usageLimits } : {}),
  } as unknown as ServerProvider;
}

describe("turnTelemetry", () => {
  it("merges overlapping intervals before summing duration", () => {
    expect(
      sumMergedIntervalDurationMs([
        { start: 1000, end: 4000 },
        { start: 2500, end: 6000 },
        { start: 8000, end: 10000 },
      ]),
    ).toBe(7000);
  });

  it("derives TTFT, active generation TPS excluding tool pauses, and cache hit rate", () => {
    const runId = RunId.make("run-1");
    const attemptId = RunAttemptId.make("attempt-1");
    const turnId = ProviderTurnId.make("turn-1");

    const projection = {
      runs: [
        {
          id: runId,
          requestedAt: utc("2026-11-21T04:19:55.000Z"),
          startedAt: utc("2026-11-21T04:19:55.100Z"),
          completedAt: utc("2026-11-21T04:20:35.000Z"),
          activeAttemptId: attemptId,
          status: "completed",
        },
      ],
      attempts: [
        {
          id: attemptId,
          runId,
          providerTurnId: turnId,
          startedAt: utc("2026-11-21T04:19:55.200Z"),
          completedAt: utc("2026-11-21T04:20:35.000Z"),
        },
      ],
      providerTurns: [
        {
          id: turnId,
          providerThreadId: ProviderThreadId.make("pt-thread-1"),
          nodeId: NodeId.make("node-1"),
          runAttemptId: attemptId,
          nativeTurnRef: null,
          ordinal: 1,
          status: "completed",
          startedAt: utc("2026-11-21T04:19:55.200Z"),
          completedAt: utc("2026-11-21T04:20:35.200Z"),
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            hasSubagents: false,
            inputTokens: 400_000,
            cachedInputTokens: 300_000,
            cacheCreationTokens: 0,
            outputTokens: 3_000,
            reasoningTokens: 1_000,
          },
        },
      ],
      turnItems: [
        makeItem({
          id: "item-0",
          type: "user_message",
          runId,
          providerTurnId: turnId,
          ordinal: 1,
          startedAt: "2026-11-21T04:19:55.000Z",
          completedAt: "2026-11-21T04:19:55.000Z",
        }),
        makeItem({
          id: "item-1",
          type: "reasoning",
          runId,
          providerTurnId: turnId,
          ordinal: 2,
          startedAt: "2026-11-21T04:19:57.200Z",
          completedAt: "2026-11-21T04:20:07.200Z",
        }),
        makeItem({
          id: "item-2",
          type: "command_execution",
          runId,
          providerTurnId: turnId,
          ordinal: 3,
          startedAt: "2026-11-21T04:20:07.200Z",
          completedAt: "2026-11-21T04:20:25.200Z",
        }),
        makeItem({
          id: "item-3",
          type: "assistant_message",
          runId,
          providerTurnId: turnId,
          ordinal: 4,
          startedAt: "2026-11-21T04:20:25.200Z",
          completedAt: "2026-11-21T04:20:35.200Z",
        }),
      ],
    } as unknown as TurnTelemetryProjectionInput;

    const index = deriveTurnTelemetryIndex(projection);
    const snapshot = lookupTurnTelemetry(index, { runId, providerTurnId: turnId });

    expect(snapshot).not.toBeNull();
    expect(snapshot?.ttftMs).toBe(2_000);
    expect(snapshot?.firstAnswerMs).toBe(30_000);
    expect(snapshot?.generationDurationMs).toBe(20_000);
    expect(snapshot?.toolDurationMs).toBe(18_000);
    expect(snapshot?.totalDurationMs).toBe(40_000);
    expect(snapshot?.generationTps).toBeCloseTo(150, 2);
    expect(snapshot?.endToEndTps).toBeCloseTo(75, 2);
    expect(snapshot?.cacheHitPercent).toBeCloseTo(75, 2);
    expect(snapshot?.reasoningTokens).toBe(1_000);
  });

  it("reports live TTFT while running without fabricating TPS before token usage arrives", () => {
    const runId = RunId.make("run-live");
    const attemptId = RunAttemptId.make("attempt-live");
    const turnId = ProviderTurnId.make("turn-live");

    const projection = {
      runs: [
        {
          id: runId,
          requestedAt: utc("2026-11-21T05:00:00.000Z"),
          startedAt: utc("2026-11-21T05:00:00.100Z"),
          completedAt: null,
          activeAttemptId: attemptId,
          status: "running",
        },
      ],
      attempts: [
        {
          id: attemptId,
          runId,
          providerTurnId: turnId,
          startedAt: utc("2026-11-21T05:00:00.200Z"),
          completedAt: null,
        },
      ],
      providerTurns: [
        {
          id: turnId,
          providerThreadId: ProviderThreadId.make("pt-thread-1"),
          nodeId: NodeId.make("node-1"),
          runAttemptId: attemptId,
          nativeTurnRef: null,
          ordinal: 1,
          status: "running",
          startedAt: utc("2026-11-21T05:00:00.200Z"),
          completedAt: null,
        },
      ],
      turnItems: [
        makeItem({
          id: "item-live-1",
          type: "reasoning",
          runId,
          providerTurnId: turnId,
          ordinal: 1,
          startedAt: "2026-11-21T05:00:02.050Z",
          completedAt: null,
        }),
      ],
    } as unknown as TurnTelemetryProjectionInput;

    const index = deriveTurnTelemetryIndex(projection);
    expect(index.latest?.ttftMs).toBe(1_850);
    expect(index.latest?.generationTps).toBeNull();
  });

  it("resolves quota at model granularity instead of misattributing GLM on Claude Code to Claude Sub", () => {
    const now = Date.parse("2026-11-21T06:00:00.000Z");
    const magpie = makeProvider({
      instanceId: "magpie",
      driver: "claudeAgent",
      displayName: "magpie",
      authLabel: "Custom API endpoint",
      usageLimits: {
        checkedAt: "2026-11-21T06:00:00.000Z",
        windows: [],
        unavailable: {
          reason: "unsupported",
          message: "This account has no subscription limits.",
        },
      },
    });
    const antigravity = makeProvider({
      instanceId: "antigravity",
      driver: "antigravity",
      displayName: "Antigravity",
      usageLimits: {
        checkedAt: "2026-11-21T06:00:00.000Z",
        windows: [
          {
            id: "claude-5h",
            label: "Claude 5h",
            kind: "session",
            usedPercent: 40,
            windowDurationMins: 300,
          },
          {
            id: "gemini-5h",
            label: "Gemini 5h",
            kind: "session",
            usedPercent: 18,
            windowDurationMins: 300,
            resetsAt: "2026-11-21T09:00:00.000Z",
          },
          {
            id: "gemini-weekly",
            label: "Gemini Weekly",
            kind: "weekly",
            usedPercent: 35,
            windowDurationMins: 10080,
            resetsAt: "2026-11-25T06:00:00.000Z",
          },
        ],
      },
    });

    const glmQuota = resolveModelQuotaState({
      providerInstanceId: magpie.instanceId,
      providers: [magpie, antigravity],
      sources: [],
      activeModel: "zcode/GLM-5.3[1m]",
      now,
    });
    expect(glmQuota.kind).toBe("unmetered-model");
    if (glmQuota.kind === "unmetered-model") {
      expect(glmQuota.vendorLabel).toBe("zcode");
      expect(glmQuota.modelLabel).toBe("GLM-5.3");
      expect(glmQuota.otherSubscriptions.map((sub) => sub.driver)).toEqual(["antigravity"]);
    }

    const routedAgQuota = resolveModelQuotaState({
      providerInstanceId: magpie.instanceId,
      providers: [magpie, antigravity],
      sources: [],
      activeModel: "antigravity/gemini-4-neon[1m]",
      now,
    });
    expect(routedAgQuota.kind).toBe("subscription");
    if (routedAgQuota.kind === "subscription") {
      expect(routedAgQuota.isRoutedMatch).toBe(true);
      expect(routedAgQuota.driver).toBe("antigravity");
      expect(routedAgQuota.primaryWindows.map((window) => window.id)).toEqual([
        "gemini-5h",
        "gemini-weekly",
      ]);
      expect(routedAgQuota.siblingWindows.map((window) => window.id)).toEqual(["claude-5h"]);
    }
  });

  it("derives pace headroom and burn runway for 5h and weekly windows", () => {
    const now = Date.parse("2026-11-21T06:00:00.000Z");
    const fastBurnWindow: ServerProviderUsageWindow = {
      id: "5h",
      label: "5-hour session",
      kind: "session",
      usedPercent: 60,
      windowDurationMins: 300,
      // 4h left out of 5h -> 80% time left, only 40% quota left
      resetsAt: "2026-11-21T10:00:00.000Z",
    };
    const metrics = deriveQuotaWindowMetrics(fastBurnWindow, now);
    expect(metrics.remaining).toBe(40);
    expect(metrics.timeRemaining).toBe(80);
    expect(metrics.headroomDelta).toBe(-40);
    expect(metrics.projectedRunwayMs).not.toBeNull();
    // 60% burned in 1h -> remaining 40% lasts ~40m (2,400,000 ms)
    expect(metrics.projectedRunwayMs!).toBeCloseTo(40 * 60_000, -3);
  });

  it("derives a Claude-Desktop-style segmented context breakdown whose segments sum to usedTokens", () => {
    const usage: ContextWindowSnapshot = {
      usedTokens: 100_000,
      maxTokens: 1_000_000,
      usedPercentage: 10,
      remainingTokens: 900_000,
      remainingPercentage: 90,
      totalProcessedTokens: null,
      inputTokens: null,
      cachedInputTokens: null,
      outputTokens: null,
      reasoningOutputTokens: null,
      lastUsedTokens: null,
      lastInputTokens: null,
      lastCachedInputTokens: null,
      lastOutputTokens: null,
      lastReasoningOutputTokens: null,
      toolUses: null,
      durationMs: null,
      compactsAutomatically: true,
      autoCompactThreshold: 967_000,
      contextBreakdown: null,
      cost: null,
      updatedAt: "2026-11-21T06:00:00.000Z",
    };

    const breakdown = deriveContextWindowBreakdown({
      usage,
      latestTurn: {
        providerTurnId: null,
        runId: null,
        status: "completed",
        ttftMs: 1_500,
        firstAnswerMs: null,
        generationDurationMs: 10_000,
        toolDurationMs: null,
        totalDurationMs: 10_000,
        inputTokens: 80_000,
        cachedInputTokens: 60_000,
        cacheCreationTokens: 0,
        cacheHitPercent: 75,
        outputTokens: 20_000,
        reasoningTokens: 5_000,
        generationTps: 200,
        endToEndTps: 200,
        usageStatus: "complete",
      },
      sessionCacheHitPercent: 92,
      sessionCacheTurnCount: 3,
      turnCount: 3,
      toolCallCount: 8,
      skillCount: 5,
    });

    expect(breakdown.mode).toBe("cache-split");
    expect(breakdown.autoCompactBufferTokens).toBe(33_000);
    expect(breakdown.freeSpaceTokens).toBe(867_000);
    expect(breakdown.segments.reduce((sum, seg) => sum + seg.tokens, 0)).toBe(100_000);
    expect(breakdown.segments.map((seg) => seg.id)).toEqual(["cached", "uncached"]);
    expect(breakdown.lastCacheHitPercent).toBe(75);
    expect(breakdown.sessionCacheHitPercent).toBe(92);

    // Cold cache miss (0%) is explicitly preserved as uncached context + 0% lastCacheHitPercent
    const coldMiss = deriveContextWindowBreakdown({
      usage,
      latestTurn: {
        providerTurnId: null,
        runId: null,
        status: "completed",
        ttftMs: 1_200,
        firstAnswerMs: null,
        generationDurationMs: 8_000,
        toolDurationMs: null,
        totalDurationMs: 8_000,
        inputTokens: 295_000,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        cacheHitPercent: 0,
        outputTokens: 3_000,
        reasoningTokens: 1_000,
        generationTps: 150,
        endToEndTps: 150,
        usageStatus: "complete",
      },
      sessionCacheHitPercent: 95,
      sessionCacheTurnCount: 16,
      turnCount: 16,
      toolCallCount: 77,
      skillCount: 0,
    });
    expect(coldMiss.mode).toBe("cache-split");
    expect(coldMiss.segments.map((seg) => seg.id)).toEqual(["uncached"]);
    expect(coldMiss.lastCacheHitPercent).toBe(0);
    expect(coldMiss.sessionCacheHitPercent).toBe(95);

    // Native Claude Code /context categories render directly without synthetic buckets
    const claudeUsage: ContextWindowSnapshot = {
      ...usage,
      usedTokens: 133_400,
      remainingTokens: 866_600,
      usedPercentage: 13.34,
      remainingPercentage: 86.66,
      contextBreakdown: {
        categories: [
          { id: "messages", name: "Messages", tokens: 105_100, kind: "used" },
          { id: "mcp_tools", name: "MCP tools", tokens: 8_000, kind: "used" },
          { id: "system_prompt", name: "System prompt", tokens: 7_800, kind: "used" },
          { id: "system_tools", name: "System tools", tokens: 7_400, kind: "used" },
          { id: "skills", name: "Skills", tokens: 4_300, kind: "used" },
          { id: "autocompact_buffer", name: "Autocompact buffer", tokens: 33_000, kind: "buffer" },
          { id: "free_space", name: "Free space", tokens: 833_600, kind: "free" },
          {
            id: "mcp_tools_deferred",
            name: "MCP tools (deferred)",
            tokens: 27_700,
            kind: "deferred",
          },
        ],
        mcpToolCount: 130,
        memoryFileCount: 2,
        customAgentCount: 1,
        skillCount: 4,
      },
    };
    const nativeBreakdown = deriveContextWindowBreakdown({
      usage: claudeUsage,
      latestTurn: null,
      turnCount: 5,
      toolCallCount: 12,
      skillCount: 0,
    });
    expect(nativeBreakdown.mode).toBe("categories");
    expect(nativeBreakdown.segments.map((seg) => seg.label)).toEqual([
      "Messages",
      "MCP tools",
      "System prompt",
      "System tools",
      "Skills",
    ]);
    expect(nativeBreakdown.autoCompactBufferTokens).toBe(33_000);
    expect(nativeBreakdown.freeSpaceTokens).toBe(833_600);
    expect(nativeBreakdown.deferredRows).toEqual([
      { id: "mcp_tools_deferred", label: "MCP tools (deferred)", tokens: 27_700 },
    ]);
    expect(nativeBreakdown.mcpToolCount).toBe(130);
    expect(nativeBreakdown.skillCount).toBe(4);
  });

  it("parses model slugs and selects model-matching Antigravity windows", () => {
    expect(parseModelQuotaTarget("zcode/GLM-5.3[1m]")).toEqual({
      raw: "zcode/GLM-5.3[1m]",
      normalized: "zcode/GLM-5.3",
      routePrefix: "zcode",
      bareModel: "GLM-5.3",
      targetDriver: null,
      externalVendor: "zcode",
    });

    const windows: ServerProviderUsageWindow[] = [
      {
        id: "claude-5h",
        label: "Claude 5h",
        kind: "session",
        usedPercent: 40,
        windowDurationMins: 300,
      },
      {
        id: "gemini-weekly",
        label: "Gemini weekly",
        kind: "weekly",
        usedPercent: 35,
        windowDurationMins: 10080,
      },
      {
        id: "gemini-5h",
        label: "Gemini 5h",
        kind: "session",
        usedPercent: 18,
        windowDurationMins: 300,
      },
    ];
    const limits: ServerProviderUsageLimits = {
      checkedAt: "2026-11-21T05:00:00.000Z",
      windows,
    };

    const picked = selectPrimaryUsageWindows({
      limits,
      driver: ProviderDriverKind.make("antigravity"),
      activeModel: "gemini-4-neon",
      maxInline: 2,
    });
    expect(picked.inline.map((window) => window.id)).toEqual(["gemini-5h", "gemini-weekly"]);
    expect(picked.overflowCount).toBe(1);
  });

  it("formats latencies, throughput, token counts, and window labels concisely", () => {
    expect(formatLatencyMs(420)).toBe("420ms");
    expect(formatLatencyMs(1_840)).toBe("1.8s");
    expect(formatLatencyMs(74_000)).toBe("1m 14s");

    expect(formatTps(48.24)).toBe("48.2 t/s");
    expect(formatTps(126.8)).toBe("127 t/s");

    expect(formatCompactTokenCount(850)).toBe("850");
    expect(formatCompactTokenCount(7_330)).toBe("7.3k");
    expect(formatCompactTokenCount(425_011)).toBe("425k");
    expect(formatCompactTokenCount(1_048_576)).toBe("1.05m");

    expect(
      formatShortWindowLabel({ label: "5-hour limit", kind: "session", windowDurationMins: 300 }),
    ).toBe("5h");
    expect(
      formatShortWindowLabel({ label: "Weekly limit", kind: "weekly", windowDurationMins: 10080 }),
    ).toBe("7d");
    expect(formatShortWindowLabel({ label: "Daily", kind: "other" })).toBe("1d");
  });

  it("matches zcode/GLM-5.3, codex, and multi-account antigravity quotas from Magpie sources without leaking zcode into Claude", () => {
    const now = Date.parse("2026-11-21T06:54:00.000Z");
    const claudeCustom = makeProvider({
      instanceId: "claudeAgent",
      driver: "claudeAgent",
      displayName: "Claude",
      authLabel: "Custom API endpoint",
      usageLimits: {
        checkedAt: "2026-11-21T06:54:00.000Z",
        windows: [],
        unavailable: { reason: "unsupported" },
      },
    });
    const codexBroken = makeProvider({
      instanceId: "codex",
      driver: "codex",
      displayName: "Codex",
    });
    const agLocalNoToken = makeProvider({
      instanceId: "antigravity",
      driver: "antigravity",
      displayName: "Antigravity",
    });

    const magpieSources: UsageLimitSourceSnapshots = [
      {
        id: UsageLimitSourceId.make("magpie-local"),
        kind: "magpie",
        label: "Magpie",
        origin: "http://127.0.0.1:3425",
        endpoint: "http://127.0.0.1:3425",
        checkedAt: "2026-11-21T06:54:00.000Z",
        accounts: [
          {
            id: "zcode:0",
            driver: ProviderDriverKind.make("claudeAgent"),
            displayName: "ZCode",
            plan: "GLM Coding Max",
            usageLimits: {
              checkedAt: "2026-11-21T06:53:27.000Z",
              windows: [
                {
                  id: "zcode-5h",
                  kind: "session",
                  label: "5h Session",
                  providerIds: ["zcode"],
                  usedPercent: 3.74,
                  windowDurationMins: 300,
                  resetsAt: "2026-11-21T07:09:30.375Z",
                },
                {
                  id: "zcode-weekly",
                  kind: "weekly",
                  label: "Weekly",
                  providerIds: ["zcode"],
                  usedPercent: 31.53,
                  windowDurationMins: 10_080,
                  resetsAt: "2026-11-23T14:33:38.984Z",
                },
              ],
            },
          },
          {
            id: "codex:0",
            driver: ProviderDriverKind.make("codex"),
            displayName: "Codex",
            plan: "ChatGPT Plus",
            usageLimits: {
              checkedAt: "2026-11-21T06:53:59.000Z",
              windows: [
                {
                  id: "codex-5h",
                  kind: "session",
                  label: "5h Session",
                  providerIds: ["codex"],
                  usedPercent: 0,
                  windowDurationMins: 300,
                  resetsAt: "2026-11-21T11:53:59.000Z",
                },
                {
                  id: "codex-weekly",
                  kind: "weekly",
                  label: "Weekly",
                  providerIds: ["codex"],
                  usedPercent: 14,
                  windowDurationMins: 10_080,
                  resetsAt: "2026-11-24T04:27:15.000Z",
                },
              ],
            },
          },
          {
            id: "antigravity:0",
            driver: ProviderDriverKind.make("antigravity"),
            displayName: "Antigravity",
            plan: "Google AI Pro",
            usageLimits: {
              checkedAt: "2026-11-21T06:53:27.000Z",
              windows: [
                {
                  id: "gemini-5h",
                  kind: "session",
                  label: "Gemini · 5h",
                  providerIds: ["antigravity"],
                  usedPercent: 5.19,
                  windowDurationMins: 300,
                  resetsAt: "2026-11-21T11:35:24.000Z",
                },
                {
                  id: "gemini-weekly",
                  kind: "weekly",
                  label: "Gemini · Weekly",
                  providerIds: ["antigravity"],
                  usedPercent: 71.04,
                  windowDurationMins: 10_080,
                  resetsAt: "2026-11-26T06:52:38.000Z",
                },
                {
                  id: "gemini-argon-weekly",
                  kind: "weekly",
                  label: "Gemini 4 Argon · Weekly",
                  providerIds: ["antigravity"],
                  usedPercent: 57.06,
                  windowDurationMins: 10_080,
                  resetsAt: "2026-11-26T06:52:40.000Z",
                },
              ],
            },
          },
          {
            id: "antigravity:1",
            driver: ProviderDriverKind.make("antigravity"),
            displayName: "Antigravity",
            plan: "Google AI Pro",
            usageLimits: {
              checkedAt: "2026-11-21T06:53:27.000Z",
              windows: [
                {
                  id: "gemini-5h",
                  kind: "session",
                  label: "Gemini · 5h",
                  providerIds: ["antigravity"],
                  usedPercent: 0,
                  windowDurationMins: 300,
                },
                {
                  id: "gemini-weekly",
                  kind: "weekly",
                  label: "Gemini · Weekly",
                  providerIds: ["antigravity"],
                  usedPercent: 0,
                  windowDurationMins: 10_080,
                },
              ],
            },
          },
        ],
      },
    ];

    // 1. zcode/GLM-5.3 on Claude Code matches Magpie's ZCode 5h + Weekly directly!
    const zcodeQuota = resolveModelQuotaState({
      providerInstanceId: claudeCustom.instanceId,
      providers: [claudeCustom, codexBroken, agLocalNoToken],
      sources: magpieSources,
      activeModel: "zcode/GLM-5.3",
      now,
    });
    expect(zcodeQuota.kind).toBe("subscription");
    if (zcodeQuota.kind === "subscription") {
      expect(zcodeQuota.label).toBe("ZCode");
      expect(zcodeQuota.plan).toBe("GLM Coding Max");
      expect(zcodeQuota.sourceLabel).toBe("Magpie");
      expect(zcodeQuota.primaryWindows.map((window) => window.id)).toEqual([
        "zcode-5h",
        "zcode-weekly",
      ]);
    }

    // 2. claude-opus-5-5 on custom Claude endpoint does NOT misattribute ZCode; lists Magpie subs under otherSubscriptions!
    const claudeBare = resolveModelQuotaState({
      providerInstanceId: claudeCustom.instanceId,
      providers: [claudeCustom, codexBroken, agLocalNoToken],
      sources: magpieSources,
      activeModel: "claude-opus-5-5",
      now,
    });
    expect(claudeBare.kind).toBe("unmetered-model");
    if (claudeBare.kind === "unmetered-model") {
      expect(claudeBare.otherSubscriptions.map((sub) => sub.label)).toEqual([
        "ZCode",
        "Codex",
        "Antigravity",
      ]);
    }

    // 3. Codex falls back cleanly to Magpie Codex when local Codex CLI is unauthenticated/broken.
    const codexQuota = resolveModelQuotaState({
      providerInstanceId: codexBroken.instanceId,
      providers: [claudeCustom, codexBroken, agLocalNoToken],
      sources: magpieSources,
      activeModel: "gpt-6-astra",
      now,
    });
    expect(codexQuota.kind).toBe("subscription");
    if (codexQuota.kind === "subscription") {
      expect(codexQuota.label).toBe("Codex");
      expect(codexQuota.plan).toBe("ChatGPT Plus");
      expect(codexQuota.primaryWindows.map((window) => window.id)).toEqual([
        "codex-5h",
        "codex-weekly",
      ]);
    }

    // 4. Antigravity prefers the actively spending Argon account over idle 0% standby and shows 2 accts!
    const agQuota = resolveModelQuotaState({
      providerInstanceId: agLocalNoToken.instanceId,
      providers: [claudeCustom, codexBroken, agLocalNoToken],
      sources: magpieSources,
      activeModel: "gemini-4-argon",
      now,
    });
    expect(agQuota.kind).toBe("subscription");
    if (agQuota.kind === "subscription") {
      expect(agQuota.plan).toBe("Google AI Pro · 2 accts");
      expect(agQuota.primaryWindows.map((window) => window.id)).toEqual([
        "gemini-5h",
        "gemini-argon-weekly",
      ]);
      expect(agQuota.siblingWindows.map((window) => window.id)).toEqual(["gemini-weekly"]);
    }
  });

  it("matches bound session email across multi-account Magpie pools, avoids depleted fallback, and honors manual switching", () => {
    const now = Date.parse("2026-12-03T05:12:00.000Z");
    const agBoundToSecond = makeProvider({
      instanceId: "antigravity",
      driver: "antigravity",
      displayName: "Antigravity",
      authEmail: "second@example.com",
    });
    const agUnbound = makeProvider({
      instanceId: "antigravity-unbound",
      driver: "antigravity",
      displayName: "Antigravity",
    });

    const sources: UsageLimitSourceSnapshots = [
      {
        id: UsageLimitSourceId.make("magpie-local"),
        kind: "magpie",
        label: "Magpie",
        origin: "http://127.0.0.1:3425",
        endpoint: "http://127.0.0.1:3425",
        checkedAt: "2026-12-03T05:12:00.000Z",
        accounts: [
          {
            id: "antigravity:first@example.com",
            driver: ProviderDriverKind.make("antigravity"),
            displayName: "Antigravity",
            email: "first@example.com",
            plan: "Google AI Pro",
            usageLimits: {
              checkedAt: "2026-12-03T05:12:00.000Z",
              windows: [
                {
                  id: "gemini-5h",
                  kind: "session",
                  label: "Gemini · 5h",
                  providerIds: ["antigravity"],
                  usedPercent: 77.6,
                  windowDurationMins: 300,
                },
                {
                  id: "gemini-weekly",
                  kind: "weekly",
                  label: "Gemini · Weekly",
                  providerIds: ["antigravity"],
                  usedPercent: 99.3,
                  windowDurationMins: 10_080,
                },
              ],
            },
          },
          {
            id: "antigravity:second@example.com",
            driver: ProviderDriverKind.make("antigravity"),
            displayName: "Antigravity",
            email: "second@example.com",
            plan: "Google AI Pro",
            usageLimits: {
              checkedAt: "2026-12-03T05:12:00.000Z",
              windows: [
                {
                  id: "gemini-5h",
                  kind: "session",
                  label: "Gemini · 5h",
                  providerIds: ["antigravity"],
                  usedPercent: 15.1,
                  windowDurationMins: 300,
                },
                {
                  id: "gemini-weekly",
                  kind: "weekly",
                  label: "Gemini · Weekly",
                  providerIds: ["antigravity"],
                  usedPercent: 3.8,
                  windowDurationMins: 10_080,
                },
              ],
            },
          },
        ],
      },
    ];

    expect(
      resolveQuotaAccountScopeKey({
        environmentId: EnvironmentId.make("env-a"),
        providerInstanceId: agBoundToSecond.instanceId,
        providers: [agBoundToSecond],
        activeModel: "gemini-4-neon",
      }),
    ).toBe("env:env-a:instance:antigravity");
    expect(
      resolveQuotaAccountScopeKey({
        environmentId: EnvironmentId.make("env-b"),
        providerInstanceId: agBoundToSecond.instanceId,
        providers: [agBoundToSecond],
        activeModel: "gemini-4-neon",
      }),
    ).toBe("env:env-b:instance:antigravity");

    // 1. Bound email overrides headroom scoring: binding to depleted first@example.com selects first,
    // whereas removing the bound email flips to healthy second@example.com.
    const agBoundToDepletedFirst = makeProvider({
      instanceId: "antigravity",
      driver: "antigravity",
      displayName: "Antigravity",
      authEmail: "first@example.com",
    });
    const boundToDepleted = resolveModelQuotaState({
      providerInstanceId: agBoundToDepletedFirst.instanceId,
      providers: [agBoundToDepletedFirst],
      sources,
      activeModel: "gemini-4-neon",
      now,
    });
    expect(boundToDepleted.kind).toBe("subscription");
    if (boundToDepleted.kind === "subscription") {
      expect(boundToDepleted.activeAccountKey).toBe("magpie-local:antigravity:first@example.com");
      expect(boundToDepleted.isBoundAccountMatch).toBe(true);
      expect(boundToDepleted.primaryWindows[1]?.usedPercent).toBeCloseTo(99.3, 1);
    }

    // 2. Bound email selects second@example.com automatically and exposes both accounts for switching.
    const matched = resolveModelQuotaState({
      providerInstanceId: agBoundToSecond.instanceId,
      providers: [agBoundToSecond],
      sources,
      activeModel: "gemini-4-neon",
      now,
    });
    expect(matched.kind).toBe("subscription");
    if (matched.kind === "subscription") {
      expect(matched.activeAccountKey).toBe("magpie-local:antigravity:second@example.com");
      expect(matched.activeAccountLabel).toBe("second");
      expect(matched.activeAccountDetail).toBe("second@example.com");
      expect(matched.isBoundAccountMatch).toBe(true);
      expect(matched.isManualAccountSelection).toBe(false);
      expect(matched.availableAccounts?.map((acct) => [acct.label, acct.isBoundMatch])).toEqual([
        ["second", true],
        ["first", false],
      ]);
      expect(matched.primaryWindows[0]?.usedPercent).toBeCloseTo(15.1, 1);
    }

    // 3. Manual selection switches to first@example.com even when second@example.com is bound.
    const manual = resolveModelQuotaState({
      providerInstanceId: agBoundToSecond.instanceId,
      providers: [agBoundToSecond],
      sources,
      activeModel: "gemini-4-neon",
      preferredAccountKey: "magpie-local:antigravity:first@example.com",
      now,
    });
    expect(manual.kind).toBe("subscription");
    if (manual.kind === "subscription") {
      expect(manual.activeAccountKey).toBe("magpie-local:antigravity:first@example.com");
      expect(manual.activeAccountLabel).toBe("first");
      expect(manual.isBoundAccountMatch).toBe(false);
      expect(manual.isManualAccountSelection).toBe(true);
      expect(manual.primaryWindows[1]?.usedPercent).toBeCloseTo(99.3, 1);
    }

    // 4. Without a bound email, fallback prefers the healthy active account over a 99%-depleted one.
    const unbound = resolveModelQuotaState({
      providerInstanceId: agUnbound.instanceId,
      providers: [agUnbound],
      sources,
      activeModel: "gemini-4-neon",
      now,
    });
    expect(unbound.kind).toBe("subscription");
    if (unbound.kind === "subscription") {
      expect(unbound.activeAccountKey).toBe("magpie-local:antigravity:second@example.com");
      expect(unbound.isBoundAccountMatch).toBe(false);
    }
  });

  it("distinguishes same-email Codex workspaces for bound matching and native-vs-source deduplication", () => {
    const now = Date.parse("2026-12-03T05:12:00.000Z");
    const codexPersonalNoNative = makeProvider({
      instanceId: "codex",
      driver: "codex",
      displayName: "Codex",
      authEmail: "dev@example.com",
      authWorkspaceId: "personal",
    });
    const codexPersonalWithNative = makeProvider({
      instanceId: "codex",
      driver: "codex",
      displayName: "Codex",
      authEmail: "dev@example.com",
      authWorkspaceId: "personal",
      usageLimits: {
        checkedAt: "2026-12-03T05:12:00.000Z",
        windows: [
          {
            id: "codex-5h",
            kind: "session",
            label: "5h Session",
            usedPercent: 99,
            windowDurationMins: 300,
          },
        ],
      },
    });
    const workspaceSources: UsageLimitSourceSnapshots = [
      {
        id: UsageLimitSourceId.make("hub"),
        kind: "cliproxy",
        label: "Hub",
        checkedAt: "2026-12-03T05:12:00.000Z",
        accounts: [
          {
            id: "codex-personal",
            driver: ProviderDriverKind.make("codex"),
            displayName: "Codex",
            email: "dev@example.com",
            workspaceId: "personal",
            plan: "ChatGPT Plus",
            usageLimits: {
              checkedAt: "2026-12-03T05:12:00.000Z",
              windows: [
                {
                  id: "codex-5h",
                  kind: "session",
                  label: "5h Session",
                  usedPercent: 99,
                  windowDurationMins: 300,
                },
              ],
            },
          },
          {
            id: "codex-team",
            driver: ProviderDriverKind.make("codex"),
            displayName: "Codex",
            email: "dev@example.com",
            workspaceId: "team",
            plan: "ChatGPT Team",
            usageLimits: {
              checkedAt: "2026-12-03T05:12:00.000Z",
              windows: [
                {
                  id: "codex-5h",
                  kind: "session",
                  label: "5h Session",
                  usedPercent: 20,
                  windowDurationMins: 300,
                },
              ],
            },
          },
        ],
      },
    ];

    const fromSources = resolveModelQuotaState({
      providerInstanceId: codexPersonalNoNative.instanceId,
      providers: [codexPersonalNoNative],
      sources: workspaceSources,
      activeModel: "gpt-6.2-astra",
      now,
    });
    expect(fromSources.kind).toBe("subscription");
    if (fromSources.kind === "subscription") {
      expect(fromSources.activeAccountKey).toBe("hub:codex-personal");
      expect(fromSources.isBoundAccountMatch).toBe(true);
      expect(
        fromSources.availableAccounts?.map((acct) => [acct.workspaceId, acct.isBoundMatch]),
      ).toEqual([
        ["personal", true],
        ["team", false],
      ]);
    }

    const withNative = resolveModelQuotaState({
      providerInstanceId: codexPersonalWithNative.instanceId,
      providers: [codexPersonalWithNative],
      sources: workspaceSources,
      activeModel: "gpt-6.2-astra",
      now,
    });
    expect(withNative.kind).toBe("subscription");
    if (withNative.kind === "subscription") {
      expect(withNative.activeAccountKey).toBe("native:codex");
      expect(withNative.availableAccounts?.map((acct) => [acct.key, acct.workspaceId])).toEqual([
        ["native:codex", "personal"],
        ["hub:codex-team", "team"],
      ]);
    }

    // When only a single workspace is known for an email, an unscoped source entry matches
    // the bound session and deduplicates against native (matching shared usageLimits rules).
    const codexOnlyTeamNoNative = makeProvider({
      instanceId: "codex",
      driver: "codex",
      displayName: "Codex",
      authEmail: "dev@example.com",
      authWorkspaceId: "team",
    });
    const codexOnlyTeamWithNative = makeProvider({
      instanceId: "codex",
      driver: "codex",
      displayName: "Codex",
      authEmail: "dev@example.com",
      authWorkspaceId: "team",
      usageLimits: {
        checkedAt: "2026-12-03T05:12:00.000Z",
        windows: [
          {
            id: "codex-5h",
            kind: "session",
            label: "5h Session",
            usedPercent: 88,
            windowDurationMins: 300,
          },
        ],
      },
    });
    const unscopedSources: UsageLimitSourceSnapshots = [
      {
        id: UsageLimitSourceId.make("magpie-local"),
        kind: "magpie",
        label: "Magpie",
        checkedAt: "2026-12-03T05:12:00.000Z",
        accounts: [
          {
            id: "codex:dev@example.com",
            driver: ProviderDriverKind.make("codex"),
            displayName: "Codex",
            email: "dev@example.com",
            plan: "ChatGPT Team",
            usageLimits: {
              checkedAt: "2026-12-03T05:12:00.000Z",
              windows: [
                {
                  id: "codex-5h",
                  kind: "session",
                  label: "5h Session",
                  usedPercent: 88,
                  windowDurationMins: 300,
                },
              ],
            },
          },
          {
            id: "codex:other@example.com",
            driver: ProviderDriverKind.make("codex"),
            displayName: "Codex",
            email: "other@example.com",
            plan: "ChatGPT Plus",
            usageLimits: {
              checkedAt: "2026-12-03T05:12:00.000Z",
              windows: [
                {
                  id: "codex-5h",
                  kind: "session",
                  label: "5h Session",
                  usedPercent: 10,
                  windowDurationMins: 300,
                },
              ],
            },
          },
        ],
      },
    ];

    const matchedUniqueWs = resolveModelQuotaState({
      providerInstanceId: codexOnlyTeamNoNative.instanceId,
      providers: [codexOnlyTeamNoNative],
      sources: unscopedSources,
      activeModel: "gpt-6.2-astra",
      now,
    });
    expect(matchedUniqueWs.kind).toBe("subscription");
    if (matchedUniqueWs.kind === "subscription") {
      expect(matchedUniqueWs.activeAccountKey).toBe("magpie-local:codex:dev@example.com");
      expect(matchedUniqueWs.isBoundAccountMatch).toBe(true);
    }

    const dedupedUniqueWs = resolveModelQuotaState({
      providerInstanceId: codexOnlyTeamWithNative.instanceId,
      providers: [codexOnlyTeamWithNative],
      sources: unscopedSources,
      activeModel: "gpt-6.2-astra",
      now,
    });
    expect(dedupedUniqueWs.kind).toBe("subscription");
    if (dedupedUniqueWs.kind === "subscription") {
      expect(dedupedUniqueWs.availableAccounts?.map((acct) => acct.key)).toEqual([
        "native:codex",
        "magpie-local:codex:other@example.com",
      ]);
    }
  });

  it("maps remaining quota percentages to consistent account health tones", () => {
    expect(resolveQuotaHealthTone(100)).toBe("healthy");
    expect(resolveQuotaHealthTone(21)).toBe("healthy");
    expect(resolveQuotaHealthTone(20)).toBe("warning");
    expect(resolveQuotaHealthTone(11)).toBe("warning");
    expect(resolveQuotaHealthTone(10)).toBe("error");
    expect(resolveQuotaHealthTone(0)).toBe("error");
    expect(resolveQuotaHealthTone(null)).toBe("unknown");
    expect(resolveQuotaHealthTone(Number.NaN)).toBe("unknown");
  });
});

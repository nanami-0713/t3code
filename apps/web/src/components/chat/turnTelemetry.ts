import type {
  EnvironmentId,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderTurnId,
  RunId,
  ServerProvider,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
  UsageLimitSourceAccount,
  UsageLimitSourceSnapshot,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { ThreadStructure, ThreadStructureTurnItem } from "@t3tools/client-runtime/state/shell";
import {
  collectProviderUsageLimits,
  type LimitPace,
  limitsNotice,
  paceOf,
  paceRemainingPercent,
  remainingPercent,
} from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";

export interface TurnTelemetrySnapshot {
  readonly providerTurnId: ProviderTurnId | null;
  readonly runId: RunId | null;
  readonly status: OrchestrationV2ProviderTurn["status"];
  readonly ttftMs: number | null;
  readonly firstAnswerMs: number | null;
  readonly generationDurationMs: number | null;
  readonly toolDurationMs: number | null;
  readonly totalDurationMs: number | null;
  readonly inputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly cacheCreationTokens: number | null;
  readonly cacheHitPercent: number | null;
  readonly outputTokens: number | null;
  readonly reasoningTokens: number | null;
  readonly generationTps: number | null;
  readonly endToEndTps: number | null;
  readonly usageStatus: "complete" | "partial" | "unavailable" | null;
}

export interface TurnTelemetryIndex {
  readonly byProviderTurnId: ReadonlyMap<ProviderTurnId, TurnTelemetrySnapshot>;
  readonly byRunId: ReadonlyMap<RunId, TurnTelemetrySnapshot>;
  readonly latest: TurnTelemetrySnapshot | null;
  readonly latestWithCache: TurnTelemetrySnapshot | null;
  readonly sessionCacheHitPercent: number | null;
  readonly sessionCacheTurnCount: number;
}

export type TurnTelemetryProjectionInput = Pick<
  ThreadStructure,
  "runs" | "attempts" | "providerTurns" | "turnItems"
>;

export interface ParsedModelQuotaTarget {
  readonly raw: string;
  readonly normalized: string;
  readonly routePrefix: string | null;
  readonly bareModel: string;
  readonly targetDriver: ProviderDriverKind | null;
  readonly externalVendor: string | null;
}

export interface ActiveSubscriptionSummary {
  readonly instanceId: string;
  readonly driver: ProviderDriverKind;
  readonly label: string;
  readonly plan: string | null;
  readonly windows: ReadonlyArray<ServerProviderUsageWindow>;
}

export type QuotaHealthTone = "healthy" | "warning" | "error" | "unknown";

export function resolveQuotaHealthTone(remaining: number | null | undefined): QuotaHealthTone {
  if (remaining == null || !Number.isFinite(remaining)) return "unknown";
  if (remaining <= 10) return "error";
  if (remaining <= 20) return "warning";
  return "healthy";
}

export interface QuotaAccountOption {
  readonly key: string;
  readonly label: string;
  readonly detail: string | null;
  readonly email: string | null;
  readonly workspaceId: string | null;
  readonly plan: string | null;
  readonly sourceLabel: string | null;
  readonly isBoundMatch: boolean;
  readonly primaryRemaining: number | null;
}

export type ModelQuotaResolution =
  | {
      readonly kind: "subscription";
      readonly label: string;
      readonly plan: string | null;
      readonly activeAccountPlan?: string | null | undefined;
      readonly modelLabel: string | null;
      readonly driver: ProviderDriverKind;
      readonly matchedInstanceId: ProviderInstanceId | null;
      readonly isRoutedMatch: boolean;
      readonly sourceLabel?: string | null | undefined;
      readonly activeAccountKey?: string | null | undefined;
      readonly activeAccountLabel?: string | null | undefined;
      readonly activeAccountDetail?: string | null | undefined;
      readonly isBoundAccountMatch?: boolean | undefined;
      readonly isManualAccountSelection?: boolean | undefined;
      readonly availableAccounts?: ReadonlyArray<QuotaAccountOption> | undefined;
      readonly limits: ServerProviderUsageLimits;
      readonly primaryWindows: ReadonlyArray<ServerProviderUsageWindow>;
      readonly siblingWindows: ReadonlyArray<ServerProviderUsageWindow>;
      readonly unavailableNotice: string | null;
    }
  | {
      readonly kind: "unmetered-model";
      readonly vendorLabel: string;
      readonly modelLabel: string | null;
      readonly hostLabel: string | null;
      readonly reason: string;
      readonly otherSubscriptions: ReadonlyArray<ActiveSubscriptionSummary>;
    }
  | {
      readonly kind: "none";
    };

export interface QuotaWindowMetrics {
  readonly remaining: number;
  readonly used: number;
  readonly timeRemaining: number | null;
  readonly pace: LimitPace | null;
  readonly headroomDelta: number | null;
  readonly resetsAtMs: number | null;
  readonly resetsInMs: number | null;
  readonly projectedRunwayMs: number | null;
}

export type ContextSegmentTone = "sky" | "amber" | "emerald" | "violet" | "slate";

export interface ContextBreakdownSegment {
  readonly id: string;
  readonly label: string;
  readonly tokens: number;
  readonly percentOfMax: number | null;
  readonly tone: ContextSegmentTone;
}

export interface ContextDeferredRow {
  readonly id: string;
  readonly label: string;
  readonly tokens: number;
}

export interface ContextWindowBreakdown {
  readonly mode: "categories" | "cache-split" | "total-only";
  readonly usedTokens: number;
  readonly maxTokens: number | null;
  readonly usedPercent: number | null;
  readonly remainingTokens: number | null;
  readonly autoCompactThreshold: number | null;
  readonly autoCompactBufferTokens: number | null;
  readonly autoCompactBufferPercent: number | null;
  readonly freeSpaceTokens: number | null;
  readonly freeSpacePercent: number | null;
  readonly segments: ReadonlyArray<ContextBreakdownSegment>;
  readonly deferredRows: ReadonlyArray<ContextDeferredRow>;
  readonly turnCount: number;
  readonly toolCallCount: number;
  readonly skillCount: number;
  readonly mcpToolCount: number | null;
  readonly memoryFileCount: number | null;
  readonly customAgentCount: number | null;
  readonly lastCacheHitPercent: number | null;
  readonly sessionCacheHitPercent: number | null;
  readonly sessionCacheTurnCount: number;
}

interface TimeInterval {
  readonly start: number;
  readonly end: number;
}

const MIN_TPS_DURATION_MS = 100;
const MAX_REASONABLE_TTFT_MS = 3_600_000;

function toEpochMs(value: DateTime.Utc | string | null | undefined): number | null {
  if (value == null) return null;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const ms = DateTime.toEpochMillis(value);
  return Number.isFinite(ms) ? ms : null;
}

function asPositiveNumber(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** Merges overlapping [start, end] ranges so concurrent items do not double-count active time. */
export function sumMergedIntervalDurationMs(intervals: ReadonlyArray<TimeInterval>): number {
  const valid = intervals
    .filter(
      (interval) =>
        Number.isFinite(interval.start) &&
        Number.isFinite(interval.end) &&
        interval.end > interval.start,
    )
    .toSorted((left, right) => left.start - right.start);
  if (valid.length === 0) return 0;

  let total = 0;
  let currentStart = valid[0]!.start;
  let currentEnd = valid[0]!.end;
  for (let index = 1; index < valid.length; index += 1) {
    const next = valid[index]!;
    if (next.start <= currentEnd) {
      if (next.end > currentEnd) currentEnd = next.end;
    } else {
      total += currentEnd - currentStart;
      currentStart = next.start;
      currentEnd = next.end;
    }
  }
  return total + (currentEnd - currentStart);
}

function isModelGenerationItem(type: ThreadStructureTurnItem["type"]): boolean {
  return type === "reasoning" || type === "assistant_message";
}

function isNonWorkItem(type: ThreadStructureTurnItem["type"]): boolean {
  return (
    type === "user_message" ||
    type === "notification" ||
    type === "system_notice" ||
    type === "handoff" ||
    type === "fork" ||
    type === "checkpoint" ||
    type === "compaction"
  );
}

function resolveTurnBaselineMs(
  turn: Pick<OrchestrationV2ProviderTurn, "startedAt">,
  attempt: Pick<OrchestrationV2RunAttempt, "startedAt"> | undefined,
  run: Pick<OrchestrationV2Run, "startedAt" | "requestedAt"> | undefined,
): number | null {
  return (
    toEpochMs(turn.startedAt) ??
    toEpochMs(attempt?.startedAt) ??
    toEpochMs(run?.startedAt) ??
    toEpochMs(run?.requestedAt)
  );
}

function resolveTurnUsage(
  turn: Pick<OrchestrationV2ProviderTurn, "turnTokenUsage" | "tokenUsage">,
): {
  readonly inputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly cacheCreationTokens: number | null;
  readonly outputTokens: number | null;
  readonly reasoningTokens: number | null;
  readonly usageStatus: "complete" | "partial" | "unavailable" | null;
} {
  const ttu = turn.turnTokenUsage;
  const tu = turn.tokenUsage;
  const inputTokens = asPositiveNumber(ttu?.inputTokens) ?? asPositiveNumber(tu?.inputTokens);
  const cachedInputTokens =
    asPositiveNumber(ttu?.cachedInputTokens) ?? asPositiveNumber(tu?.cachedInputTokens);
  const cacheCreationTokens = asPositiveNumber(ttu?.cacheCreationTokens);
  const outputTokens = asPositiveNumber(ttu?.outputTokens) ?? asPositiveNumber(tu?.outputTokens);
  const reasoningTokens =
    asPositiveNumber(ttu?.reasoningTokens) ?? asPositiveNumber(tu?.reasoningOutputTokens);
  const usageStatus = ttu?.usageStatus ?? (tu !== undefined ? "complete" : null);
  return {
    inputTokens,
    cachedInputTokens,
    cacheCreationTokens,
    outputTokens,
    reasoningTokens,
    usageStatus,
  };
}

function computeRate(tokens: number | null, durationMs: number | null): number | null {
  if (tokens === null || tokens <= 0 || durationMs === null || durationMs < MIN_TPS_DURATION_MS) {
    return null;
  }
  return tokens / (durationMs / 1_000);
}

function buildSnapshot(input: {
  readonly providerTurnId: ProviderTurnId | null;
  readonly runId: RunId | null;
  readonly status: OrchestrationV2ProviderTurn["status"];
  readonly startMs: number | null;
  readonly endMs: number | null;
  readonly items: ReadonlyArray<ThreadStructureTurnItem>;
  readonly inputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly cacheCreationTokens: number | null;
  readonly outputTokens: number | null;
  readonly reasoningTokens: number | null;
  readonly usageStatus: "complete" | "partial" | "unavailable" | null;
}): TurnTelemetrySnapshot {
  let firstModelOutputMs: number | null = null;
  let firstToolMs: number | null = null;
  let firstAnswerStartMs: number | null = null;
  const generationIntervals: TimeInterval[] = [];
  const toolIntervals: TimeInterval[] = [];

  for (const item of input.items) {
    if (isNonWorkItem(item.type)) continue;
    const itemStart = toEpochMs(item.startedAt);
    const itemEnd = toEpochMs(item.completedAt);

    if (isModelGenerationItem(item.type)) {
      if (itemStart !== null && (firstModelOutputMs === null || itemStart < firstModelOutputMs)) {
        firstModelOutputMs = itemStart;
      }
      if (
        item.type === "assistant_message" &&
        itemStart !== null &&
        (firstAnswerStartMs === null || itemStart < firstAnswerStartMs)
      ) {
        firstAnswerStartMs = itemStart;
      }
      if (itemStart !== null && itemEnd !== null && itemEnd > itemStart) {
        generationIntervals.push({ start: itemStart, end: itemEnd });
      }
    } else {
      if (itemStart !== null && (firstToolMs === null || itemStart < firstToolMs)) {
        firstToolMs = itemStart;
      }
      if (itemStart !== null && itemEnd !== null && itemEnd > itemStart) {
        toolIntervals.push({ start: itemStart, end: itemEnd });
      }
    }
  }

  const firstTokenMs = firstModelOutputMs ?? firstToolMs;
  const rawTtft =
    input.startMs !== null && firstTokenMs !== null
      ? Math.max(0, firstTokenMs - input.startMs)
      : null;
  const ttftMs = rawTtft !== null && rawTtft <= MAX_REASONABLE_TTFT_MS ? rawTtft : null;

  const rawFirstAnswer =
    input.startMs !== null && firstAnswerStartMs !== null
      ? Math.max(0, firstAnswerStartMs - input.startMs)
      : null;
  const firstAnswerMs =
    rawFirstAnswer !== null &&
    rawFirstAnswer <= MAX_REASONABLE_TTFT_MS &&
    (ttftMs === null || Math.abs(rawFirstAnswer - ttftMs) >= 250)
      ? rawFirstAnswer
      : null;

  const totalDurationMs =
    input.startMs !== null && input.endMs !== null && input.endMs > input.startMs
      ? input.endMs - input.startMs
      : null;
  const mergedGenMs = sumMergedIntervalDurationMs(generationIntervals);
  const generationDurationMs = mergedGenMs > 0 ? mergedGenMs : null;
  const mergedToolMs = sumMergedIntervalDurationMs(toolIntervals);
  const toolDurationMs = mergedToolMs > 0 ? mergedToolMs : null;

  const effectiveGenMs =
    generationDurationMs !== null && generationDurationMs >= MIN_TPS_DURATION_MS
      ? generationDurationMs
      : totalDurationMs;
  const generationTps = computeRate(input.outputTokens, effectiveGenMs);
  const endToEndTps = computeRate(input.outputTokens, totalDurationMs);

  const cacheHitPercent =
    input.inputTokens !== null && input.inputTokens > 0 && input.cachedInputTokens !== null
      ? Math.min(100, (input.cachedInputTokens / input.inputTokens) * 100)
      : null;

  return {
    providerTurnId: input.providerTurnId,
    runId: input.runId,
    status: input.status,
    ttftMs,
    firstAnswerMs,
    generationDurationMs,
    toolDurationMs,
    totalDurationMs,
    inputTokens: input.inputTokens,
    cachedInputTokens: input.cachedInputTokens,
    cacheCreationTokens: input.cacheCreationTokens,
    cacheHitPercent,
    outputTokens: input.outputTokens,
    reasoningTokens: input.reasoningTokens,
    generationTps,
    endToEndTps,
    usageStatus: input.usageStatus,
  };
}

export function deriveTurnTelemetryIndex(
  projection: TurnTelemetryProjectionInput | null | undefined,
): TurnTelemetryIndex {
  const byProviderTurnId = new Map<ProviderTurnId, TurnTelemetrySnapshot>();
  const byRunId = new Map<RunId, TurnTelemetrySnapshot>();
  if (!projection || projection.providerTurns.length === 0) {
    return {
      byProviderTurnId,
      byRunId,
      latest: null,
      latestWithCache: null,
      sessionCacheHitPercent: null,
      sessionCacheTurnCount: 0,
    };
  }

  const runsById = new Map(projection.runs.map((run) => [run.id, run]));
  const attemptsById = new Map(projection.attempts.map((attempt) => [attempt.id, attempt]));
  const itemsByTurnId = new Map<ProviderTurnId, ThreadStructureTurnItem[]>();
  const itemsByRunId = new Map<RunId, ThreadStructureTurnItem[]>();

  for (const item of projection.turnItems) {
    if (item.providerTurnId !== null) {
      const list = itemsByTurnId.get(item.providerTurnId);
      if (list) list.push(item);
      else itemsByTurnId.set(item.providerTurnId, [item]);
    }
    if (item.runId !== null) {
      const list = itemsByRunId.get(item.runId);
      if (list) list.push(item);
      else itemsByRunId.set(item.runId, [item]);
    }
  }

  const turnsByRunId = new Map<RunId, OrchestrationV2ProviderTurn[]>();
  let latest: TurnTelemetrySnapshot | null = null;
  let latestSortMs = -1;
  let latestWithCache: TurnTelemetrySnapshot | null = null;
  let latestCacheSortMs = -1;
  let totalCacheInput = 0;
  let totalCacheRead = 0;
  let sessionCacheTurnCount = 0;

  for (const turn of projection.providerTurns) {
    const attempt = turn.runAttemptId !== null ? attemptsById.get(turn.runAttemptId) : undefined;
    const run = attempt !== undefined ? runsById.get(attempt.runId) : undefined;
    const runId = run?.id ?? attempt?.runId ?? null;
    const turnItems = itemsByTurnId.get(turn.id) ?? [];
    const startMs = resolveTurnBaselineMs(turn, attempt, run);
    const endMs = toEpochMs(turn.completedAt) ?? toEpochMs(attempt?.completedAt);
    const usage = resolveTurnUsage(turn);

    const snapshot = buildSnapshot({
      providerTurnId: turn.id,
      runId,
      status: turn.status,
      startMs,
      endMs,
      items: turnItems,
      ...usage,
    });
    byProviderTurnId.set(turn.id, snapshot);

    const sortMs = endMs ?? startMs ?? 0;
    if (sortMs >= latestSortMs) {
      latestSortMs = sortMs;
      latest = snapshot;
    }
    if (
      snapshot.cacheHitPercent !== null &&
      snapshot.inputTokens !== null &&
      snapshot.inputTokens > 0
    ) {
      totalCacheInput += snapshot.inputTokens;
      totalCacheRead += snapshot.cachedInputTokens ?? 0;
      sessionCacheTurnCount += 1;
      if (sortMs >= latestCacheSortMs) {
        latestCacheSortMs = sortMs;
        latestWithCache = snapshot;
      }
    }

    if (runId !== null) {
      const list = turnsByRunId.get(runId);
      if (list) list.push(turn);
      else turnsByRunId.set(runId, [turn]);
    }
  }

  for (const [runId, turns] of turnsByRunId) {
    if (turns.length === 1) {
      const single = byProviderTurnId.get(turns[0]!.id);
      if (single) byRunId.set(runId, single);
      continue;
    }
    const ordered = turns.toSorted((left, right) => left.ordinal - right.ordinal);
    const firstTurn = ordered[0]!;
    const lastTurn = ordered[ordered.length - 1]!;
    const run = runsById.get(runId);
    const firstAttempt =
      firstTurn.runAttemptId !== null ? attemptsById.get(firstTurn.runAttemptId) : undefined;
    const startMs = resolveTurnBaselineMs(firstTurn, firstAttempt, run);
    const endMs = toEpochMs(lastTurn.completedAt) ?? toEpochMs(run?.completedAt);

    let inputTokens: number | null = null;
    let cachedInputTokens: number | null = null;
    let cacheCreationTokens: number | null = null;
    let outputTokens: number | null = null;
    let reasoningTokens: number | null = null;
    let usageStatus: "complete" | "partial" | "unavailable" | null = null;

    for (const turn of ordered) {
      const usage = resolveTurnUsage(turn);
      if (usage.inputTokens !== null) inputTokens = (inputTokens ?? 0) + usage.inputTokens;
      if (usage.cachedInputTokens !== null) {
        cachedInputTokens = (cachedInputTokens ?? 0) + usage.cachedInputTokens;
      }
      if (usage.cacheCreationTokens !== null) {
        cacheCreationTokens = (cacheCreationTokens ?? 0) + usage.cacheCreationTokens;
      }
      if (usage.outputTokens !== null) outputTokens = (outputTokens ?? 0) + usage.outputTokens;
      if (usage.reasoningTokens !== null) {
        reasoningTokens = (reasoningTokens ?? 0) + usage.reasoningTokens;
      }
      if (usage.usageStatus === "complete") {
        usageStatus ??= "complete";
      } else if (usage.usageStatus === "partial") {
        usageStatus = "partial";
      } else if (usage.usageStatus === "unavailable" && usageStatus === null) {
        usageStatus = "unavailable";
      }
    }

    byRunId.set(
      runId,
      buildSnapshot({
        providerTurnId: lastTurn.id,
        runId,
        status: lastTurn.status,
        startMs,
        endMs,
        items: itemsByRunId.get(runId) ?? [],
        inputTokens,
        cachedInputTokens,
        cacheCreationTokens,
        outputTokens,
        reasoningTokens,
        usageStatus,
      }),
    );
  }

  const sessionCacheHitPercent =
    totalCacheInput > 0 ? Math.min(100, (totalCacheRead / totalCacheInput) * 100) : null;

  return {
    byProviderTurnId,
    byRunId,
    latest,
    latestWithCache,
    sessionCacheHitPercent,
    sessionCacheTurnCount,
  };
}

export function lookupTurnTelemetry(
  index: TurnTelemetryIndex | null | undefined,
  target: {
    readonly providerTurnId?: ProviderTurnId | null | undefined;
    readonly runId?: RunId | null | undefined;
  },
): TurnTelemetrySnapshot | null {
  if (!index) return null;
  if (target.runId != null) {
    const byRun = index.byRunId.get(target.runId);
    if (byRun) return byRun;
  }
  if (target.providerTurnId != null) {
    return index.byProviderTurnId.get(target.providerTurnId) ?? null;
  }
  return null;
}

export function hasVisibleTurnTelemetry(snapshot: TurnTelemetrySnapshot | null): boolean {
  return snapshot !== null && (snapshot.ttftMs !== null || snapshot.generationTps !== null);
}

export function formatLatencyMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0ms";
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1_000;
  if (seconds < 60) {
    return `${seconds.toFixed(1)}s`;
  }
  const wholeMinutes = Math.floor(seconds / 60);
  const remainderSeconds = Math.round(seconds % 60);
  return remainderSeconds === 60
    ? `${wholeMinutes + 1}m`
    : remainderSeconds === 0
      ? `${wholeMinutes}m`
      : `${wholeMinutes}m ${remainderSeconds}s`;
}

export function formatTps(tps: number): string {
  if (!Number.isFinite(tps) || tps <= 0) return "0 t/s";
  return tps >= 100 ? `${Math.round(tps)} t/s` : `${tps.toFixed(1)} t/s`;
}

export function formatCompactTokenCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  if (value < 1_000) return `${Math.round(value)}`;
  if (value < 10_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  if (value < 999_500) return `${Math.round(value / 1_000)}k`;
  return `${(value / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}m`;
}

const ROUTE_PREFIX_TO_DRIVER: Readonly<Record<string, ProviderDriverKind>> = {
  antigravity: "antigravity" as ProviderDriverKind,
  "agy-cli": "antigravity" as ProviderDriverKind,
  codex: "codex" as ProviderDriverKind,
  openai: "codex" as ProviderDriverKind,
  claude: "claudeAgent" as ProviderDriverKind,
  anthropic: "claudeAgent" as ProviderDriverKind,
  cursor: "cursor" as ProviderDriverKind,
  grok: "grok" as ProviderDriverKind,
  xai: "grok" as ProviderDriverKind,
  opencode: "opencode" as ProviderDriverKind,
  "opencode-go": "opencode" as ProviderDriverKind,
};

const NON_CLAUDE_MODEL_PREFIXES = [
  "glm-",
  "glm4",
  "glm5",
  "deepseek",
  "qwen",
  "kimi",
  "moonshot",
  "minimax",
  "doubao",
  "gpt-",
  "o1",
  "o3",
  "o4",
  "gemini-",
  "grok-",
  "llama",
  "mistral",
];

function stripContextSuffix(model: string): string {
  return model.trim().replace(/\[[^\]]+\]$/, "");
}

export function parseModelQuotaTarget(
  model: string | null | undefined,
): ParsedModelQuotaTarget | null {
  if (!model?.trim()) return null;
  const raw = model.trim();
  const normalized = stripContextSuffix(raw);
  const slashIndex = normalized.indexOf("/");
  if (slashIndex > 0) {
    const routePrefix = normalized.slice(0, slashIndex).trim().toLowerCase();
    const bareModel = normalized.slice(slashIndex + 1).trim();
    const targetDriver = ROUTE_PREFIX_TO_DRIVER[routePrefix] ?? null;
    return {
      raw,
      normalized,
      routePrefix,
      bareModel: bareModel || normalized,
      targetDriver,
      externalVendor: targetDriver === null ? routePrefix : null,
    };
  }
  return {
    raw,
    normalized,
    routePrefix: null,
    bareModel: normalized,
    targetDriver: null,
    externalVendor: null,
  };
}

function isNonClaudeModelOnClaudeDriver(
  driver: ProviderDriverKind | null,
  parsed: ParsedModelQuotaTarget | null,
): boolean {
  if (driver !== "claudeAgent" || parsed === null) return false;
  if (parsed.externalVendor !== null) return true;
  if (parsed.targetDriver !== null && parsed.targetDriver !== "claudeAgent") return true;
  const lower = parsed.bareModel.toLowerCase();
  return NON_CLAUDE_MODEL_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

function isCustomApiInstance(provider: ServerProvider | undefined): boolean {
  if (!provider) return false;
  if (provider.usageLimits?.unavailable?.reason === "unsupported") return true;
  const authLabel = provider.auth.label?.toLowerCase() ?? "";
  return authLabel.includes("custom api") || authLabel.includes("api key");
}

const WINDOW_KIND_PRIORITY: Record<ServerProviderUsageWindow["kind"], number> = {
  session: 0,
  weekly: 1,
  monthly: 2,
  other: 3,
};

const DRIVER_NATIVE_PROVIDER_IDS: Readonly<Record<string, ReadonlyArray<string>>> = {
  claudeAgent: ["claude", "anthropic"],
  codex: ["codex", "openai"],
  antigravity: ["antigravity", "agy-cli"],
  cursor: ["cursor"],
  grok: ["grok", "xai"],
  opencode: ["opencode", "opencode-go"],
};

function matchesActiveModel(
  window: ServerProviderUsageWindow,
  driver: ServerProvider["driver"] | null,
  model: string | null | undefined,
): boolean {
  if (!model) return true;
  const parsed = parseModelQuotaTarget(model);
  const bare = parsed?.bareModel ?? model;
  const bareLower = bare.toLowerCase();
  const normalizedLower = (parsed?.normalized ?? model).toLowerCase();

  if (
    window.modelIds !== undefined &&
    !window.modelIds.some(
      (id) =>
        id === model ||
        id.toLowerCase() === normalizedLower ||
        stripContextSuffix(id).toLowerCase() === bareLower,
    )
  ) {
    return false;
  }
  if (window.providerIds !== undefined) {
    const prefix = parsed?.routePrefix ?? "";
    if (prefix) {
      if (!window.providerIds.some((id) => id.toLowerCase() === prefix)) {
        return false;
      }
    } else if (driver !== null) {
      const nativeIds = DRIVER_NATIVE_PROVIDER_IDS[String(driver)] ?? [
        String(driver).toLowerCase(),
      ];
      if (!window.providerIds.some((id) => nativeIds.includes(id.toLowerCase()))) {
        return false;
      }
    }
  }
  if (driver === "antigravity") {
    const idLower = window.id.toLowerCase();
    if (bareLower.includes("argon") && idLower.startsWith("gemini-carbon-")) return false;
    if (bareLower.includes("carbon") && idLower.startsWith("gemini-argon-")) return false;
    const family = bareLower.match(/^(gemini|claude|gpt)-/)?.[1];
    const pool = idLower.match(/^(gemini|claude|gpt|3p)-/)?.[1];
    if (family !== undefined && pool !== undefined) {
      return pool === family || (pool === "3p" && (family === "claude" || family === "gpt"));
    }
  }
  return true;
}

function modelSpecificPoolBonus(
  window: ServerProviderUsageWindow,
  driver: ServerProvider["driver"] | null,
  activeModel: string | null | undefined,
): number {
  if (driver !== "antigravity" || !activeModel) return 0;
  const bareLower = (parseModelQuotaTarget(activeModel)?.bareModel ?? activeModel).toLowerCase();
  const idLower = window.id.toLowerCase();
  if (bareLower.includes("argon") && idLower.startsWith("gemini-argon-")) return -1;
  if (bareLower.includes("carbon") && idLower.startsWith("gemini-carbon-")) return -1;
  return 0;
}

export function selectPrimaryUsageWindows(input: {
  readonly limits: ServerProviderUsageLimits | null | undefined;
  readonly driver: ServerProvider["driver"] | null;
  readonly activeModel?: string | null | undefined;
  readonly maxInline?: number;
}): {
  readonly inline: ReadonlyArray<ServerProviderUsageWindow>;
  readonly sibling: ReadonlyArray<ServerProviderUsageWindow>;
  readonly all: ReadonlyArray<ServerProviderUsageWindow>;
  readonly overflowCount: number;
} {
  const all = input.limits?.windows ?? [];
  if (all.length === 0) return { inline: [], sibling: [], all: [], overflowCount: 0 };
  const maxInline = input.maxInline ?? 2;
  const matching = all.filter((window) =>
    matchesActiveModel(window, input.driver, input.activeModel),
  );
  const pool = matching.length > 0 ? matching : all;
  const ranked = pool.toSorted((left, right) => {
    const kindDiff = WINDOW_KIND_PRIORITY[left.kind] - WINDOW_KIND_PRIORITY[right.kind];
    if (kindDiff !== 0) return kindDiff;
    const bonusDiff =
      modelSpecificPoolBonus(left, input.driver, input.activeModel) -
      modelSpecificPoolBonus(right, input.driver, input.activeModel);
    if (bonusDiff !== 0) return bonusDiff;
    return remainingPercent(left) - remainingPercent(right);
  });
  // Pick at most one primary window per cadence (e.g. one session + one weekly) before doubling up,
  // so 5h & 7d stay paired on the bar while secondary weekly pools sit cleanly under Other model pools.
  const inline: ServerProviderUsageWindow[] = [];
  const seenKinds = new Set<ServerProviderUsageWindow["kind"]>();
  for (const window of ranked) {
    if (inline.length >= maxInline) break;
    if (!seenKinds.has(window.kind)) {
      inline.push(window);
      seenKinds.add(window.kind);
    }
  }
  for (const window of ranked) {
    if (inline.length >= maxInline) break;
    if (!inline.some((entry) => entry.id === window.id)) {
      inline.push(window);
    }
  }
  const inlineIds = new Set(inline.map((window) => window.id));
  const sibling = all.filter((window) => !inlineIds.has(window.id));
  return {
    inline,
    sibling,
    all,
    overflowCount: sibling.length,
  };
}

function accountProviderIds(account: UsageLimitSourceAccount): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const window of account.usageLimits.windows) {
    for (const id of window.providerIds ?? []) {
      const normalized = id.trim().toLowerCase();
      if (normalized) ids.add(normalized);
    }
  }
  return ids;
}

function formatSourceAccountPlan(plan: string | undefined, totalMatches: number): string | null {
  const trimmed = plan?.trim() || null;
  if (totalMatches > 1) {
    return trimmed ? `${trimmed} · ${totalMatches} accts` : `${totalMatches} accts`;
  }
  return trimmed;
}

function normalizeEmail(value: string | null | undefined): string | null {
  const trimmed = value?.trim().toLowerCase();
  return trimmed && trimmed.includes("@") ? trimmed : null;
}

function normalizeWorkspaceId(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

interface AccountIdentityRef {
  readonly email: string | null | undefined;
  readonly workspaceId: string | null | undefined;
}

function buildKnownWorkspacesByEmail(
  entries: Iterable<AccountIdentityRef>,
): ReadonlyMap<string, ReadonlySet<string>> {
  const byEmail = new Map<string, Set<string>>();
  for (const entry of entries) {
    const email = normalizeEmail(entry.email);
    const workspaceId = normalizeWorkspaceId(entry.workspaceId);
    if (email !== null && workspaceId !== null) {
      let workspaces = byEmail.get(email);
      if (!workspaces) {
        workspaces = new Set();
        byEmail.set(email, workspaces);
      }
      workspaces.add(workspaceId);
    }
  }
  return byEmail;
}

function resolveAccountIdentityKey(
  entry: AccountIdentityRef,
  knownWorkspacesByEmail: ReadonlyMap<string, ReadonlySet<string>>,
): string | null {
  const email = normalizeEmail(entry.email);
  if (email === null) return null;
  const workspaceId = normalizeWorkspaceId(entry.workspaceId);
  if (workspaceId !== null) return `${email}:${workspaceId}`;
  const known = knownWorkspacesByEmail.get(email);
  if (!known || known.size === 0) return email;
  if (known.size === 1) {
    const [onlyWorkspaceId] = known;
    return `${email}:${onlyWorkspaceId}`;
  }
  return null;
}

function isSameAccountIdentity(
  left: AccountIdentityRef,
  right: AccountIdentityRef,
  knownWorkspacesByEmail: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  const leftKey = resolveAccountIdentityKey(left, knownWorkspacesByEmail);
  if (leftKey === null) return false;
  return leftKey === resolveAccountIdentityKey(right, knownWorkspacesByEmail);
}

function emailLocalPart(email: string): string {
  const atIndex = email.indexOf("@");
  return atIndex > 0 ? email.slice(0, atIndex) : email;
}

function isGenericAccountDisplayName(
  displayName: string | undefined,
  driver: ProviderDriverKind,
  sourceLabel: string | undefined,
): boolean {
  const trimmed = displayName?.trim().toLowerCase();
  if (!trimmed) return true;
  if (trimmed === String(driver).toLowerCase()) return true;
  if (sourceLabel && trimmed === sourceLabel.trim().toLowerCase()) return true;
  return (
    trimmed === "antigravity" ||
    trimmed === "agy-cli" ||
    trimmed === "codex" ||
    trimmed === "claude" ||
    trimmed === "claude code" ||
    trimmed === "cursor" ||
    trimmed === "grok" ||
    trimmed === "opencode" ||
    trimmed === "zcode"
  );
}

function computePrimaryRemaining(
  limits: ServerProviderUsageLimits,
  driver: ServerProvider["driver"],
  activeModel: string | null | undefined,
): number | null {
  const picked = selectPrimaryUsageWindows({ limits, driver, activeModel, maxInline: 2 });
  if (picked.inline.length === 0) return null;
  return picked.inline.reduce((min, window) => Math.min(min, remainingPercent(window)), 100);
}

function buildSourceAccountOptions(
  candidates: ReadonlyArray<{
    readonly key: string;
    readonly source: UsageLimitSourceSnapshot;
    readonly account: UsageLimitSourceAccount;
    readonly isBoundMatch: boolean;
  }>,
  activeModel: string | null | undefined,
): ReadonlyArray<QuotaAccountOption> {
  const localPartCounts = new Map<string, number>();
  const fullEmailCounts = new Map<string, number>();
  for (const candidate of candidates) {
    const email = normalizeEmail(candidate.account.email);
    if (!email) continue;
    const local = emailLocalPart(email);
    localPartCounts.set(local, (localPartCounts.get(local) ?? 0) + 1);
    fullEmailCounts.set(email, (fullEmailCounts.get(email) ?? 0) + 1);
  }

  return candidates.map((candidate, index) => {
    const email = candidate.account.email?.trim() || null;
    const normalizedEmail = normalizeEmail(email);
    const workspaceId = normalizeWorkspaceId(candidate.account.workspaceId);
    const sourceLabel =
      candidate.source.kind === "magpie" ? "Magpie" : candidate.source.label || null;
    const customAlias = !isGenericAccountDisplayName(
      candidate.account.displayName,
      candidate.account.driver,
      sourceLabel ?? undefined,
    )
      ? candidate.account.displayName!.trim()
      : null;

    let label: string;
    if (customAlias) {
      label = customAlias;
    } else if (email && normalizedEmail) {
      const local = emailLocalPart(email);
      const duplicateFullEmail = (fullEmailCounts.get(normalizedEmail) ?? 0) > 1;
      const duplicateLocal = (localPartCounts.get(emailLocalPart(normalizedEmail)) ?? 0) > 1;
      if (duplicateFullEmail && workspaceId) {
        label = `${local} · ${workspaceId}`;
      } else if (duplicateFullEmail && candidate.account.plan?.trim()) {
        label = `${local} · ${candidate.account.plan.trim()}`;
      } else if (duplicateLocal && !duplicateFullEmail) {
        label = email;
      } else {
        label = local;
      }
    } else {
      label =
        candidates.length > 1
          ? `Account ${index + 1}`
          : candidate.account.displayName?.trim() || candidate.account.id;
    }

    const detail = email && workspaceId ? `${email} (${workspaceId})` : (email ?? workspaceId);

    return {
      key: candidate.key,
      label,
      detail,
      email,
      workspaceId,
      plan: candidate.account.plan?.trim() || null,
      sourceLabel,
      isBoundMatch: candidate.isBoundMatch,
      primaryRemaining: computePrimaryRemaining(
        candidate.account.usageLimits,
        candidate.account.driver,
        activeModel,
      ),
    };
  });
}

function scoreSourceAccount(
  account: UsageLimitSourceAccount,
  activeModel: string | null | undefined,
): number {
  const windows = account.usageLimits.windows;
  const matching = windows.filter((window) =>
    matchesActiveModel(window, account.driver, activeModel),
  );
  const pool = matching.length > 0 ? matching : windows;
  const hasSpecificBonus = pool.some(
    (window) => modelSpecificPoolBonus(window, account.driver, activeModel) < 0,
  );
  const maxUsed = pool.reduce((max, window) => Math.max(max, window.usedPercent), 0);
  const minRemaining = pool.reduce((min, window) => Math.min(min, remainingPercent(window)), 100);
  let score = 0;
  if (hasSpecificBonus) score += 1_000;
  // Prefer actively used accounts that still have healthy headroom over idle standby,
  // while never rewarding nearly-exhausted accounts (<=10% left) above healthy ones.
  if (maxUsed > 0 && minRemaining > 10) score += 500 + minRemaining;
  else if (minRemaining > 10) score += 300 + minRemaining;
  else if (minRemaining > 0) score += 100 + minRemaining;
  return score;
}

interface ResolvedSourceAccount {
  readonly key: string;
  readonly source: UsageLimitSourceSnapshot;
  readonly account: UsageLimitSourceAccount;
  readonly label: string;
  readonly plan: string | null;
  readonly activeAccountPlan: string | null;
  readonly sourceLabel: string;
  readonly activeAccountLabel: string | null;
  readonly activeAccountDetail: string | null;
  readonly isBoundMatch: boolean;
  readonly isManualSelection: boolean;
  readonly availableAccounts: ReadonlyArray<QuotaAccountOption>;
}

function resolveUsableSourceAccount(input: {
  readonly sources: UsageLimitSourceSnapshots;
  readonly vendorPrefix?: string | null | undefined;
  readonly driver?: ProviderDriverKind | null | undefined;
  readonly activeModel?: string | null | undefined;
  readonly boundEmail?: string | null | undefined;
  readonly boundWorkspaceId?: string | null | undefined;
  readonly boundFingerprint?: string | null | undefined;
  readonly peerIdentities?: ReadonlyArray<AccountIdentityRef> | undefined;
  readonly preferredAccountKey?: string | null | undefined;
}): ResolvedSourceAccount | null {
  const vendor = input.vendorPrefix?.trim().toLowerCase() || null;
  const driver = input.driver ?? null;
  const nativeDriverIds =
    driver !== null
      ? new Set(DRIVER_NATIVE_PROVIDER_IDS[String(driver)] ?? [String(driver).toLowerCase()])
      : null;
  const targetEmail = normalizeEmail(input.boundEmail);
  const targetWorkspaceId = normalizeWorkspaceId(input.boundWorkspaceId);
  const targetFingerprint = input.boundFingerprint?.trim() || null;
  const preferredKey = input.preferredAccountKey?.trim() || null;

  const matchedEntries: Array<{
    readonly key: string;
    readonly source: UsageLimitSourceSnapshot;
    readonly account: UsageLimitSourceAccount;
  }> = [];

  for (const source of input.sources) {
    for (const account of source.accounts) {
      if (limitsNotice(account.usageLimits) !== null || account.usageLimits.windows.length === 0) {
        continue;
      }
      const providerIds = accountProviderIds(account);
      let matched = false;
      if (vendor !== null) {
        matched =
          providerIds.has(vendor) ||
          account.id.toLowerCase().startsWith(`${vendor}:`) ||
          (vendor === "antigravity" && providerIds.has("agy-cli")) ||
          (vendor === "agy-cli" && providerIds.has("antigravity"));
      } else if (driver !== null && account.driver === driver) {
        if (providerIds.size === 0) {
          matched = true;
        } else if (nativeDriverIds !== null) {
          matched = [...providerIds].some((id) => nativeDriverIds.has(id));
        }
      }
      if (!matched) continue;
      matchedEntries.push({
        key: `${source.id}:${account.id}`,
        source,
        account,
      });
    }
  }

  if (matchedEntries.length === 0) return null;

  const knownWorkspacesByEmail = buildKnownWorkspacesByEmail([
    ...(input.peerIdentities ?? []),
    { email: targetEmail, workspaceId: targetWorkspaceId },
    ...matchedEntries.map((entry) => ({
      email: entry.account.email,
      workspaceId: entry.account.workspaceId,
    })),
  ]);

  const candidates = matchedEntries.map(({ key, source, account }) => {
    const accountFingerprint = account.usageLimits.credentialFingerprint?.trim() || null;
    const isBoundMatch =
      isSameAccountIdentity(
        { email: targetEmail, workspaceId: targetWorkspaceId },
        { email: account.email, workspaceId: account.workspaceId },
        knownWorkspacesByEmail,
      ) ||
      (targetFingerprint !== null &&
        accountFingerprint === targetFingerprint &&
        (targetWorkspaceId === null ||
          normalizeWorkspaceId(account.workspaceId) === null ||
          normalizeWorkspaceId(account.workspaceId) === targetWorkspaceId));
    return {
      key,
      source,
      account,
      isBoundMatch,
      score: scoreSourceAccount(account, input.activeModel),
    };
  });
  candidates.sort((left, right) => {
    if (left.isBoundMatch !== right.isBoundMatch) return left.isBoundMatch ? -1 : 1;
    return right.score - left.score;
  });

  const manualMatch =
    preferredKey !== null
      ? candidates.find((candidate) => candidate.key === preferredKey)
      : undefined;
  const winner = manualMatch ?? candidates[0]!;
  const availableAccounts = buildSourceAccountOptions(candidates, input.activeModel);
  const activeOption = availableAccounts.find((option) => option.key === winner.key) ?? null;
  const label =
    winner.account.displayName?.trim() || winner.source.label || String(winner.account.driver);
  return {
    key: winner.key,
    source: winner.source,
    account: winner.account,
    label,
    plan: formatSourceAccountPlan(winner.account.plan, candidates.length),
    activeAccountPlan: winner.account.plan?.trim() || null,
    sourceLabel: winner.source.kind === "magpie" ? "Magpie" : winner.source.label,
    activeAccountLabel: activeOption?.label ?? null,
    activeAccountDetail: activeOption?.detail ?? null,
    isBoundMatch: winner.isBoundMatch,
    isManualSelection: manualMatch !== undefined,
    availableAccounts,
  };
}

function collectOtherActiveSubscriptions(
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
  excludeInstanceId: ProviderInstanceId | null,
): ReadonlyArray<ActiveSubscriptionSummary> {
  const seenPools = new Set<string>();
  const summaries: ActiveSubscriptionSummary[] = [];
  for (const provider of providers) {
    if (!provider.enabled || !provider.installed) continue;
    if (excludeInstanceId !== null && provider.instanceId === excludeInstanceId) continue;
    const report = collectProviderUsageLimits(provider.instanceId, providers, sources, now);
    const account = report?.accounts.find((entry) => entry.instanceId === provider.instanceId);
    const limits = account?.limits ?? provider.usageLimits;
    if (!limits || limitsNotice(limits) !== null || limits.windows.length === 0) continue;
    const poolKey = `driver:${provider.driver}`;
    if (seenPools.has(poolKey)) continue;
    seenPools.add(poolKey);
    const picked = selectPrimaryUsageWindows({ limits, driver: provider.driver, maxInline: 2 });
    summaries.push({
      instanceId: String(provider.instanceId),
      driver: provider.driver,
      label: account?.displayName ?? provider.displayName ?? String(provider.driver),
      plan: account?.plan ?? provider.auth.label ?? null,
      windows: picked.inline,
    });
  }

  // Also include active hub/Magpie subscriptions (e.g. ZCode, Codex, Antigravity) grouped by vendor pool.
  const groupedSources = new Map<
    string,
    Array<{
      readonly source: UsageLimitSourceSnapshot;
      readonly account: UsageLimitSourceAccount;
    }>
  >();
  for (const source of sources) {
    for (const account of source.accounts) {
      if (limitsNotice(account.usageLimits) !== null || account.usageLimits.windows.length === 0) {
        continue;
      }
      const providerIds = [...accountProviderIds(account)];
      const vendorKey = providerIds[0] ?? String(account.driver);
      const nativeKey = `driver:${account.driver}`;
      if (providerIds.length === 0 && seenPools.has(nativeKey)) {
        continue;
      }
      if (
        providerIds.length > 0 &&
        (DRIVER_NATIVE_PROVIDER_IDS[String(account.driver)] ?? []).includes(vendorKey) &&
        seenPools.has(nativeKey)
      ) {
        continue;
      }
      const list = groupedSources.get(vendorKey);
      if (list) list.push({ source, account });
      else groupedSources.set(vendorKey, [{ source, account }]);
    }
  }

  for (const [vendorKey, entries] of groupedSources) {
    if (seenPools.has(`vendor:${vendorKey}`)) continue;
    seenPools.add(`vendor:${vendorKey}`);
    const ranked = entries.toSorted(
      (left, right) =>
        scoreSourceAccount(right.account, null) - scoreSourceAccount(left.account, null),
    );
    const winner = ranked[0]!;
    const picked = selectPrimaryUsageWindows({
      limits: winner.account.usageLimits,
      driver: winner.account.driver,
      maxInline: 2,
    });
    if (picked.inline.length === 0) continue;
    summaries.push({
      instanceId: `${winner.source.id}:${winner.account.id}`,
      driver: winner.account.driver,
      label: winner.account.displayName?.trim() || vendorKey,
      plan: formatSourceAccountPlan(winner.account.plan, entries.length),
      windows: picked.inline,
    });
  }

  return summaries;
}

function resolveUsableProviderForDriver(input: {
  readonly driver: ProviderDriverKind;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly now: number;
}): {
  readonly provider: ServerProvider;
  readonly limits: ServerProviderUsageLimits;
  readonly plan: string | null;
  readonly label: string;
} | null {
  for (const provider of input.providers) {
    if (provider.driver !== input.driver || !provider.enabled || !provider.installed) continue;
    const report = collectProviderUsageLimits(
      provider.instanceId,
      input.providers,
      input.sources,
      input.now,
    );
    const account = report?.accounts.find((entry) => entry.instanceId === provider.instanceId);
    const limits = account?.limits ?? provider.usageLimits;
    if (!limits || limitsNotice(limits) !== null || limits.windows.length === 0) continue;
    return {
      provider,
      limits,
      plan: account?.plan ?? provider.auth.label ?? null,
      label: account?.displayName ?? provider.displayName ?? String(provider.driver),
    };
  }
  return null;
}

/** Stable persistence scope key for manual quota account selection. */
export function resolveQuotaAccountScopeKey(input: {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly providers: readonly ServerProvider[];
  readonly activeModel?: string | null | undefined;
}): string | null {
  const selected =
    input.providerInstanceId !== null
      ? input.providers.find((provider) => provider.instanceId === input.providerInstanceId)
      : undefined;
  const parsed = parseModelQuotaTarget(input.activeModel);
  const envPrefix = input.environmentId ? `env:${String(input.environmentId)}:` : "";
  if (parsed?.externalVendor) {
    return `${envPrefix}vendor:${parsed.externalVendor}`;
  }
  if (parsed?.targetDriver && selected && parsed.targetDriver !== selected.driver) {
    return `${envPrefix}driver:${String(parsed.targetDriver)}`;
  }
  if (
    selected &&
    isNonClaudeModelOnClaudeDriver(selected.driver, parsed) &&
    parsed &&
    !parsed.externalVendor &&
    parsed.bareModel.toLowerCase().startsWith("glm")
  ) {
    return `${envPrefix}vendor:zcode`;
  }
  if (selected) {
    return `${envPrefix}instance:${String(selected.instanceId)}`;
  }
  return null;
}

function filterOutNativeDuplicate(
  options: ReadonlyArray<QuotaAccountOption>,
  native: AccountIdentityRef,
  peerIdentities?: ReadonlyArray<AccountIdentityRef> | undefined,
  keepKey?: string | null | undefined,
): ReadonlyArray<QuotaAccountOption> {
  const nativeEmail = normalizeEmail(native.email);
  if (nativeEmail === null) return options;
  const knownWorkspacesByEmail = buildKnownWorkspacesByEmail([
    ...(peerIdentities ?? []),
    native,
    ...options,
  ]);
  return options.filter((option) => {
    if (keepKey && option.key === keepKey) return true;
    return !isSameAccountIdentity(native, option, knownWorkspacesByEmail);
  });
}

function buildSourceQuotaResolution(input: {
  readonly resolved: ResolvedSourceAccount;
  readonly modelLabel: string | null;
  readonly activeModel: string | null | undefined;
  readonly extraAccountOptions?: ReadonlyArray<QuotaAccountOption> | undefined;
  readonly dedupeNative?: AccountIdentityRef | undefined;
  readonly peerIdentities?: ReadonlyArray<AccountIdentityRef> | undefined;
}): Extract<ModelQuotaResolution, { readonly kind: "subscription" }> {
  const picked = selectPrimaryUsageWindows({
    limits: input.resolved.account.usageLimits,
    driver: input.resolved.account.driver,
    activeModel: input.activeModel,
    maxInline: 2,
  });
  const filteredSources = input.dedupeNative
    ? filterOutNativeDuplicate(
        input.resolved.availableAccounts,
        input.dedupeNative,
        input.peerIdentities,
        input.resolved.key,
      )
    : input.resolved.availableAccounts;
  const availableAccounts =
    input.extraAccountOptions && input.extraAccountOptions.length > 0
      ? [...input.extraAccountOptions, ...filteredSources]
      : filteredSources;
  return {
    kind: "subscription",
    label: input.resolved.label,
    plan: input.resolved.plan,
    activeAccountPlan: input.resolved.activeAccountPlan,
    modelLabel: input.modelLabel,
    driver: input.resolved.account.driver,
    matchedInstanceId: null,
    isRoutedMatch: true,
    sourceLabel: input.resolved.sourceLabel,
    activeAccountKey: input.resolved.key,
    activeAccountLabel: input.resolved.activeAccountLabel,
    activeAccountDetail: input.resolved.activeAccountDetail,
    isBoundAccountMatch: input.resolved.isBoundMatch,
    isManualAccountSelection: input.resolved.isManualSelection,
    availableAccounts,
    limits: input.resolved.account.usageLimits,
    primaryWindows: picked.inline,
    siblingWindows: picked.sibling,
    unavailableNotice: null,
  };
}

function makeNativeAccountOption(input: {
  readonly provider: ServerProvider;
  readonly limits: ServerProviderUsageLimits;
  readonly plan: string | null;
  readonly activeModel: string | null | undefined;
}): QuotaAccountOption {
  const email = input.provider.auth.email?.trim() || null;
  const workspaceId = normalizeWorkspaceId(input.provider.auth.workspaceId);
  const baseLabel = email
    ? emailLocalPart(email)
    : input.provider.displayName?.trim() || String(input.provider.driver);
  const label = workspaceId ? `${baseLabel} · ${workspaceId}` : baseLabel;
  const detail = email && workspaceId ? `${email} (${workspaceId})` : (email ?? workspaceId);
  return {
    key: `native:${String(input.provider.instanceId)}`,
    label,
    detail,
    email,
    workspaceId,
    plan: input.plan,
    sourceLabel: null,
    isBoundMatch: true,
    primaryRemaining: computePrimaryRemaining(
      input.limits,
      input.provider.driver,
      input.activeModel,
    ),
  };
}

/**
 * Resolves quota at model granularity first so custom-routed models (e.g. zcode/GLM-5.3 or
 * antigravity/gemini-4-argon through Magpie) match their exact subscription pool and never
 * misreport Claude Sub limits.
 */
export function resolveModelQuotaState(input: {
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly activeModel?: string | null | undefined;
  readonly preferredAccountKey?: string | null | undefined;
  readonly now: number;
}): ModelQuotaResolution {
  const selected =
    input.providerInstanceId !== null
      ? input.providers.find((provider) => provider.instanceId === input.providerInstanceId)
      : undefined;
  const parsed = parseModelQuotaTarget(input.activeModel);

  // 1. Third-party vendor prefix (e.g. zcode/GLM-5.3, workbuddy-ai/...) matched directly in Magpie/hub sources.
  if (parsed?.externalVendor) {
    const vendorSource = resolveUsableSourceAccount({
      sources: input.sources,
      vendorPrefix: parsed.externalVendor,
      activeModel: parsed.normalized,
      preferredAccountKey: input.preferredAccountKey,
    });
    if (vendorSource) {
      return buildSourceQuotaResolution({
        resolved: vendorSource,
        modelLabel: parsed.bareModel,
        activeModel: parsed.normalized,
      });
    }
  }

  // 2. Model explicitly names another provider prefix (e.g. antigravity/gemini-4-argon or codex/gpt-6-astra).
  if (parsed?.targetDriver && selected && parsed.targetDriver !== selected.driver) {
    const matchingDriverProvider = input.providers.find(
      (provider) =>
        provider.driver === parsed.targetDriver && provider.enabled && provider.installed,
    );
    const routed = resolveUsableProviderForDriver({
      driver: parsed.targetDriver,
      providers: input.providers,
      sources: input.sources,
      now: input.now,
    });
    const routedPeerIdentities = input.providers
      .filter((provider) => provider.driver === parsed.targetDriver && provider.enabled)
      .map((provider) => ({
        email: provider.auth.email,
        workspaceId: provider.auth.workspaceId,
      }));
    const routedSource = resolveUsableSourceAccount({
      sources: input.sources,
      vendorPrefix: parsed.routePrefix,
      driver: parsed.targetDriver,
      activeModel: parsed.bareModel,
      boundEmail: routed?.provider.auth.email ?? matchingDriverProvider?.auth.email,
      boundWorkspaceId:
        routed?.provider.auth.workspaceId ?? matchingDriverProvider?.auth.workspaceId,
      boundFingerprint:
        routed?.limits.credentialFingerprint ??
        matchingDriverProvider?.usageLimits?.credentialFingerprint,
      peerIdentities: routedPeerIdentities,
      preferredAccountKey: input.preferredAccountKey,
    });
    if (routed) {
      const nativeOption = makeNativeAccountOption({
        provider: routed.provider,
        limits: routed.limits,
        plan: routed.plan,
        activeModel: parsed.bareModel,
      });
      const nonDuplicateSources = routedSource
        ? filterOutNativeDuplicate(
            routedSource.availableAccounts,
            {
              email: routed.provider.auth.email,
              workspaceId: routed.provider.auth.workspaceId,
            },
            routedPeerIdentities,
          )
        : [];
      if (routedSource?.isManualSelection && input.preferredAccountKey !== nativeOption.key) {
        return buildSourceQuotaResolution({
          resolved: routedSource,
          modelLabel: parsed.bareModel,
          activeModel: parsed.bareModel,
          extraAccountOptions: [nativeOption],
          dedupeNative: {
            email: routed.provider.auth.email,
            workspaceId: routed.provider.auth.workspaceId,
          },
          peerIdentities: routedPeerIdentities,
        });
      }
      const picked = selectPrimaryUsageWindows({
        limits: routed.limits,
        driver: routed.provider.driver,
        activeModel: parsed.bareModel,
        maxInline: 2,
      });
      return {
        kind: "subscription",
        label: routed.label,
        plan: routed.plan,
        activeAccountPlan: routed.plan,
        modelLabel: parsed.bareModel,
        driver: routed.provider.driver,
        matchedInstanceId: routed.provider.instanceId,
        isRoutedMatch: true,
        activeAccountKey: nativeOption.key,
        activeAccountLabel: nativeOption.label,
        activeAccountDetail: nativeOption.detail,
        isBoundAccountMatch: true,
        isManualAccountSelection: false,
        availableAccounts: [nativeOption, ...nonDuplicateSources],
        limits: routed.limits,
        primaryWindows: picked.inline,
        siblingWindows: picked.sibling,
        unavailableNotice: null,
      };
    }
    if (routedSource) {
      return buildSourceQuotaResolution({
        resolved: routedSource,
        modelLabel: parsed.bareModel,
        activeModel: parsed.bareModel,
      });
    }
  }

  // 3. Bare non-Claude model on Claude driver (e.g. GLM-5.3 without prefix): try Magpie vendor pool before unmetered fallback.
  const customEndpoint = isCustomApiInstance(selected);
  const foreignModel = isNonClaudeModelOnClaudeDriver(selected?.driver ?? null, parsed);
  if (selected && foreignModel && parsed && !parsed.externalVendor) {
    const lowerBare = parsed.bareModel.toLowerCase();
    const inferredVendor = lowerBare.startsWith("glm") ? "zcode" : null;
    if (inferredVendor) {
      const inferredSource = resolveUsableSourceAccount({
        sources: input.sources,
        vendorPrefix: inferredVendor,
        activeModel: `${inferredVendor}/${parsed.bareModel}`,
        preferredAccountKey: input.preferredAccountKey,
      });
      if (inferredSource) {
        return buildSourceQuotaResolution({
          resolved: inferredSource,
          modelLabel: parsed.bareModel,
          activeModel: `${inferredVendor}/${parsed.bareModel}`,
        });
      }
    }
  }

  // 4. Non-Claude or third-party vendor model with no matching quota source anywhere.
  if (selected && (foreignModel || (customEndpoint && parsed?.externalVendor !== null))) {
    const vendorLabel = parsed?.externalVendor ?? parsed?.routePrefix ?? "API";
    const hostLabel = selected.displayName?.trim() || String(selected.instanceId);
    return {
      kind: "unmetered-model",
      vendorLabel,
      modelLabel: parsed?.bareModel ?? null,
      hostLabel,
      reason: `Routed via ${vendorLabel} (${hostLabel}); no model-level subscription quota reported.`,
      otherSubscriptions: collectOtherActiveSubscriptions(
        input.providers,
        input.sources,
        input.now,
        selected.instanceId,
      ),
    };
  }

  if (!selected) return { kind: "none" };

  const activeModelForDriver = parsed?.bareModel ?? input.activeModel;
  const driverPeerIdentities = input.providers
    .filter((provider) => provider.driver === selected.driver && provider.enabled)
    .map((provider) => ({
      email: provider.auth.email,
      workspaceId: provider.auth.workspaceId,
    }));
  const driverSource = resolveUsableSourceAccount({
    sources: input.sources,
    driver: selected.driver,
    activeModel: activeModelForDriver,
    boundEmail: selected.auth.email,
    boundWorkspaceId: selected.auth.workspaceId,
    boundFingerprint: selected.usageLimits?.credentialFingerprint,
    peerIdentities: driverPeerIdentities,
    preferredAccountKey: input.preferredAccountKey,
  });

  // 5. Native subscription provider (if directly authenticated and usable).
  if (!customEndpoint) {
    const report = collectProviderUsageLimits(
      selected.instanceId,
      input.providers,
      input.sources,
      input.now,
    );
    const reportAccount = report?.accounts.find(
      (entry) => entry.instanceId === selected.instanceId,
    );
    const limits = reportAccount?.limits ?? selected.usageLimits ?? null;
    if (limits && limitsNotice(limits) === null && limits.windows.length > 0) {
      const plan = reportAccount?.plan ?? selected.auth.label ?? null;
      const nativeOption = makeNativeAccountOption({
        provider: selected,
        limits,
        plan,
        activeModel: activeModelForDriver,
      });
      const nonDuplicateSources = driverSource
        ? filterOutNativeDuplicate(
            driverSource.availableAccounts,
            {
              email: selected.auth.email,
              workspaceId: selected.auth.workspaceId,
            },
            driverPeerIdentities,
          )
        : [];
      if (driverSource?.isManualSelection && input.preferredAccountKey !== nativeOption.key) {
        return buildSourceQuotaResolution({
          resolved: driverSource,
          modelLabel: parsed?.bareModel ?? null,
          activeModel: activeModelForDriver,
          extraAccountOptions: [nativeOption],
          dedupeNative: {
            email: selected.auth.email,
            workspaceId: selected.auth.workspaceId,
          },
          peerIdentities: driverPeerIdentities,
        });
      }
      const picked = selectPrimaryUsageWindows({
        limits,
        driver: selected.driver,
        activeModel: activeModelForDriver,
        maxInline: 2,
      });
      return {
        kind: "subscription",
        label: reportAccount?.displayName ?? selected.displayName ?? String(selected.driver),
        plan,
        activeAccountPlan: plan,
        modelLabel: parsed?.bareModel ?? null,
        driver: selected.driver,
        matchedInstanceId: selected.instanceId,
        isRoutedMatch: false,
        activeAccountKey: nativeOption.key,
        activeAccountLabel: nativeOption.label,
        activeAccountDetail: nativeOption.detail,
        isBoundAccountMatch: true,
        isManualAccountSelection: false,
        availableAccounts: [nativeOption, ...nonDuplicateSources],
        limits,
        primaryWindows: picked.inline,
        siblingWindows: picked.sibling,
        unavailableNotice: null,
      };
    }
  }

  // 6. Hub / Magpie fallback matching this driver's own native quota pool (never bleeding zcode into Claude).
  if (driverSource) {
    return buildSourceQuotaResolution({
      resolved: driverSource,
      modelLabel: parsed?.bareModel ?? null,
      activeModel: activeModelForDriver,
    });
  }

  // 7. Custom API endpoint with no subscription quota for this model; still surface other active hub/local subscriptions.
  if (customEndpoint) {
    const hostLabel = selected.displayName?.trim() || String(selected.instanceId);
    return {
      kind: "unmetered-model",
      vendorLabel: parsed?.routePrefix ?? "API",
      modelLabel: parsed?.bareModel ?? null,
      hostLabel,
      reason: `${hostLabel} uses a custom API endpoint without subscription limits for this model.`,
      otherSubscriptions: collectOtherActiveSubscriptions(
        input.providers,
        input.sources,
        input.now,
        selected.instanceId,
      ),
    };
  }

  // 8. Native provider with an unavailable/offline notice.
  const fallbackLimits = selected.usageLimits ?? null;
  if (!fallbackLimits) return { kind: "none" };
  const notice = limitsNotice(fallbackLimits);
  if (!notice) return { kind: "none" };
  return {
    kind: "subscription",
    label: selected.displayName ?? String(selected.driver),
    plan: selected.auth.label ?? null,
    modelLabel: parsed?.bareModel ?? null,
    driver: selected.driver,
    matchedInstanceId: selected.instanceId,
    isRoutedMatch: false,
    limits: fallbackLimits,
    primaryWindows: [],
    siblingWindows: [],
    unavailableNotice: notice,
  };
}

export function deriveQuotaWindowMetrics(
  window: ServerProviderUsageWindow,
  now: number,
): QuotaWindowMetrics {
  const remaining = remainingPercent(window);
  const used = Math.max(0, Math.min(100, 100 - remaining));
  const timeRemaining = paceRemainingPercent(window, now);
  const pace = paceOf(window, now);
  const headroomDelta = timeRemaining !== null ? Math.round(remaining - timeRemaining) : null;
  const parsedReset = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  const resetsAtMs = Number.isFinite(parsedReset) ? parsedReset : null;
  const resetsInMs = resetsAtMs !== null && resetsAtMs > now ? resetsAtMs - now : null;

  let projectedRunwayMs: number | null = null;
  if (
    used >= 5 &&
    remaining > 0 &&
    timeRemaining !== null &&
    timeRemaining < 98 &&
    resetsInMs !== null &&
    typeof window.windowDurationMins === "number" &&
    window.windowDurationMins > 0
  ) {
    const windowMs = window.windowDurationMins * 60_000;
    const elapsedMs = windowMs * ((100 - timeRemaining) / 100);
    if (elapsedMs > 0) {
      const runwayMs = (remaining / used) * elapsedMs;
      if (Number.isFinite(runwayMs) && runwayMs > 0 && runwayMs < resetsInMs * 0.95) {
        projectedRunwayMs = runwayMs;
      }
    }
  }

  return {
    remaining,
    used,
    timeRemaining,
    pace,
    headroomDelta,
    resetsAtMs,
    resetsInMs,
    projectedRunwayMs,
  };
}

function toneForContextCategory(
  id: string | undefined,
  name: string,
  index: number,
): ContextSegmentTone {
  const key = (id ?? name).toLowerCase();
  if (key.includes("message")) return "sky";
  if (key.includes("mcp")) return "amber";
  if (key.includes("system_prompt") || key.includes("system prompt")) return "emerald";
  if (key.includes("system_tool") || key.includes("system tool")) return "violet";
  if (
    key.includes("skill") ||
    key.includes("memory") ||
    key.includes("agent") ||
    key.includes("custom")
  ) {
    return "slate";
  }
  const palette: readonly ContextSegmentTone[] = ["sky", "amber", "emerald", "violet", "slate"];
  return palette[index % palette.length] ?? "slate";
}

export function deriveContextWindowBreakdown(input: {
  readonly usage: ContextWindowSnapshot;
  readonly latestTurn: TurnTelemetrySnapshot | null;
  readonly sessionCacheHitPercent?: number | null | undefined;
  readonly sessionCacheTurnCount?: number | undefined;
  readonly turnCount: number;
  readonly toolCallCount: number;
  readonly skillCount: number;
}): ContextWindowBreakdown {
  const usedTokens = Math.max(0, Math.round(input.usage.usedTokens));
  const maxTokens =
    input.usage.maxTokens != null && input.usage.maxTokens > 0
      ? Math.round(input.usage.maxTokens)
      : null;
  const usedPercent =
    maxTokens !== null && input.usage.usedPercentage !== null
      ? Math.max(0, Math.min(100, input.usage.usedPercentage))
      : maxTokens !== null
        ? Math.min(100, (usedTokens / maxTokens) * 100)
        : null;
  const remainingTokens = maxTokens !== null ? Math.max(0, maxTokens - usedTokens) : null;
  const percentOfMax = (tokens: number) => (maxTokens !== null ? (tokens / maxTokens) * 100 : null);

  const autoCompactThreshold =
    input.usage.autoCompactThreshold != null && input.usage.autoCompactThreshold > 0
      ? Math.round(input.usage.autoCompactThreshold)
      : null;

  const snapInput = input.usage.lastInputTokens ?? input.usage.inputTokens ?? null;
  const snapCached = input.usage.lastCachedInputTokens ?? input.usage.cachedInputTokens ?? null;
  const turn = input.latestTurn;
  const lastCacheHitPercent =
    turn?.cacheHitPercent ??
    (snapInput !== null && snapInput > 0 && snapCached !== null
      ? Math.min(100, (snapCached / snapInput) * 100)
      : null);
  const sessionCacheHitPercent = input.sessionCacheHitPercent ?? null;
  const sessionCacheTurnCount = input.sessionCacheTurnCount ?? 0;

  const nativeBreakdown = input.usage.contextBreakdown ?? null;
  if (nativeBreakdown !== null && nativeBreakdown.categories.length > 0) {
    const segments: ContextBreakdownSegment[] = [];
    const deferredRows: ContextDeferredRow[] = [];
    let bufferTokens: number | null = null;
    let freeTokens: number | null = null;

    for (const [index, category] of nativeBreakdown.categories.entries()) {
      if (category.kind === "used") {
        if (category.tokens <= 0) continue;
        segments.push({
          id: category.id ?? `cat-${index}`,
          label: category.name,
          tokens: category.tokens,
          percentOfMax: percentOfMax(category.tokens),
          tone: toneForContextCategory(category.id, category.name, index),
        });
      } else if (category.kind === "buffer") {
        if (category.tokens > 0) bufferTokens = (bufferTokens ?? 0) + category.tokens;
      } else if (category.kind === "free") {
        freeTokens = (freeTokens ?? 0) + category.tokens;
      } else if (category.kind === "deferred") {
        if (category.tokens <= 0) continue;
        deferredRows.push({
          id: category.id ?? `deferred-${index}`,
          label: category.name,
          tokens: category.tokens,
        });
      }
    }

    const fallbackBuffer =
      maxTokens !== null && autoCompactThreshold !== null && autoCompactThreshold < maxTokens
        ? Math.max(0, maxTokens - autoCompactThreshold)
        : null;
    const autoCompactBufferTokens = bufferTokens ?? fallbackBuffer;
    const autoCompactBufferPercent =
      autoCompactBufferTokens !== null ? percentOfMax(autoCompactBufferTokens) : null;
    const freeSpaceTokens =
      freeTokens ??
      (remainingTokens !== null
        ? Math.max(0, remainingTokens - (autoCompactBufferTokens ?? 0))
        : null);
    const freeSpacePercent = freeSpaceTokens !== null ? percentOfMax(freeSpaceTokens) : null;

    return {
      mode: "categories",
      usedTokens,
      maxTokens,
      usedPercent,
      remainingTokens,
      autoCompactThreshold,
      autoCompactBufferTokens,
      autoCompactBufferPercent,
      freeSpaceTokens,
      freeSpacePercent,
      segments,
      deferredRows,
      turnCount: input.turnCount,
      toolCallCount: input.toolCallCount,
      skillCount: nativeBreakdown.skillCount ?? input.skillCount,
      mcpToolCount: nativeBreakdown.mcpToolCount ?? null,
      memoryFileCount: nativeBreakdown.memoryFileCount ?? null,
      customAgentCount: nativeBreakdown.customAgentCount ?? null,
      lastCacheHitPercent,
      sessionCacheHitPercent,
      sessionCacheTurnCount,
    };
  }

  const autoCompactBufferTokens =
    maxTokens !== null && autoCompactThreshold !== null && autoCompactThreshold < maxTokens
      ? Math.max(0, maxTokens - autoCompactThreshold)
      : null;
  const autoCompactBufferPercent =
    autoCompactBufferTokens !== null ? percentOfMax(autoCompactBufferTokens) : null;
  const freeSpaceTokens =
    remainingTokens !== null ? Math.max(0, remainingTokens - (autoCompactBufferTokens ?? 0)) : null;
  const freeSpacePercent = freeSpaceTokens !== null ? percentOfMax(freeSpaceTokens) : null;

  const segments: ContextBreakdownSegment[] = [];
  let mode: ContextWindowBreakdown["mode"] = "total-only";

  if (usedTokens > 0 && lastCacheHitPercent !== null) {
    mode = "cache-split";
    const cachedTokens = Math.min(usedTokens, Math.round((usedTokens * lastCacheHitPercent) / 100));
    const uncachedTokens = Math.max(0, usedTokens - cachedTokens);
    if (cachedTokens > 0) {
      segments.push({
        id: "cached",
        label: "Cached context",
        tokens: cachedTokens,
        percentOfMax: percentOfMax(cachedTokens),
        tone: "sky",
      });
    }
    if (uncachedTokens > 0) {
      segments.push({
        id: "uncached",
        label: "Uncached context",
        tokens: uncachedTokens,
        percentOfMax: percentOfMax(uncachedTokens),
        tone: "amber",
      });
    }
  } else if (usedTokens > 0) {
    segments.push({
      id: "active",
      label: "Used context",
      tokens: usedTokens,
      percentOfMax: percentOfMax(usedTokens),
      tone: "sky",
    });
  }

  return {
    mode,
    usedTokens,
    maxTokens,
    usedPercent,
    remainingTokens,
    autoCompactThreshold,
    autoCompactBufferTokens,
    autoCompactBufferPercent,
    freeSpaceTokens,
    freeSpacePercent,
    segments,
    deferredRows: [],
    turnCount: input.turnCount,
    toolCallCount: input.toolCallCount,
    skillCount: input.skillCount,
    mcpToolCount: null,
    memoryFileCount: null,
    customAgentCount: null,
    lastCacheHitPercent,
    sessionCacheHitPercent,
    sessionCacheTurnCount,
  };
}

export function countThreadToolCalls(
  projection: Pick<ThreadStructure, "turnItems"> | null | undefined,
): number {
  if (!projection) return 0;
  let count = 0;
  for (const item of projection.turnItems) {
    if (!isNonWorkItem(item.type) && !isModelGenerationItem(item.type)) {
      count += 1;
    }
  }
  return count;
}

export function formatShortWindowLabel(
  window: Pick<ServerProviderUsageWindow, "label" | "kind" | "windowDurationMins">,
): string {
  const duration = window.windowDurationMins;
  if (typeof duration === "number" && Number.isFinite(duration) && duration > 0) {
    if (duration < 60) return `${Math.round(duration)}m`;
    if (duration < 1_440 && duration % 60 === 0) return `${duration / 60}h`;
    if (duration === 10_080) return "7d";
    if (duration >= 1_440 && duration % 1_440 === 0) return `${duration / 1_440}d`;
  }
  const lower = window.label.toLowerCase();
  const hourMatch = lower.match(/\b(\d+)\s*(?:h|hr|hour|hours)\b/);
  if (hourMatch?.[1]) return `${hourMatch[1]}h`;
  if (lower.includes("week") || window.kind === "weekly") return "7d";
  if (lower.includes("month") || window.kind === "monthly") return "30d";
  if (lower.includes("day") || lower.includes("daily")) return "1d";
  if (window.kind === "session") return "5h";
  return window.label.length <= 8 ? window.label : `${window.label.slice(0, 7)}…`;
}

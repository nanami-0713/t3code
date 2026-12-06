import type {
  EnvironmentId,
  ProviderInstanceId,
  ServerProvider,
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { formatDuration, remainingPercent } from "@t3tools/shared/usageLimits";
import { RotateCwIcon } from "lucide-react";
import { useNowMinute } from "../../hooks/useNowMinute";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { formatContextWindowCompactionMessage } from "./compaction.logic";
import { ComposerSurface } from "./ComposerSurface";
import { useQuotaAccountSelection } from "./quotaAccountPreference";
import {
  type ActiveSubscriptionSummary,
  type ContextBreakdownSegment,
  type ContextSegmentTone,
  deriveContextWindowBreakdown,
  deriveQuotaWindowMetrics,
  formatCompactTokenCount,
  formatLatencyMs,
  formatShortWindowLabel,
  type ModelQuotaResolution,
  type QuotaAccountOption,
  type QuotaHealthTone,
  resolveModelQuotaState,
  resolveQuotaAccountScopeKey,
  resolveQuotaHealthTone,
  type TurnTelemetrySnapshot,
} from "./turnTelemetry";

type AlertTone = "error" | "warning" | null;

function quotaAlertTone(remaining: number): AlertTone {
  const health = resolveQuotaHealthTone(remaining);
  return health === "error" || health === "warning" ? health : null;
}

const QUOTA_HEALTH_DOT_CLASS: Record<QuotaHealthTone, string> = {
  healthy: "bg-success",
  warning: "bg-warning",
  error: "bg-error",
  unknown: "bg-foreground/25",
};

const SEGMENT_SWATCH_CLASS: Record<ContextSegmentTone, string> = {
  sky: "bg-info",
  amber: "bg-warning",
  emerald: "bg-success",
  violet: "bg-guest",
  slate: "bg-muted-foreground/45",
};

const FUEL_CELL_INDICES = Array.from({ length: 20 }, (_, index) => index);

const TELEMETRY_TRIGGER_CLASS =
  "inline-flex h-5 cursor-pointer items-center gap-1.5 rounded-md px-1.5 font-mono text-2xs leading-none tabular-nums text-muted-foreground/85 transition-colors outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:bg-foreground/8 focus-visible:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-foreground/20 data-popup-open:bg-foreground/10 data-popup-open:text-foreground";

export function hasComposerTelemetryContent(input: {
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly activeModel?: string | null | undefined;
  readonly isWorking: boolean;
  readonly liveTurn: TurnTelemetrySnapshot | null;
}): boolean {
  if (input.contextWindow !== null) return true;
  if (input.isWorking && input.liveTurn?.ttftMs != null) return true;
  if (input.providerInstanceId === null) return false;
  return (
    resolveModelQuotaState({
      providerInstanceId: input.providerInstanceId,
      providers: input.providers,
      sources: input.sources,
      activeModel: input.activeModel,
      now: Date.now(),
    }).kind !== "none"
  );
}

function formatPercent(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "0%";
  if (value > 0 && value < 0.1) return "<0.1%";
  if (value < 10) return `${value.toFixed(1)}%`;
  return `${Math.round(value)}%`;
}

function ContextSegmentsBar({
  segments,
  maxTokens,
  usedPercent,
  autoCompactBufferPercent,
  tone,
  size,
}: {
  readonly segments: ReadonlyArray<ContextBreakdownSegment>;
  readonly maxTokens: number | null;
  readonly usedPercent: number | null;
  readonly autoCompactBufferPercent: number | null;
  readonly tone: AlertTone;
  readonly size: "mini" | "full";
}) {
  const sizeClass = size === "mini" ? "h-1.5 w-11" : "h-2 w-full";
  const hasRealSegments = maxTokens !== null && segments.length > 0;
  const fallbackFill = usedPercent ?? 0;

  return (
    <span
      aria-hidden
      className={cn(
        "relative flex shrink-0 items-stretch overflow-hidden rounded-full bg-foreground/12 ring-1 ring-inset ring-foreground/10",
        sizeClass,
      )}
    >
      <span className="flex min-w-0 flex-1 items-stretch gap-px">
        {hasRealSegments ? (
          segments.map((segment) => {
            const widthPercent = segment.percentOfMax ?? 0;
            if (widthPercent <= 0) return null;
            return (
              <span
                key={segment.id}
                className={cn(
                  "h-full first:rounded-s-full last:rounded-e-full",
                  size === "full" ? "min-w-1" : "min-w-0.5",
                  SEGMENT_SWATCH_CLASS[segment.tone],
                )}
                style={{ width: `${Math.max(widthPercent, size === "mini" ? 4 : 0.8)}%` }}
              />
            );
          })
        ) : fallbackFill > 0 ? (
          <span
            className={cn(
              "h-full rounded-full",
              tone === "error"
                ? "bg-error"
                : tone === "warning"
                  ? "bg-warning"
                  : "bg-foreground/70",
            )}
            style={{ width: `max(${fallbackFill}%, 4px)` }}
          />
        ) : null}
      </span>
      {autoCompactBufferPercent !== null && autoCompactBufferPercent > 0 ? (
        <span
          className="h-full shrink-0 border-s border-background/70 bg-foreground/18"
          style={{ width: `${Math.min(40, autoCompactBufferPercent)}%` }}
        />
      ) : null}
    </span>
  );
}

function ContextBreakdownRow({
  swatchClassName,
  label,
  tokens,
  percent,
  percentText,
  muted = false,
}: {
  readonly swatchClassName: string;
  readonly label: string;
  readonly tokens: number;
  readonly percent: number | null;
  readonly percentText?: string;
  readonly muted?: boolean;
}) {
  return (
    <div className="grid grid-cols-[auto_1fr_auto_3.25rem] items-center gap-x-2 text-xs tabular-nums">
      <span aria-hidden className={cn("size-2.5 rounded-xs", swatchClassName)} />
      <span
        className={cn("truncate", muted ? "text-muted-foreground/80" : "text-muted-foreground")}
      >
        {label}
      </span>
      <span
        className={cn("text-end font-mono", muted ? "text-muted-foreground" : "text-foreground/95")}
      >
        {formatCompactTokenCount(tokens)}
      </span>
      <span className="text-end font-mono text-muted-foreground/80">
        {percentText ?? (percent !== null ? formatPercent(percent) : "")}
      </span>
    </div>
  );
}

export function ContextBreakdownCard({
  usage,
  latestTurn,
  sessionCacheHitPercent = null,
  sessionCacheTurnCount = 0,
  turnCount,
  toolCallCount,
  skillCount,
  onCompactContext,
  compactDisabled = false,
  showTitle = true,
}: {
  readonly usage: ContextWindowSnapshot;
  readonly latestTurn: TurnTelemetrySnapshot | null;
  readonly sessionCacheHitPercent?: number | null | undefined;
  readonly sessionCacheTurnCount?: number | undefined;
  readonly turnCount: number;
  readonly toolCallCount: number;
  readonly skillCount: number;
  readonly onCompactContext?: (() => void) | undefined;
  readonly compactDisabled?: boolean;
  readonly showTitle?: boolean;
}) {
  const breakdown = deriveContextWindowBreakdown({
    usage,
    latestTurn,
    sessionCacheHitPercent,
    sessionCacheTurnCount,
    turnCount,
    toolCallCount,
    skillCount,
  });
  const roundedPercent = breakdown.usedPercent !== null ? Math.round(breakdown.usedPercent) : null;
  const tone: AlertTone =
    roundedPercent === null
      ? null
      : roundedPercent >= 90
        ? "error"
        : roundedPercent >= 80
          ? "warning"
          : null;
  const usedLabel = formatContextWindowTokens(breakdown.usedTokens);

  const footprintParts: string[] = [];
  if (breakdown.turnCount > 0) {
    footprintParts.push(`${breakdown.turnCount} ${breakdown.turnCount === 1 ? "turn" : "turns"}`);
  }
  if (breakdown.toolCallCount > 0) {
    footprintParts.push(
      `${breakdown.toolCallCount} ${breakdown.toolCallCount === 1 ? "tool" : "tools"}`,
    );
  }
  if (breakdown.skillCount > 0) {
    footprintParts.push(
      `${breakdown.skillCount} ${breakdown.skillCount === 1 ? "skill" : "skills"}`,
    );
  }

  return (
    <div className="flex flex-col gap-2.5 py-0.5">
      <div className="flex flex-col gap-1.5">
        {showTitle ? (
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">Context</span>
          </div>
        ) : null}
        <div className="flex items-baseline justify-between gap-2 tabular-nums">
          <span
            className={cn(
              "text-sm font-medium",
              tone === "error"
                ? "text-error-foreground"
                : tone === "warning"
                  ? "text-warning-foreground"
                  : "text-foreground",
            )}
          >
            {roundedPercent !== null ? `${roundedPercent}% used` : `${usedLabel} tokens`}
          </span>
          <span className="font-mono text-xs text-muted-foreground">
            {breakdown.maxTokens !== null
              ? `${usedLabel} / ${formatContextWindowTokens(breakdown.maxTokens)}`
              : breakdown.usedTokens.toLocaleString("en-US")}
          </span>
        </div>
        <ContextSegmentsBar
          segments={breakdown.segments}
          maxTokens={breakdown.maxTokens}
          usedPercent={breakdown.usedPercent}
          autoCompactBufferPercent={breakdown.autoCompactBufferPercent}
          tone={tone}
          size="full"
        />
      </div>

      {breakdown.segments.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          {breakdown.segments.map((segment) => (
            <ContextBreakdownRow
              key={segment.id}
              swatchClassName={SEGMENT_SWATCH_CLASS[segment.tone]}
              label={segment.label}
              tokens={segment.tokens}
              percent={segment.percentOfMax}
            />
          ))}
        </div>
      ) : null}

      {breakdown.autoCompactBufferTokens !== null ||
      breakdown.freeSpaceTokens !== null ||
      breakdown.deferredRows.length > 0 ? (
        <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2">
          {breakdown.autoCompactBufferTokens !== null ? (
            <ContextBreakdownRow
              swatchClassName="bg-foreground/25"
              label="Autocompact buffer"
              tokens={breakdown.autoCompactBufferTokens}
              percent={breakdown.autoCompactBufferPercent}
              muted
            />
          ) : null}
          {breakdown.freeSpaceTokens !== null ? (
            <ContextBreakdownRow
              swatchClassName="bg-foreground/10 ring-1 ring-inset ring-foreground/20"
              label="Free space"
              tokens={breakdown.freeSpaceTokens}
              percent={breakdown.freeSpacePercent}
              muted
            />
          ) : null}
          {breakdown.deferredRows.map((row) => (
            <ContextBreakdownRow
              key={row.id}
              swatchClassName="bg-muted-foreground/35"
              label={row.label}
              tokens={row.tokens}
              percent={null}
              percentText="-"
              muted
            />
          ))}
        </div>
      ) : null}

      {breakdown.lastCacheHitPercent !== null || breakdown.sessionCacheHitPercent !== null ? (
        <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2 text-xs tabular-nums">
          <span className="text-muted-foreground">Prompt cache</span>
          <div className="flex items-center gap-1.5 font-mono">
            {breakdown.lastCacheHitPercent !== null ? (
              <span
                className={cn(
                  breakdown.lastCacheHitPercent < 1
                    ? "text-warning-foreground"
                    : breakdown.lastCacheHitPercent >= 50
                      ? "text-info-foreground"
                      : "text-foreground/85",
                )}
              >
                {breakdown.lastCacheHitPercent < 1
                  ? "0% miss"
                  : `${Math.round(breakdown.lastCacheHitPercent)}%`}
              </span>
            ) : null}
            {breakdown.sessionCacheHitPercent !== null && breakdown.sessionCacheTurnCount >= 2 ? (
              <span className="text-2xs text-muted-foreground/75">
                {breakdown.lastCacheHitPercent !== null ? "· " : ""}
                avg {Math.round(breakdown.sessionCacheHitPercent)}%
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      {breakdown.autoCompactThreshold !== null ? (
        <p className="text-2xs leading-relaxed text-muted-foreground/80">
          {formatContextWindowCompactionMessage(breakdown.autoCompactThreshold)}
        </p>
      ) : null}

      {footprintParts.length > 0 || onCompactContext ? (
        <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2">
          <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-2xs tabular-nums text-muted-foreground">
            {footprintParts.length > 0 ? <span>{footprintParts.join(" · ")}</span> : null}
          </div>
          {onCompactContext && !compactDisabled ? (
            <Button size="xs" variant="ghost" onClick={onCompactContext}>
              Compact
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ContextWindowControl({
  usage,
  latestTurn,
  sessionCacheHitPercent,
  sessionCacheTurnCount,
  turnCount,
  toolCallCount,
  skillCount,
  compact,
  onCompactContext,
  compactDisabled,
}: {
  readonly usage: ContextWindowSnapshot;
  readonly latestTurn: TurnTelemetrySnapshot | null;
  readonly sessionCacheHitPercent?: number | null | undefined;
  readonly sessionCacheTurnCount?: number | undefined;
  readonly turnCount: number;
  readonly toolCallCount: number;
  readonly skillCount: number;
  readonly compact: boolean;
  readonly onCompactContext?: (() => void) | undefined;
  readonly compactDisabled?: boolean;
}) {
  const breakdown = deriveContextWindowBreakdown({
    usage,
    latestTurn,
    sessionCacheHitPercent,
    sessionCacheTurnCount,
    turnCount,
    toolCallCount,
    skillCount,
  });
  const roundedPercent = breakdown.usedPercent !== null ? Math.round(breakdown.usedPercent) : null;
  const tone: AlertTone =
    roundedPercent === null
      ? null
      : roundedPercent >= 90
        ? "error"
        : roundedPercent >= 80
          ? "warning"
          : null;
  const usedLabel = formatContextWindowTokens(breakdown.usedTokens);
  const ratioLabel =
    breakdown.maxTokens !== null
      ? `${usedLabel}/${formatContextWindowTokens(breakdown.maxTokens)}`
      : usedLabel;

  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            data-composer-telemetry="context"
            aria-label={
              roundedPercent !== null
                ? `Context window: ${roundedPercent}% used (${ratioLabel})`
                : `Context window: ${usedLabel} tokens`
            }
            className={TELEMETRY_TRIGGER_CLASS}
          />
        }
      >
        {!compact ? <span className="font-sans text-muted-foreground/75">Ctx</span> : null}
        <ContextSegmentsBar
          segments={breakdown.segments}
          maxTokens={breakdown.maxTokens}
          usedPercent={breakdown.usedPercent}
          autoCompactBufferPercent={breakdown.autoCompactBufferPercent}
          tone={tone}
          size="mini"
        />
        <span
          className={cn(
            tone === "error"
              ? "text-error-foreground"
              : tone === "warning"
                ? "text-warning-foreground"
                : "text-foreground/85",
          )}
        >
          {ratioLabel}
        </span>
        {roundedPercent !== null ? (
          <span className="text-muted-foreground/70">{roundedPercent}%</span>
        ) : null}
      </PopoverTrigger>
      <PopoverPopup side="top" align="start" sideOffset={8} width="sm" padding="compact">
        <ContextBreakdownCard
          usage={usage}
          latestTurn={latestTurn}
          sessionCacheHitPercent={sessionCacheHitPercent}
          sessionCacheTurnCount={sessionCacheTurnCount}
          turnCount={turnCount}
          toolCallCount={toolCallCount}
          skillCount={skillCount}
          onCompactContext={onCompactContext}
          compactDisabled={compactDisabled ?? false}
        />
      </PopoverPopup>
    </Popover>
  );
}

/** Circular watch-complication gauge with a rim bead anchored to the remaining quota arc tip. */
function QuotaArcDial({
  remaining,
  tone,
  paceTone = "neutral",
  size = "sm",
}: {
  readonly remaining: number;
  readonly tone: AlertTone;
  readonly paceTone?: "good" | "fast" | "neutral";
  readonly size?: "sm" | "md";
}) {
  const px = size === "md" ? 20 : 15;
  const radius = 5.6;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, remaining));
  const strokeDashoffset = circumference * (1 - clamped / 100);

  const tipAngleRad = ((clamped / 100) * 360 - 90) * (Math.PI / 180);
  const tipX = 8 + radius * Math.cos(tipAngleRad);
  const tipY = 8 + radius * Math.sin(tipAngleRad);

  const arcColorClass =
    tone === "error"
      ? "text-error"
      : tone === "warning" || paceTone === "fast"
        ? "text-warning"
        : paceTone === "good"
          ? "text-success"
          : "text-foreground/85";

  return (
    <svg width={px} height={px} viewBox="0 0 16 16" fill="none" aria-hidden className="shrink-0">
      <circle
        cx="8"
        cy="8"
        r={radius}
        stroke="currentColor"
        strokeWidth="1.9"
        className="text-foreground/15"
      />
      {clamped > 0 ? (
        <>
          <circle
            cx="8"
            cy="8"
            r={radius}
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={strokeDashoffset}
            transform="rotate(-90 8 8)"
            className={arcColorClass}
          />
          <circle
            cx={tipX}
            cy={tipY}
            r="1.5"
            className="fill-background stroke-foreground"
            strokeWidth="0.95"
          />
        </>
      ) : null}
    </svg>
  );
}

function QuotaFuelInstrument({
  window,
  now,
}: {
  readonly window: ServerProviderUsageWindow;
  readonly now: number;
}) {
  const metrics = deriveQuotaWindowMetrics(window, now);
  const tone = quotaAlertTone(metrics.remaining);
  const isFastBurn =
    metrics.pace === "ahead" || (metrics.headroomDelta !== null && metrics.headroomDelta <= -10);
  const isUnderPace =
    metrics.pace === "under" || (metrics.headroomDelta !== null && metrics.headroomDelta >= 8);
  const paceTone = isFastBurn ? "fast" : isUnderPace ? "good" : "neutral";

  const filledCellClass =
    tone === "error"
      ? "bg-error"
      : tone === "warning" || isFastBurn
        ? "bg-warning"
        : isUnderPace
          ? "bg-success"
          : "bg-foreground/80";

  return (
    <div className="flex flex-col gap-1.5 rounded-lg bg-foreground/5 px-2.5 py-2 ring-1 ring-inset ring-foreground/8">
      <div className="flex items-center justify-between gap-2 tabular-nums">
        <div className="flex min-w-0 items-center gap-1.5">
          <QuotaArcDial remaining={metrics.remaining} tone={tone} paceTone={paceTone} size="md" />
          <span className="truncate text-xs font-medium text-foreground">{window.label}</span>
        </div>
        <span
          className={cn(
            "shrink-0 font-mono text-sm font-medium",
            tone === "error"
              ? "text-error-foreground"
              : tone === "warning"
                ? "text-warning-foreground"
                : "text-foreground",
          )}
        >
          {metrics.remaining}%
        </span>
      </div>

      {/* 20-cell precision LED fuel matrix (5% per cell) */}
      <div className="flex items-center gap-0.5" aria-hidden>
        {FUEL_CELL_INDICES.map((cellIndex) => {
          const cellFloor = cellIndex * 5;
          const cellFull = metrics.remaining >= cellFloor + 5;
          const cellPartial = !cellFull && metrics.remaining > cellFloor;
          return (
            <span
              key={cellIndex}
              className={cn(
                "h-2.5 flex-1 rounded-xs transition-colors",
                cellFull
                  ? filledCellClass
                  : cellPartial
                    ? cn(filledCellClass, "opacity-45")
                    : "bg-foreground/10",
              )}
            />
          );
        })}
      </div>

      {/* Aligned window clock horizon rail so fuel cells visually race the reset clock needle */}
      {metrics.timeRemaining !== null ? (
        <div className="relative flex h-2.5 items-center" aria-hidden>
          <span className="h-px w-full bg-foreground/15" />
          <span
            className="absolute left-0 h-px bg-foreground/45"
            style={{ width: `${metrics.timeRemaining}%` }}
          />
          <span
            className="absolute h-2.5 w-0.5 -translate-x-1/2 rounded-full bg-foreground"
            style={{ left: `${metrics.timeRemaining}%` }}
          />
        </div>
      ) : null}

      <div className="flex items-center text-2xs tabular-nums text-muted-foreground">
        <span className="truncate">
          {window.resetsAt && metrics.resetsInMs !== null
            ? `Resets in ${formatDuration(metrics.resetsInMs)}`
            : `${metrics.used}% used`}
        </span>
      </div>
    </div>
  );
}

function SiblingQuotaRow({
  window,
  now,
}: {
  readonly window: ServerProviderUsageWindow;
  readonly now: number;
}) {
  const left = remainingPercent(window);
  const metrics = deriveQuotaWindowMetrics(window, now);
  const tone = quotaAlertTone(left);
  return (
    <div className="grid grid-cols-[minmax(4.5rem,1fr)_4rem_2.25rem] items-center gap-2 text-2xs tabular-nums">
      <span className="truncate text-muted-foreground">{window.label}</span>
      <span className="relative h-1.5 rounded-full bg-foreground/12">
        {left > 0 ? (
          <span
            className={cn(
              "absolute inset-y-0 left-0 rounded-full",
              tone === "error"
                ? "bg-error"
                : tone === "warning"
                  ? "bg-warning"
                  : "bg-foreground/70",
            )}
            style={{ width: `max(${left}%, 3px)` }}
          />
        ) : null}
        {metrics.timeRemaining !== null ? (
          <span
            className="absolute -top-0.5 h-2.5 w-px -translate-x-1/2 bg-foreground/75"
            style={{ left: `${metrics.timeRemaining}%` }}
          />
        ) : null}
      </span>
      <span
        className={cn(
          "text-end font-mono",
          tone === "error"
            ? "text-error-foreground"
            : tone === "warning"
              ? "text-warning-foreground"
              : "text-foreground/90",
        )}
      >
        {left}%
      </span>
    </div>
  );
}

function OtherSubscriptionBlock({
  subscription,
  now,
}: {
  readonly subscription: ActiveSubscriptionSummary;
  readonly now: number;
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2 text-2xs">
        <span className="font-medium text-foreground/90">{subscription.label}</span>
        {subscription.plan ? (
          <span className="text-muted-foreground/75">{subscription.plan}</span>
        ) : null}
      </div>
      {subscription.windows.map((window) => (
        <SiblingQuotaRow key={window.id} window={window} now={now} />
      ))}
    </div>
  );
}

function QuotaRefreshButton({
  onRefresh,
  isRefreshing = false,
}: {
  readonly onRefresh: () => void;
  readonly isRefreshing?: boolean | undefined;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            onClick={onRefresh}
            disabled={isRefreshing}
            aria-label="Refresh quota"
            data-quota-refresh
            className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground/80 transition-colors outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:bg-foreground/8 focus-visible:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-foreground/20 disabled:pointer-events-none disabled:opacity-60"
          />
        }
      >
        <RotateCwIcon className={cn("size-3", isRefreshing && "animate-spin text-foreground/90")} />
      </TooltipTrigger>
      <TooltipPopup side="top">Refresh quota</TooltipPopup>
    </Tooltip>
  );
}

function QuotaAccountSwitcher({
  accounts,
  activeAccountKey,
  isManualSelection,
  onSelectAccount,
}: {
  readonly accounts: ReadonlyArray<QuotaAccountOption>;
  readonly activeAccountKey: string | null;
  readonly isManualSelection: boolean;
  readonly onSelectAccount: (accountKey: string | null) => void;
}) {
  const boundMatches = accounts.filter((account) => account.isBoundMatch);
  const uniqueBoundKey = boundMatches.length === 1 ? (boundMatches[0]?.key ?? null) : null;

  return (
    <div
      data-quota-account-switcher
      className="flex flex-wrap items-center gap-1"
      role="group"
      aria-label="Quota accounts"
    >
      {accounts.map((account) => {
        const isActive = account.key === activeAccountKey;
        const remaining = account.primaryRemaining;
        const healthTone = resolveQuotaHealthTone(remaining);
        const remainingTone =
          healthTone === "unknown"
            ? "text-muted-foreground/70"
            : healthTone === "error"
              ? "text-error-foreground"
              : healthTone === "warning"
                ? "text-warning-foreground"
                : isActive
                  ? "text-foreground/85"
                  : "text-muted-foreground/75";
        const tooltipLabel = [
          account.detail ?? account.label,
          account.isBoundMatch ? "Current session" : null,
        ]
          .filter(Boolean)
          .join(" · ");

        return (
          <Tooltip key={account.key}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-pressed={isActive}
                  data-quota-account-option={account.key}
                  onClick={() =>
                    onSelectAccount(account.key === uniqueBoundKey ? null : account.key)
                  }
                  className={cn(
                    "inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 font-mono text-2xs leading-none tabular-nums transition-colors outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-foreground/25",
                    isActive
                      ? "bg-foreground/12 font-medium text-foreground ring-1 ring-inset ring-foreground/20"
                      : "bg-foreground/4 text-muted-foreground hover:bg-foreground/8 hover:text-foreground",
                  )}
                />
              }
            >
              <span
                aria-hidden
                className={cn("size-1.5 shrink-0 rounded-full", QUOTA_HEALTH_DOT_CLASS[healthTone])}
              />
              <span className="max-w-36 truncate">{account.label}</span>
              {remaining !== null ? (
                <span className={cn("shrink-0", remainingTone)}>{remaining}%</span>
              ) : null}
            </TooltipTrigger>
            <TooltipPopup side="top">{tooltipLabel}</TooltipPopup>
          </Tooltip>
        );
      })}
      {isManualSelection ? (
        <button
          type="button"
          onClick={() => onSelectAccount(null)}
          data-quota-account-reset
          className="inline-flex cursor-pointer items-center rounded-md px-1.5 py-1 text-2xs leading-none text-muted-foreground/75 transition-colors hover:bg-foreground/8 hover:text-foreground"
        >
          Auto
        </button>
      ) : null}
    </div>
  );
}

export function ModelQuotaDetailCard({
  quota,
  now,
  onOpenUsageLimits,
  onRefreshQuota,
  isRefreshingQuota = false,
  onSelectAccount,
}: {
  readonly quota: Exclude<ModelQuotaResolution, { readonly kind: "none" }>;
  readonly now: number;
  readonly onOpenUsageLimits?: (() => void) | undefined;
  readonly onRefreshQuota?: (() => void) | undefined;
  readonly isRefreshingQuota?: boolean | undefined;
  readonly onSelectAccount?: ((accountKey: string | null) => void) | undefined;
}) {
  if (quota.kind === "unmetered-model") {
    return (
      <div className="flex flex-col gap-2.5 py-0.5">
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-xs font-medium text-foreground">
              {quota.modelLabel ?? quota.vendorLabel}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <span className="shrink-0 rounded bg-foreground/8 px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
                {quota.vendorLabel} · API
              </span>
              {onRefreshQuota ? (
                <QuotaRefreshButton onRefresh={onRefreshQuota} isRefreshing={isRefreshingQuota} />
              ) : null}
            </div>
          </div>
          <p className="text-2xs leading-relaxed text-muted-foreground">{quota.reason}</p>
        </div>

        {quota.otherSubscriptions.length > 0 ? (
          <div className="flex flex-col gap-2 border-t border-border/60 pt-2">
            <span className="text-2xs font-medium text-muted-foreground/80">
              Other active subscriptions
            </span>
            {quota.otherSubscriptions.map((subscription) => (
              <OtherSubscriptionBlock
                key={subscription.instanceId}
                subscription={subscription}
                now={now}
              />
            ))}
          </div>
        ) : null}
      </div>
    );
  }

  const availableAccounts = quota.availableAccounts ?? [];
  const hasAccountSwitcher =
    onSelectAccount !== undefined &&
    (availableAccounts.length > 1 ||
      (Boolean(quota.isManualAccountSelection) && availableAccounts.length > 0));
  const headerPlan = hasAccountSwitcher ? (quota.activeAccountPlan ?? quota.plan) : quota.plan;
  const activeAccount =
    availableAccounts.find((account) => account.key === quota.activeAccountKey) ?? null;
  const activeDotRemaining =
    activeAccount?.primaryRemaining ??
    (quota.primaryWindows.length > 0
      ? quota.primaryWindows.reduce((min, window) => Math.min(min, remainingPercent(window)), 100)
      : null);

  return (
    <div className="flex flex-col gap-2.5 py-0.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-xs font-medium text-foreground">
            {quota.label}
            {!hasAccountSwitcher && quota.modelLabel ? ` · ${quota.modelLabel}` : ""}
          </span>
          {quota.sourceLabel || quota.isRoutedMatch ? (
            <span className="shrink-0 rounded bg-foreground/8 px-1 py-0.5 font-mono text-2xs text-muted-foreground">
              {quota.sourceLabel ?? "routed"}
            </span>
          ) : null}
        </div>
        {headerPlan || onRefreshQuota ? (
          <div className="flex shrink-0 items-center gap-1">
            {headerPlan ? (
              <span className="shrink-0 text-2xs text-muted-foreground">{headerPlan}</span>
            ) : null}
            {onRefreshQuota ? (
              <QuotaRefreshButton onRefresh={onRefreshQuota} isRefreshing={isRefreshingQuota} />
            ) : null}
          </div>
        ) : null}
      </div>

      {hasAccountSwitcher ? (
        <QuotaAccountSwitcher
          accounts={availableAccounts}
          activeAccountKey={quota.activeAccountKey ?? null}
          isManualSelection={quota.isManualAccountSelection === true}
          onSelectAccount={onSelectAccount}
        />
      ) : quota.activeAccountDetail ? (
        <div className="flex items-center gap-1.5 text-2xs text-muted-foreground/80">
          {quota.isBoundAccountMatch || activeDotRemaining !== null ? (
            <span
              aria-hidden
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                QUOTA_HEALTH_DOT_CLASS[resolveQuotaHealthTone(activeDotRemaining)],
              )}
            />
          ) : null}
          <span className="truncate font-mono">{quota.activeAccountDetail}</span>
        </div>
      ) : null}

      {quota.unavailableNotice ? (
        <p className="text-xs text-muted-foreground">{quota.unavailableNotice}</p>
      ) : (
        <>
          <div className="flex flex-col gap-2">
            {quota.primaryWindows.map((window) => (
              <QuotaFuelInstrument key={window.id} window={window} now={now} />
            ))}
          </div>
          {quota.siblingWindows.length > 0 ? (
            <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2">
              <span className="text-2xs text-muted-foreground/75">Other model pools</span>
              {quota.siblingWindows.map((window) => (
                <SiblingQuotaRow key={window.id} window={window} now={now} />
              ))}
            </div>
          ) : null}
        </>
      )}

      {onOpenUsageLimits && !quota.isRoutedMatch ? (
        <div className="flex items-center justify-end border-t border-border/60 pt-1.5">
          <Button size="xs" variant="ghost" onClick={onOpenUsageLimits}>
            Full limits panel
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function SubscriptionQuotaControl({
  environmentId,
  providerInstanceId,
  activeModel,
  providers,
  sources,
  onOpenUsageLimits,
  onRefreshQuota,
  isRefreshingQuota = false,
}: {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly activeModel?: string | null | undefined;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly onOpenUsageLimits?: (() => void) | undefined;
  readonly onRefreshQuota?: (() => void) | undefined;
  readonly isRefreshingQuota?: boolean | undefined;
}) {
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const accountScopeKey = resolveQuotaAccountScopeKey({
    environmentId,
    providerInstanceId,
    providers,
    activeModel,
  });
  const [selectedAccountKey, setSelectedAccountKey] = useQuotaAccountSelection(accountScopeKey);
  const quota = resolveModelQuotaState({
    providerInstanceId,
    providers,
    sources,
    activeModel,
    preferredAccountKey: selectedAccountKey,
    now,
  });
  if (quota.kind === "none") return null;

  if (quota.kind === "unmetered-model") {
    const badgeText =
      quota.vendorLabel.toLowerCase() === "api" ? "API" : `${quota.vendorLabel} · API`;
    return (
      <Popover>
        <PopoverTrigger
          render={
            <button
              type="button"
              data-composer-telemetry="quota"
              aria-label={`Model quota: ${badgeText}`}
              className={TELEMETRY_TRIGGER_CLASS}
            />
          }
        >
          <span aria-hidden className="size-2 rounded-full ring-1 ring-inset ring-foreground/45" />
          <span className="text-muted-foreground/90">{badgeText}</span>
        </PopoverTrigger>
        <PopoverPopup side="top" align="end" sideOffset={8} width="md" padding="compact">
          <ModelQuotaDetailCard
            quota={quota}
            now={now}
            onRefreshQuota={onRefreshQuota}
            isRefreshingQuota={isRefreshingQuota}
          />
        </PopoverPopup>
      </Popover>
    );
  }

  const inlineWindows = quota.primaryWindows.slice(0, 2);
  const overflowCount = Math.max(
    0,
    quota.primaryWindows.length + quota.siblingWindows.length - inlineWindows.length,
  );
  const summaryLabel = quota.unavailableNotice
    ? `${quota.label} quota unavailable`
    : [
        quota.activeAccountLabel ? `${quota.activeAccountLabel}:` : null,
        inlineWindows
          .map((window) => `${window.label} ${remainingPercent(window)}% left`)
          .join(", "),
      ]
        .filter(Boolean)
        .join(" ");

  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            data-composer-telemetry="quota"
            aria-label={summaryLabel}
            className={TELEMETRY_TRIGGER_CLASS}
          />
        }
      >
        {quota.unavailableNotice ? (
          <>
            <span
              aria-hidden
              className="size-2 rounded-full ring-1 ring-inset ring-muted-foreground/50"
            />
            <span className="text-muted-foreground/80">{quota.label} · offline</span>
          </>
        ) : (
          inlineWindows.map((window, index) => {
            const metrics = deriveQuotaWindowMetrics(window, now);
            const tone = quotaAlertTone(metrics.remaining);
            const paceTone =
              metrics.pace === "ahead" ||
              (metrics.headroomDelta !== null && metrics.headroomDelta <= -10)
                ? "fast"
                : metrics.pace === "under" ||
                    (metrics.headroomDelta !== null && metrics.headroomDelta >= 8)
                  ? "good"
                  : "neutral";
            return (
              <span key={window.id} className="inline-flex items-center gap-1">
                {index > 0 ? (
                  <span aria-hidden className="mx-0.5 text-muted-foreground/30">
                    ·
                  </span>
                ) : null}
                <QuotaArcDial remaining={metrics.remaining} tone={tone} paceTone={paceTone} />
                <span className="text-muted-foreground/70">{formatShortWindowLabel(window)}</span>
                <span
                  className={cn(
                    tone === "error"
                      ? "text-error-foreground"
                      : tone === "warning"
                        ? "text-warning-foreground"
                        : "text-foreground/85",
                  )}
                >
                  {metrics.remaining}%
                </span>
              </span>
            );
          })
        )}
        {!quota.unavailableNotice && overflowCount > 0 ? (
          <span className="text-muted-foreground/55">+{overflowCount}</span>
        ) : null}
      </PopoverTrigger>
      <PopoverPopup side="top" align="end" sideOffset={8} width="md" padding="compact">
        <ModelQuotaDetailCard
          quota={quota}
          now={now}
          onOpenUsageLimits={onOpenUsageLimits}
          onRefreshQuota={onRefreshQuota}
          isRefreshingQuota={isRefreshingQuota}
          onSelectAccount={setSelectedAccountKey}
        />
      </PopoverPopup>
    </Popover>
  );
}

export function ComposerTelemetryStrip({
  environmentId,
  contextWindow,
  providerInstanceId,
  activeModel,
  providers,
  sources,
  isWorking,
  liveTurn,
  latestCacheTurn = null,
  sessionCacheHitPercent = null,
  sessionCacheTurnCount = 0,
  turnCount,
  toolCallCount,
  skillCount,
  onOpenUsageLimits,
  onRefreshQuota,
  isRefreshingQuota = false,
  onCompactContext,
  compactDisabled = false,
  inline = false,
}: {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly activeModel?: string | null | undefined;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly isWorking: boolean;
  readonly liveTurn: TurnTelemetrySnapshot | null;
  readonly latestCacheTurn?: TurnTelemetrySnapshot | null | undefined;
  readonly sessionCacheHitPercent?: number | null | undefined;
  readonly sessionCacheTurnCount?: number | undefined;
  readonly turnCount: number;
  readonly toolCallCount: number;
  readonly skillCount: number;
  readonly onOpenUsageLimits?: (() => void) | undefined;
  readonly onRefreshQuota?: (() => void) | undefined;
  readonly isRefreshingQuota?: boolean | undefined;
  readonly onCompactContext?: (() => void) | undefined;
  readonly compactDisabled?: boolean;
  readonly inline?: boolean;
}) {
  const liveTtftMs = isWorking ? (liveTurn?.ttftMs ?? null) : null;
  const contextCacheTurn = latestCacheTurn ?? liveTurn;
  const hasAny = hasComposerTelemetryContent({
    contextWindow,
    providerInstanceId,
    providers,
    sources,
    activeModel,
    isWorking,
    liveTurn,
  });
  if (!hasAny) return null;

  if (inline) {
    return (
      <div
        data-slot="composer-telemetry-inline"
        className="flex shrink-0 items-center gap-0.5 text-muted-foreground"
      >
        {contextWindow ? (
          <ContextWindowControl
            usage={contextWindow}
            latestTurn={contextCacheTurn}
            sessionCacheHitPercent={sessionCacheHitPercent}
            sessionCacheTurnCount={sessionCacheTurnCount}
            turnCount={turnCount}
            toolCallCount={toolCallCount}
            skillCount={skillCount}
            compact
            onCompactContext={onCompactContext}
            compactDisabled={compactDisabled}
          />
        ) : null}
        <SubscriptionQuotaControl
          environmentId={environmentId}
          providerInstanceId={providerInstanceId}
          activeModel={activeModel}
          providers={providers}
          sources={sources}
          onOpenUsageLimits={onOpenUsageLimits}
          onRefreshQuota={onRefreshQuota}
          isRefreshingQuota={isRefreshingQuota}
        />
      </div>
    );
  }

  return (
    <ComposerSurface.ContextStrip
      data-slot="composer-telemetry-strip"
      className="justify-between gap-2 pt-1.5 pb-0.5"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        {contextWindow ? (
          <ContextWindowControl
            usage={contextWindow}
            latestTurn={contextCacheTurn}
            sessionCacheHitPercent={sessionCacheHitPercent}
            sessionCacheTurnCount={sessionCacheTurnCount}
            turnCount={turnCount}
            toolCallCount={toolCallCount}
            skillCount={skillCount}
            compact={false}
            onCompactContext={onCompactContext}
            compactDisabled={compactDisabled}
          />
        ) : null}
        {liveTtftMs !== null ? (
          <span
            data-composer-telemetry="live-ttft"
            className="inline-flex h-5 items-center gap-1 px-1 font-mono text-2xs leading-none tabular-nums text-muted-foreground/70"
          >
            {contextWindow ? (
              <span aria-hidden className="me-0.5 text-muted-foreground/35">
                ·
              </span>
            ) : null}
            <span className="text-muted-foreground/55">TTFT</span>
            <span>{formatLatencyMs(liveTtftMs)}</span>
          </span>
        ) : null}
      </div>
      <div className="ms-auto flex shrink-0 items-center">
        <SubscriptionQuotaControl
          environmentId={environmentId}
          providerInstanceId={providerInstanceId}
          activeModel={activeModel}
          providers={providers}
          sources={sources}
          onOpenUsageLimits={onOpenUsageLimits}
          onRefreshQuota={onRefreshQuota}
          isRefreshingQuota={isRefreshingQuota}
        />
      </div>
    </ComposerSurface.ContextStrip>
  );
}
